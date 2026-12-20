import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  DEFAULT_GOOGLE_CLIENT_ID,
  detectPlatform,
  type AppSettings,
  type ConnectionState,
  type PlatformInfo,
} from '../models/settings';
import {
  GOOGLE_SESSION_EXPIRED_MESSAGE,
  isOperationCancelledError,
  OperationCancelledError,
  throwIfOperationCancelled,
  toFriendlyGoogleAuthError,
  type BackgroundCancelJobResponse,
  type BackgroundGoogleAuthResponse,
  type BackgroundJobResponse,
  type BackgroundJobsStatusResponse,
  type CourseSyncCache,
} from '../models/sync';
import {
  buildLanguageDeckTitle,
  computeEntryContentHash,
  deduplicateLexemes,
  normalizeWordKey,
  type DuolingoCourse,
  type DuolingoLexeme,
  type ExportFormat,
  type VocabEntry,
} from '../models/vocab';
import type {
  DuolingoAuthResponse,
  DuolingoLexemesResponse,
} from '../repositories/duolingo.repo';
import { GoogleAuthError } from '../repositories/sheets.repo';
import {
  buildApkgExport,
  buildDelimitedExport,
  buildXlsxExport,
  type ExportResult,
} from '../services/export.service';
import {
  formatVocabRomanization,
  shouldIncludeRomanizationColumn,
} from '../services/romanize.service';
import { parseSpreadsheetRows } from '../services/spreadsheet.service';
import { buildMergedEntriesAndDiff } from '../services/sync.service';
import type { ControllerContext } from './types';

export type BlobDownloader = (result: ExportResult) => void;

export interface HomeState {
  readonly initialized: boolean;
  readonly authenticated: boolean;
  readonly authMessage?: string;
  readonly courses: readonly DuolingoCourse[];
  readonly activeCourse: DuolingoCourse | null;
  readonly settings: AppSettings;
  readonly connections: ConnectionState;
  readonly accordionStates: Readonly<Record<string, boolean>>;
  readonly platform: PlatformInfo;
  readonly showAnkiGuide: boolean;
  readonly googleOAuthTabOpened: boolean;
  readonly ankiStatusMessage?: string;
  readonly syncStatusMessage?: string;
  readonly warnings: readonly string[];
  readonly error?: string;
  readonly loading: boolean;
}

export interface HomeControllerOptions {
  readonly userAgent?: string;
  readonly downloader?: BlobDownloader;
  readonly now?: () => number;
}

const TOKEN_EXPIRY_BUFFER_MS = 60_000;

export function downloadBlob(result: ExportResult, downloader?: BlobDownloader): void {
  if (downloader) {
    downloader(result);
    return;
  }

  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('File download is unavailable in this environment.');
  }

  const bytes = new Uint8Array(result.data);
  const blob = new Blob([bytes], { type: result.mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = result.filename;
  link.style.display = 'none';

  const parent = document.body ?? document.documentElement;
  parent?.appendChild(link);
  try {
    link.click();
  } finally {
    if (link.parentNode) {
      link.parentNode.removeChild(link);
    }
    URL.revokeObjectURL(objectUrl);
  }
}

function resolveCourseKey(
  course: DuolingoCourse | null,
  settings: AppSettings,
): string | null {
  if (course) {
    return `${course.fromLanguage}->${course.learningLanguage}`;
  }
  if (settings.selectedFromLanguage && settings.selectedLearningLanguage) {
    return `${settings.selectedFromLanguage}->${settings.selectedLearningLanguage}`;
  }
  return null;
}

function resolveFromLanguage(
  course: DuolingoCourse | null,
  settings: AppSettings,
): string | undefined {
  return course?.fromLanguage ?? settings.selectedFromLanguage;
}

function resolveLearningLanguage(
  course: DuolingoCourse | null,
  settings: AppSettings,
): string | undefined {
  return course?.learningLanguage ?? settings.selectedLearningLanguage;
}

function selectActiveCourse(
  courses: readonly DuolingoCourse[],
  settings: AppSettings,
): DuolingoCourse | null {
  if (courses.length === 0) {
    return null;
  }

  if (settings.selectedCourseId) {
    const byId = courses.find((c) => c.id === settings.selectedCourseId);
    if (byId) {
      return byId;
    }
  }

  if (settings.selectedFromLanguage && settings.selectedLearningLanguage) {
    const byPair = courses.find(
      (c) =>
        c.fromLanguage === settings.selectedFromLanguage &&
        c.learningLanguage === settings.selectedLearningLanguage,
    );
    if (byPair) {
      return byPair;
    }
  }

  return courses[0] ?? null;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

export class HomeController {
  private readonly ctx: ControllerContext;
  private readonly downloader?: BlobDownloader;
  private readonly now: () => number;
  private readonly userAgent?: string;
  private readonly listeners = new Set<(state: HomeState) => void>();
  private state: HomeState;
  private activeAbortController: AbortController | null = null;
  private activeCancelKind: 'export' | 'sync' | null = null;
  private hydratedSyncRunning = false;

  constructor(ctx: ControllerContext, options: HomeControllerOptions = {}) {
    this.ctx = ctx;
    this.downloader = options.downloader;
    this.now = options.now ?? (() => Date.now());
    this.userAgent = options.userAgent;

    const platform = detectPlatform(this.userAgent);
    this.state = {
      initialized: false,
      authenticated: false,
      courses: [],
      activeCourse: null,
      settings: {
        ...DEFAULT_APP_SETTINGS,
        exportOptions: DEFAULT_APP_SETTINGS.exportOptions.map((o) => ({ ...o })),
      },
      connections: { ...DEFAULT_CONNECTION_STATE },
      accordionStates: {},
      platform,
      showAnkiGuide: false,
      googleOAuthTabOpened: false,
      warnings: [],
      loading: false,
    };
  }

  getState(): HomeState {
    return this.state;
  }

  getPlatformInfo(): PlatformInfo {
    return this.state.platform;
  }

  subscribe(listener: (state: HomeState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<HomeState>): void {
    this.state = {
      ...this.state,
      ...patch,
    };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private setLoading(
    loading: boolean,
    label?: string,
    error?: string,
    cancelOpts?: { readonly cancellable?: boolean; readonly onCancel?: () => void },
  ): void {
    const normalizedStateError = error === '' ? undefined : error;
    this.setState({
      loading,
      ...(error !== undefined ? { error: normalizedStateError } : loading ? { error: undefined } : {}),
    });
    this.ctx.onLoadingChange({
      loading,
      ...(label !== undefined ? { label } : {}),
      ...(error !== undefined ? { error } : loading ? { error: '' } : {}),
      ...(loading && cancelOpts?.cancellable
        ? {
            cancellable: true,
            ...(cancelOpts.onCancel ? { onCancel: cancelOpts.onCancel } : {}),
          }
        : {}),
    });
  }

  private beginCancellableOperation(kind: 'export' | 'sync', label: string): AbortController {
    this.activeAbortController = new AbortController();
    this.activeCancelKind = kind;
    this.hydratedSyncRunning = false;
    this.setLoading(true, label, undefined, {
      cancellable: true,
      onCancel: () => {
        void this.cancelActiveOperation();
      },
    });
    return this.activeAbortController;
  }

  private clearActiveOperation(controller?: AbortController): void {
    if (controller && this.activeAbortController !== controller) {
      return;
    }
    this.activeAbortController = null;
    this.activeCancelKind = null;
    this.hydratedSyncRunning = false;
  }

  async cancelActiveOperation(): Promise<void> {
    const kind = this.activeCancelKind;
    const wasHydrated = this.hydratedSyncRunning;
    const controller = this.activeAbortController;
    if (!kind && !controller) {
      return;
    }

    if (controller && !controller.signal.aborted) {
      controller.abort(new OperationCancelledError());
    }

    if (kind === 'export') {
      try {
        await this.ctx.sendBackgroundMessage<BackgroundCancelJobResponse>({
          type: 'DUOVOCAB_CANCEL_JOB',
          kind: 'duolingo_fetch',
        });
      } catch {
        // Non-fatal; local AbortController already prevents downloads and ignores results
      }
      return;
    }

    if (kind === 'sync' && (this.ctx.runBackgroundJobs || wasHydrated)) {
      let cancelRes: BackgroundCancelJobResponse | undefined;
      try {
        cancelRes = await this.ctx.sendBackgroundMessage<BackgroundCancelJobResponse>({
          type: 'DUOVOCAB_CANCEL_JOB',
          kind: 'sync',
        });
      } catch {
        // Non-fatal; fall through for hydrated cleanup
      }
      if (wasHydrated) {
        this.clearActiveOperation();
        if (cancelRes && !cancelRes.ok && cancelRes.error) {
          this.setLoading(false, undefined, cancelRes.error);
        } else {
          this.setLoading(false, undefined, '');
        }
      }
    }
  }

  async setAccordionState(sectionId: string, expanded: boolean): Promise<Record<string, boolean>> {
    this.setState({
      accordionStates: {
        ...this.state.accordionStates,
        [sectionId]: expanded,
      },
    });
    const persisted = await this.ctx.storageRepo.setAccordionState(sectionId, expanded);
    this.setState({ accordionStates: persisted });
    return persisted;
  }

  private buildAnkiGuideError(ankiUrl: string): string {
    if (this.state.platform.isIos) {
      return `Could not reach AnkiConnect at ${ankiUrl}. Ensure Anki desktop is running with AnkiConnect (code 2055492159) or export as APKG for AnkiMobile.`;
    }
    return `Could not reach AnkiConnect at ${ankiUrl}. Make sure Anki is running with add-on 2055492159.`;
  }

  async init(): Promise<HomeState> {
    this.setState({
      initialized: false,
      syncStatusMessage: undefined,
      warnings: [],
      ankiStatusMessage: undefined,
    });
    this.setLoading(true, '');

    try {
      const [settings, connections, accordionStates] = await Promise.all([
        this.ctx.storageRepo.getSettings(),
        this.ctx.storageRepo.getConnectionState(),
        this.ctx.storageRepo.getAccordionStates(),
      ]);

      let authResponse: DuolingoAuthResponse;
      try {
        authResponse = await this.ctx.sendBackgroundMessage<DuolingoAuthResponse>({
          type: 'DUOVOCAB_CHECK_DUOLINGO_AUTH',
        });
      } catch (err) {
        authResponse = {
          authenticated: false,
          reason: 'network_error',
          message: formatErrorMessage(err, 'Unable to verify Duolingo login session.'),
        };
      }

      if (authResponse && authResponse.authenticated) {
        const activeCourse = selectActiveCourse(authResponse.courses, settings);
        this.setState({
          initialized: true,
          authenticated: true,
          authMessage: undefined,
          courses: authResponse.courses,
          activeCourse,
          settings,
          connections,
          accordionStates: { ...accordionStates, ...this.state.accordionStates },
          error: undefined,
        });
        await this.ctx.onCourseChanged?.(activeCourse);
      } else {
        const authMessage =
          authResponse && !authResponse.authenticated
            ? authResponse.message
            : 'Not logged into Duolingo.';
        this.setState({
          initialized: true,
          authenticated: false,
          authMessage,
          courses: [],
          activeCourse: null,
          settings,
          connections,
          accordionStates: { ...accordionStates, ...this.state.accordionStates },
          error: undefined,
        });
        await this.ctx.onCourseChanged?.(null);
      }

      this.setLoading(false);

      // Hydrate any in-flight or recently completed background sync/connect jobs
      // so closing and reopening the popup never hides ongoing work or outcomes.
      if (this.ctx.runBackgroundJobs) {
        try {
          const jobsRes = await this.ctx.sendBackgroundMessage<BackgroundJobsStatusResponse>({
            type: 'DUOVOCAB_GET_ACTIVE_JOBS',
          });
          if (jobsRes?.ok) {
            const syncJob = jobsRes.jobs.sync;
            if (syncJob?.status === 'running') {
              this.activeCancelKind = 'sync';
              this.hydratedSyncRunning = true;
              this.setLoading(true, 'Syncing vocabulary...', undefined, {
                cancellable: true,
                onCancel: () => {
                  void this.cancelActiveOperation();
                },
              });
            } else if (syncJob?.status === 'succeeded' && syncJob.message) {
              this.setState({
                syncStatusMessage: syncJob.message,
                warnings: syncJob.warnings ?? [],
              });
            } else if (syncJob?.status === 'failed' && syncJob.error) {
              this.setState({ error: toFriendlyGoogleAuthError(syncJob.error) });
            }
          }
        } catch {
          // Non-fatal; popup still works cleanly
        }
      }
    } catch (err) {
      const message = formatErrorMessage(err, 'Failed to initialize Home view.');
      this.setState({ initialized: true });
      this.setLoading(false, undefined, message);
    }

    return this.state;
  }

  async selectCourse(courseId: string): Promise<DuolingoCourse | null> {
    const course = this.state.courses.find((c) => c.id === courseId) ?? null;
    if (!course) {
      return null;
    }

    const updatedSettings = await this.ctx.storageRepo.saveSettings({
      selectedCourseId: course.id,
      selectedFromLanguage: course.fromLanguage,
      selectedLearningLanguage: course.learningLanguage,
    });

    this.setState({
      settings: updatedSettings,
      activeCourse: course,
      error: undefined,
    });
    await this.ctx.onCourseChanged?.(course);
    return course;
  }

  markGoogleOAuthTabOpened(): void {
    this.setState({ googleOAuthTabOpened: true });
  }

  async connectGoogle(): Promise<boolean> {
    const settings = await this.ctx.storageRepo.getSettings();
    const clientId = DEFAULT_GOOGLE_CLIENT_ID;

    this.setState({ googleOAuthTabOpened: false });
    this.setLoading(true, 'Connecting Google Sheets...');
    try {
      const courseKey = resolveCourseKey(this.state.activeCourse, settings) ?? 'default';

      if (this.ctx.runBackgroundJobs) {
        const jobRes = await this.ctx.sendBackgroundMessage<BackgroundJobResponse>({
          type: 'DUOVOCAB_CONNECT_GOOGLE',
          clientId,
          courseKey,
        });
        const updatedConnections = await this.ctx.storageRepo.getConnectionState();
        if (!jobRes.ok) {
          this.setState({ settings, connections: updatedConnections, googleOAuthTabOpened: false });
          await this.ctx.onConnectionsChanged(updatedConnections);
          this.setLoading(
            false,
            undefined,
            toFriendlyGoogleAuthError(jobRes.error, 'Google authentication failed.'),
          );
          return false;
        }
        this.setState({
          settings,
          connections: updatedConnections,
          googleOAuthTabOpened: false,
          error: undefined,
        });
        await this.ctx.onConnectionsChanged(updatedConnections);
        this.setLoading(false, undefined, '');
        return true;
      }

      const authRes = await this.ctx.sendBackgroundMessage<BackgroundGoogleAuthResponse>({
        type: 'DUOVOCAB_GOOGLE_AUTH',
        interactive: true,
        clientId,
      });

      if (!authRes.ok) {
        this.setLoading(
          false,
          undefined,
          toFriendlyGoogleAuthError(authRes.error, 'Google authentication failed.'),
        );
        return false;
      }

      const meta = await this.ctx.sheetsRepo.ensureDuovocabSpreadsheet(
        authRes.accessToken,
        courseKey,
      );

      const currentConnections = await this.ctx.storageRepo.getConnectionState();
      const updatedConnections = await this.ctx.storageRepo.saveConnectionState({
        googleSheetsConnected: true,
        googleAccessToken: authRes.accessToken,
        googleTokenExpiresAt: authRes.expiresAt,
        googleSpreadsheetId: meta.spreadsheetId,
        googleSpreadsheetUrl: meta.spreadsheetUrl,
        googleSheetTabs: {
          ...(currentConnections.googleSheetTabs ?? {}),
          [courseKey]: meta.sheetId,
        },
      });

      this.setState({
        settings,
        connections: updatedConnections,
        googleOAuthTabOpened: false,
        error: undefined,
      });
      await this.ctx.onConnectionsChanged(updatedConnections);
      this.setLoading(false, undefined, '');
      return true;
    } catch (err) {
      this.setState({ googleOAuthTabOpened: false });
      const msg = toFriendlyGoogleAuthError(
        formatErrorMessage(err, 'Failed to connect Google Sheets.'),
      );
      this.setLoading(false, undefined, msg);
      return false;
    }
  }

  async checkAnki(): Promise<boolean> {
    if (this.state.platform.isFirefoxMobile && !this.state.platform.isIos) {
      const connections = await this.ctx.storageRepo.getConnectionState();
      const updatedConnections = connections.ankiConnectConnected
        ? await this.ctx.storageRepo.saveConnectionState({ ankiConnectConnected: false })
        : connections;
      if (connections.ankiConnectConnected) {
        await this.ctx.onConnectionsChanged(updatedConnections);
      }
      this.setState({
        connections: updatedConnections,
        showAnkiGuide: false,
        ankiStatusMessage: undefined,
        error: undefined,
        loading: false,
      });
      this.ctx.onLoadingChange({ loading: false, error: '' });
      return false;
    }

    this.setLoading(true, 'Checking AnkiConnect...');
    try {
      const connections = await this.ctx.storageRepo.getConnectionState();

      if (this.ctx.runBackgroundJobs) {
        const jobRes = await this.ctx.sendBackgroundMessage<BackgroundJobResponse>({
          type: 'DUOVOCAB_CONNECT_ANKI',
        });
        const updatedConnections = await this.ctx.storageRepo.getConnectionState();
        if (jobRes.ok && jobRes.job.ankiVersion !== undefined) {
          this.setState({
            connections: updatedConnections,
            ankiStatusMessage: `Connected to AnkiConnect (v${jobRes.job.ankiVersion}).`,
            showAnkiGuide: false,
            error: undefined,
          });
          await this.ctx.onConnectionsChanged(updatedConnections);
          this.setLoading(false, undefined, '');
          return true;
        }
        await this.ctx.onConnectionsChanged(updatedConnections);
        const guideError = this.buildAnkiGuideError(updatedConnections.ankiConnectUrl);
        this.setState({
          connections: updatedConnections,
          showAnkiGuide: true,
          ankiStatusMessage: guideError,
          error: guideError,
          loading: false,
        });
        this.ctx.onLoadingChange({ loading: false, error: '' });
        return false;
      }

      const version = await this.ctx.ankiRepo.checkConnection(connections.ankiConnectUrl);

      if (version !== null) {
        const updatedConnections = await this.ctx.storageRepo.saveConnectionState({
          ankiConnectConnected: true,
        });
        this.setState({
          connections: updatedConnections,
          ankiStatusMessage: `Connected to AnkiConnect (v${version}).`,
          showAnkiGuide: false,
          error: undefined,
        });
        await this.ctx.onConnectionsChanged(updatedConnections);
        this.setLoading(false, undefined, '');
        return true;
      }

      const updatedConnections = connections.ankiConnectConnected
        ? await this.ctx.storageRepo.saveConnectionState({ ankiConnectConnected: false })
        : connections;

      if (connections.ankiConnectConnected) {
        await this.ctx.onConnectionsChanged(updatedConnections);
      }

      const guideError = this.buildAnkiGuideError(connections.ankiConnectUrl);
      this.setState({
        connections: updatedConnections,
        showAnkiGuide: true,
        ankiStatusMessage: guideError,
        error: guideError,
        loading: false,
      });
      this.ctx.onLoadingChange({
        loading: false,
        error: '',
      });
      return false;
    } catch (err) {
      const msg = formatErrorMessage(err, 'Failed to check AnkiConnect.');
      this.setState({
        showAnkiGuide: true,
        ankiStatusMessage: msg,
        error: msg,
        loading: false,
      });
      this.ctx.onLoadingChange({
        loading: false,
        error: '',
      });
      return false;
    }
  }

  async connectAnki(): Promise<boolean> {
    return this.checkAnki();
  }

  private async ensureFreshGoogleConnection(
    connections: ConnectionState,
  ): Promise<ConnectionState> {
    if (!connections.googleSheetsConnected) {
      return connections;
    }

    const expiresAt = connections.googleTokenExpiresAt;
    const isExpired =
      !connections.googleAccessToken ||
      (typeof expiresAt === 'number' && expiresAt - TOKEN_EXPIRY_BUFFER_MS <= this.now());

    if (!isExpired) {
      return connections;
    }

    try {
      const refreshRes = await this.ctx.sendBackgroundMessage<BackgroundGoogleAuthResponse>({
        type: 'DUOVOCAB_GOOGLE_AUTH',
        interactive: false,
        clientId: DEFAULT_GOOGLE_CLIENT_ID,
      });

      if (refreshRes.ok) {
        const updated = await this.ctx.storageRepo.saveConnectionState({
          googleSheetsConnected: true,
          googleAccessToken: refreshRes.accessToken,
          googleTokenExpiresAt: refreshRes.expiresAt,
        });
        this.setState({ connections: updated });
        await this.ctx.onConnectionsChanged(updated);
        return updated;
      }
    } catch {
      // Fall through to clearing stale token
    }

    const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
    this.setState({ connections: cleared });
    await this.ctx.onConnectionsChanged(cleared);
    throw new GoogleAuthError(401, GOOGLE_SESSION_EXPIRED_MESSAGE);
  }

  private async fetchActiveCourseLexemes(
    course: DuolingoCourse | null,
    settings: AppSettings,
    signal?: AbortSignal,
  ): Promise<{
    readonly lexemes: readonly DuolingoLexeme[];
    readonly duolingoCheckSkipped: boolean;
    readonly skipReason?: string;
    readonly warning?: string;
  }> {
    throwIfOperationCancelled(signal);
    const fromLanguage = course?.fromLanguage ?? settings.selectedFromLanguage;
    const learningLanguage = course?.learningLanguage ?? settings.selectedLearningLanguage;

    if (!this.state.authenticated || !fromLanguage || !learningLanguage) {
      return {
        lexemes: [],
        duolingoCheckSkipped: true,
        ...(this.state.authMessage ? { skipReason: this.state.authMessage } : {}),
      };
    }

    const response = await this.ctx.sendBackgroundMessage<DuolingoLexemesResponse>({
      type: 'DUOVOCAB_FETCH_DUOLINGO',
      fromLanguage,
      learningLanguage,
    });

    if (response.ok) {
      throwIfOperationCancelled(signal);
      return {
        lexemes: response.lexemes,
        duolingoCheckSkipped: false,
        ...(response.warning !== undefined ? { warning: response.warning } : {}),
      };
    }

    if (response.cancelled) {
      throw new OperationCancelledError();
    }

    if (!response.authenticated) {
      throwIfOperationCancelled(signal);
      this.setState({
        authenticated: false,
        authMessage: response.error,
      });
      return {
        lexemes: [],
        duolingoCheckSkipped: true,
        ...(response.error ? { skipReason: response.error } : {}),
      };
    }

    throw new Error(response.error || 'Failed to fetch Duolingo learned vocabulary.');
  }

  async sync(): Promise<boolean> {
    const controller = this.beginCancellableOperation('sync', 'Syncing vocabulary...');
    const { signal } = controller;
    try {
      const settings = await this.ctx.storageRepo.getSettings();
      let connections = await this.ctx.storageRepo.getConnectionState();
      throwIfOperationCancelled(signal);

      const isFirefoxAndroid =
        this.state.platform.isFirefoxMobile && !this.state.platform.isIos;
      const ankiEnabled = !isFirefoxAndroid && connections.ankiConnectConnected;
      if (!connections.googleSheetsConnected && !ankiEnabled) {
        this.setLoading(
          false,
          undefined,
          isFirefoxAndroid
            ? 'Connect Google Sheets before syncing.'
            : 'Connect Google Sheets or AnkiConnect before syncing.',
        );
        return false;
      }

      const courseKey = resolveCourseKey(this.state.activeCourse, settings);
      const fromLanguage = resolveFromLanguage(this.state.activeCourse, settings);
      const learningLanguage = resolveLearningLanguage(this.state.activeCourse, settings) ?? '';
      if (!courseKey) {
        this.setLoading(
          false,
          undefined,
          'Select a Duolingo course before syncing.',
        );
        return false;
      }

      if (this.ctx.runBackgroundJobs) {
        const jobRes = await this.ctx.sendBackgroundMessage<BackgroundJobResponse>({
          type: 'DUOVOCAB_RUN_SYNC',
          courseKey,
          ...(fromLanguage !== undefined ? { fromLanguage } : {}),
          learningLanguage,
        });
        const latestConnections = await this.ctx.storageRepo.getConnectionState();
        if (
          latestConnections.googleSpreadsheetId !== connections.googleSpreadsheetId ||
          latestConnections.googleSheetsConnected !== connections.googleSheetsConnected
        ) {
          await this.ctx.onConnectionsChanged(latestConnections);
        }
        if (jobRes.cancelled || jobRes.job.status === 'cancelled') {
          this.setState({ settings, connections: latestConnections });
          this.setLoading(false, undefined, '');
          return false;
        }
        if (!jobRes.ok) {
          const msg = toFriendlyGoogleAuthError(jobRes.error, 'Vocabulary sync failed.');
          this.setState({ settings, connections: latestConnections });
          this.setLoading(false, undefined, msg);
          return false;
        }
        this.setState({
          settings,
          connections: latestConnections,
          syncStatusMessage: jobRes.job.message ?? 'Sync completed.',
          warnings: jobRes.job.warnings ?? [],
          error: undefined,
        });
        this.setLoading(false, undefined, '');
        return true;
      }

      connections = await this.ensureFreshGoogleConnection(connections);
      throwIfOperationCancelled(signal);
      const effectiveConnections =
        ankiEnabled === connections.ankiConnectConnected
          ? connections
          : { ...connections, ankiConnectConnected: false };
      const { lexemes, duolingoCheckSkipped, skipReason, warning: fetchWarning } =
        await this.fetchActiveCourseLexemes(this.state.activeCourse, settings, signal);

      const result = await this.ctx.syncService.sync({
        courseKey,
        learningLanguage,
        duolingoLexemes: lexemes,
        settings,
        connections: effectiveConnections,
        duolingoCheckSkipped,
        ...(skipReason ? { duolingoSkipReason: skipReason } : {}),
        signal,
      });

      const latestConnections = await this.ctx.storageRepo.getConnectionState();
      if (
        latestConnections.googleSpreadsheetId !== connections.googleSpreadsheetId ||
        latestConnections.googleSheetsConnected !== connections.googleSheetsConnected
      ) {
        await this.ctx.onConnectionsChanged(latestConnections);
      }

      const parts: string[] = [];
      if (result.sheetSynced) {
        parts.push('Google Sheets updated');
      }
      if (result.ankiSynced) {
        parts.push(
          `Anki: ${result.addedCount} added, ${result.updatedCount} updated, ${result.unchangedCount} unchanged`,
        );
      }
      const syncStatusMessage =
        parts.length > 0 ? `${parts.join(' · ')}.` : 'Sync completed.';

      this.setState({
        settings,
        connections: latestConnections,
        syncStatusMessage,
        warnings: fetchWarning ? [fetchWarning, ...result.warnings] : result.warnings,
        error: undefined,
      });
      this.setLoading(false, undefined, '');
      return true;
    } catch (err) {
      if (isOperationCancelledError(err)) {
        this.setLoading(false, undefined, '');
        return false;
      }
      if (err instanceof GoogleAuthError) {
        const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
        this.setState({ connections: cleared });
        await this.ctx.onConnectionsChanged(cleared);
        this.setLoading(
          false,
          undefined,
          toFriendlyGoogleAuthError(err, GOOGLE_SESSION_EXPIRED_MESSAGE),
        );
        return false;
      }

      const msg = formatErrorMessage(err, 'Vocabulary sync failed.');
      this.setLoading(false, undefined, msg);
      return false;
    } finally {
      this.clearActiveOperation(controller);
    }
  }

  private buildDuolingoOnlyEntries(
    lexemes: readonly DuolingoLexeme[],
    settings: AppSettings,
    learningLanguage?: string,
  ): VocabEntry[] {
    const deduped = deduplicateLexemes(lexemes);
    const entries: VocabEntry[] = [];

    for (const lexeme of deduped) {
      const word = lexeme.word.trim();
      const translation = lexeme.translation.trim();
      if (!word) {
        continue;
      }
      const romanization = shouldIncludeRomanizationColumn(
        learningLanguage,
        settings.disableRomanization,
      )
        ? formatVocabRomanization(word, settings, learningLanguage)
        : '';
      const tags = ['duo'] as const;

      entries.push({
        id: normalizeWordKey(word),
        word,
        translation,
        romanization,
        romanizationCustomized: false,
        tags,
        source: 'duolingo',
        contentHash: computeEntryContentHash({
          word,
          translation,
          romanization,
          tags,
        }),
      });
    }

    return entries;
  }

  async exportFormat(format: ExportFormat): Promise<ExportResult | null> {
    const controller = this.beginCancellableOperation('export', `Exporting ${format.toUpperCase()}...`);
    const { signal } = controller;
    try {
      const settings = await this.ctx.storageRepo.getSettings();
      let connections = await this.ctx.storageRepo.getConnectionState();
      throwIfOperationCancelled(signal);

      const courseKey = resolveCourseKey(this.state.activeCourse, settings);
      const learningLanguage = resolveLearningLanguage(this.state.activeCourse, settings);

      connections = await this.ensureFreshGoogleConnection(connections);
      const { lexemes, duolingoCheckSkipped } = await this.fetchActiveCourseLexemes(
        this.state.activeCourse,
        settings,
        signal,
      );

      let exportEntries: readonly VocabEntry[];

      if (connections.googleSheetsConnected && courseKey) {
        const accessToken = connections.googleAccessToken ?? '';
        const meta = connections.googleSpreadsheetId
          ? await this.ctx.sheetsRepo.ensureCourseSheetTab(
              accessToken,
              connections.googleSpreadsheetId,
              connections.googleSpreadsheetUrl ?? '',
              courseKey,
            )
          : await this.ctx.sheetsRepo.ensureDuovocabSpreadsheet(accessToken, courseKey);
        throwIfOperationCancelled(signal);

        if (
          connections.googleSpreadsheetId !== meta.spreadsheetId ||
          connections.googleSpreadsheetUrl !== meta.spreadsheetUrl ||
          connections.googleSheetTabs?.[courseKey] !== meta.sheetId
        ) {
          connections = await this.ctx.storageRepo.saveConnectionState({
            googleSpreadsheetId: meta.spreadsheetId,
            googleSpreadsheetUrl: meta.spreadsheetUrl,
            googleSheetTabs: {
              ...(connections.googleSheetTabs ?? {}),
              [courseKey]: meta.sheetId,
            },
          });
          this.setState({ connections });
          await this.ctx.onConnectionsChanged(connections);
        }

        const cache: CourseSyncCache = await this.ctx.storageRepo.getCourseSyncCache(courseKey);
        const { rows } = await this.ctx.sheetsRepo.readAllRows(
          accessToken,
          meta.spreadsheetId,
          meta.sheetTitle,
        );
        throwIfOperationCancelled(signal);
        const sheetEntries = parseSpreadsheetRows(rows, {
          learningLanguage,
          customRomanizedKeys: new Set(cache.customRomanizedKeys ?? []),
        });

        const { mergedEntries } = buildMergedEntriesAndDiff({
          duolingoLexemes: lexemes,
          sheetEntries,
          cache,
          settings,
          learningLanguage,
          duolingoCheckSkipped,
        });

        exportEntries = settings.includeNonDuolingoWords
          ? mergedEntries
          : mergedEntries.filter((entry) => entry.source !== 'manual');
      } else {
        exportEntries = this.buildDuolingoOnlyEntries(lexemes, settings, learningLanguage);
      }

      const fromLanguage = resolveFromLanguage(this.state.activeCourse, settings);
      const exportOptions = {
        deckTitle: buildLanguageDeckTitle(settings.ankiDeckTitle, learningLanguage),
        includeRomanization: shouldIncludeRomanizationColumn(
          learningLanguage,
          settings.disableRomanization,
        ),
        ...(fromLanguage ? { fromLanguage } : {}),
        ...(learningLanguage ? { learningLanguage } : {}),
      };

      throwIfOperationCancelled(signal);
      let result: ExportResult;
      if (format === 'apkg') {
        result = await buildApkgExport(exportEntries, exportOptions);
      } else if (format === 'xlsx') {
        result = buildXlsxExport(exportEntries, exportOptions);
      } else if (format === 'csv') {
        result = buildDelimitedExport(exportEntries, ',', exportOptions);
      } else {
        result = buildDelimitedExport(exportEntries, '\t', exportOptions);
      }

      throwIfOperationCancelled(signal);
      downloadBlob(result, this.downloader);
      this.setState({ settings, connections, error: undefined });
      this.setLoading(false, undefined, '');
      return result;
    } catch (err) {
      if (isOperationCancelledError(err)) {
        this.setLoading(false, undefined, '');
        return null;
      }
      if (err instanceof GoogleAuthError) {
        const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
        this.setState({ connections: cleared });
        await this.ctx.onConnectionsChanged(cleared);
        this.setLoading(
          false,
          undefined,
          err.message || 'Google Sheets authorization expired. Please reconnect Google Sheets.',
        );
        return null;
      }

      const msg = formatErrorMessage(err, `Failed to export ${format.toUpperCase()}.`);
      this.setLoading(false, undefined, msg);
      return null;
    } finally {
      this.clearActiveOperation(controller);
    }
  }

  async toggleIncludeNonDuolingo(value: boolean): Promise<AppSettings> {
    const updated = await this.ctx.storageRepo.saveSettings({
      includeNonDuolingoWords: value,
    });
    this.setState({ settings: updated });
    return updated;
  }
}
