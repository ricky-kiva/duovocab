import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  detectPlatform,
  type AppSettings,
  type ConnectionState,
  type PlatformInfo,
} from '../models/settings';
import type {
  BackgroundGoogleAuthResponse,
  CourseSyncCache,
} from '../models/sync';
import {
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
import { formatVocabRomanization } from '../services/romanize.service';
import { parseSpreadsheetRows } from '../services/spreadsheet.service';
import { buildMergedEntriesAndDiff } from '../services/sync.service';
import type { ControllerContext } from './types';

declare global {
  interface ImportMeta {
    readonly env?: {
      readonly VITE_GOOGLE_CLIENT_ID?: string;
    };
  }
}

export type BlobDownloader = (result: ExportResult) => void;

export interface HomeState {
  readonly initialized: boolean;
  readonly authenticated: boolean;
  readonly authMessage?: string;
  readonly courses: readonly DuolingoCourse[];
  readonly activeCourse: DuolingoCourse | null;
  readonly settings: AppSettings;
  readonly connections: ConnectionState;
  readonly platform: PlatformInfo;
  readonly showAnkiGuide: boolean;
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
  readonly googleClientIdFallback?: string;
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

function getBuildGoogleClientId(): string {
  try {
    return import.meta.env?.VITE_GOOGLE_CLIENT_ID?.trim() ?? '';
  } catch {
    return '';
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
  private readonly googleClientIdFallback?: string;
  private readonly userAgent?: string;
  private readonly listeners = new Set<(state: HomeState) => void>();
  private state: HomeState;

  constructor(ctx: ControllerContext, options: HomeControllerOptions = {}) {
    this.ctx = ctx;
    this.downloader = options.downloader;
    this.now = options.now ?? (() => Date.now());
    this.googleClientIdFallback = options.googleClientIdFallback;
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
      platform,
      showAnkiGuide: platform.isFirefoxMobile,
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

  private setLoading(loading: boolean, label?: string, error?: string): void {
    this.setState({
      loading,
      ...(error !== undefined ? { error } : loading ? { error: undefined } : {}),
    });
    this.ctx.onLoadingChange({
      loading,
      ...(label !== undefined ? { label } : {}),
      ...(error !== undefined ? { error } : loading ? { error: '' } : {}),
    });
  }

  private resolveGoogleClientId(settings: AppSettings): string {
    const fromSettings = settings.googleClientId?.trim();
    if (fromSettings) {
      return fromSettings;
    }
    const fromOption = this.googleClientIdFallback?.trim();
    if (fromOption) {
      return fromOption;
    }
    return getBuildGoogleClientId();
  }

  private buildAnkiGuideError(ankiUrl: string): string {
    if (this.state.platform.isIos) {
      return `Could not reach AnkiConnect at ${ankiUrl}. Ensure Anki desktop is running with AnkiConnect (add-on 2055492159) or export an .apkg file below to import into AnkiMobile.`;
    }
    if (this.state.platform.isFirefoxMobile) {
      return `Could not reach AnkiConnect at ${ankiUrl}. Automatic import on Firefox Mobile requires AnkiConnectDroid APK running on your device, or use .apkg export for semi-automatic import.`;
    }
    return `Could not reach AnkiConnect at ${ankiUrl}. Make sure Anki is running with the AnkiConnect add-on (code 2055492159) installed and listening at ${ankiUrl}.`;
  }

  async init(): Promise<HomeState> {
    this.setState({
      initialized: false,
      syncStatusMessage: undefined,
      warnings: [],
      ankiStatusMessage: undefined,
    });
    this.setLoading(true, 'Checking Duolingo session...');

    try {
      const [settings, connections] = await Promise.all([
        this.ctx.storageRepo.getSettings(),
        this.ctx.storageRepo.getConnectionState(),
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
          error: undefined,
        });
        await this.ctx.onCourseChanged?.(null);
      }

      this.setLoading(false);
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

  async connectGoogle(): Promise<boolean> {
    const settings = await this.ctx.storageRepo.getSettings();
    const clientId = this.resolveGoogleClientId(settings);
    if (!clientId) {
      const msg =
        'Google OAuth Client ID is missing. Open Settings and enter your Google OAuth Client ID before connecting.';
      this.setState({ settings });
      this.setLoading(false, undefined, msg);
      return false;
    }

    this.setLoading(true, 'Connecting Google Sheets...');
    try {
      const authRes = await this.ctx.sendBackgroundMessage<BackgroundGoogleAuthResponse>({
        type: 'DUOVOCAB_GOOGLE_AUTH',
        interactive: true,
        clientId,
      });

      if (!authRes.ok) {
        this.setLoading(false, undefined, authRes.error || 'Google authentication failed.');
        return false;
      }

      const courseKey = resolveCourseKey(this.state.activeCourse, settings) ?? 'default';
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
        error: undefined,
      });
      await this.ctx.onConnectionsChanged(updatedConnections);
      this.setLoading(false, undefined, '');
      return true;
    } catch (err) {
      const msg = formatErrorMessage(err, 'Failed to connect Google Sheets.');
      this.setLoading(false, undefined, msg);
      return false;
    }
  }

  async checkAnki(): Promise<boolean> {
    this.setLoading(true, 'Checking AnkiConnect...');
    try {
      const connections = await this.ctx.storageRepo.getConnectionState();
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
      const hideHomeConnections = this.state.settings.hideHomeConnections;
      this.setState({
        connections: updatedConnections,
        showAnkiGuide: true,
        ankiStatusMessage: guideError,
        error: guideError,
        loading: false,
      });
      this.ctx.onLoadingChange({
        loading: false,
        error: hideHomeConnections ? guideError : '',
      });
      return false;
    } catch (err) {
      const msg = formatErrorMessage(err, 'Failed to check AnkiConnect.');
      const hideHomeConnections = this.state.settings.hideHomeConnections;
      this.setState({
        showAnkiGuide: true,
        ankiStatusMessage: msg,
        error: msg,
        loading: false,
      });
      this.ctx.onLoadingChange({
        loading: false,
        error: hideHomeConnections ? msg : '',
      });
      return false;
    }
  }

  async connectAnki(): Promise<boolean> {
    return this.checkAnki();
  }

  private async ensureFreshGoogleConnection(
    connections: ConnectionState,
    settings: AppSettings,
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

    const clientId = this.resolveGoogleClientId(settings);
    if (clientId) {
      try {
        const refreshRes = await this.ctx.sendBackgroundMessage<BackgroundGoogleAuthResponse>({
          type: 'DUOVOCAB_GOOGLE_AUTH',
          interactive: false,
          clientId,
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
    }

    const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
    this.setState({ connections: cleared });
    await this.ctx.onConnectionsChanged(cleared);
    throw new GoogleAuthError(
      401,
      'Google Sheets session expired. Please reconnect Google Sheets.',
    );
  }

  private async fetchActiveCourseLexemes(
    course: DuolingoCourse | null,
    settings: AppSettings,
  ): Promise<{ readonly lexemes: readonly DuolingoLexeme[]; readonly duolingoCheckSkipped: boolean }> {
    const fromLanguage = course?.fromLanguage ?? settings.selectedFromLanguage;
    const learningLanguage = course?.learningLanguage ?? settings.selectedLearningLanguage;

    if (!this.state.authenticated || !fromLanguage || !learningLanguage) {
      return { lexemes: [], duolingoCheckSkipped: true };
    }

    const response = await this.ctx.sendBackgroundMessage<DuolingoLexemesResponse>({
      type: 'DUOVOCAB_FETCH_DUOLINGO',
      fromLanguage,
      learningLanguage,
    });

    if (response.ok) {
      return { lexemes: response.lexemes, duolingoCheckSkipped: false };
    }

    if (!response.authenticated) {
      this.setState({
        authenticated: false,
        authMessage: response.error,
      });
      return { lexemes: [], duolingoCheckSkipped: true };
    }

    throw new Error(response.error || 'Failed to fetch Duolingo learned vocabulary.');
  }

  async sync(): Promise<boolean> {
    this.setLoading(true, 'Syncing vocabulary...');
    try {
      const settings = await this.ctx.storageRepo.getSettings();
      let connections = await this.ctx.storageRepo.getConnectionState();

      if (!connections.googleSheetsConnected && !connections.ankiConnectConnected) {
        this.setLoading(
          false,
          undefined,
          'Connect Google Sheets or AnkiConnect before syncing.',
        );
        return false;
      }

      const courseKey = resolveCourseKey(this.state.activeCourse, settings);
      const learningLanguage = resolveLearningLanguage(this.state.activeCourse, settings) ?? '';
      if (!courseKey) {
        this.setLoading(
          false,
          undefined,
          'Select a Duolingo course before syncing.',
        );
        return false;
      }

      connections = await this.ensureFreshGoogleConnection(connections, settings);
      const { lexemes, duolingoCheckSkipped } = await this.fetchActiveCourseLexemes(
        this.state.activeCourse,
        settings,
      );

      const result = await this.ctx.syncService.sync({
        courseKey,
        learningLanguage,
        duolingoLexemes: lexemes,
        settings,
        connections,
        duolingoCheckSkipped,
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
        warnings: result.warnings,
        error: undefined,
      });
      this.setLoading(false, undefined, '');
      return true;
    } catch (err) {
      if (err instanceof GoogleAuthError) {
        const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
        this.setState({ connections: cleared });
        await this.ctx.onConnectionsChanged(cleared);
        this.setLoading(
          false,
          undefined,
          err.message || 'Google Sheets authorization expired. Please reconnect Google Sheets.',
        );
        return false;
      }

      const msg = formatErrorMessage(err, 'Vocabulary sync failed.');
      this.setLoading(false, undefined, msg);
      return false;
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
      const romanization = settings.disableRomanization
        ? ''
        : formatVocabRomanization(word, settings, learningLanguage);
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
    this.setLoading(true, `Exporting ${format.toUpperCase()}...`);
    try {
      const settings = await this.ctx.storageRepo.getSettings();
      let connections = await this.ctx.storageRepo.getConnectionState();

      const courseKey = resolveCourseKey(this.state.activeCourse, settings);
      const learningLanguage = resolveLearningLanguage(this.state.activeCourse, settings);

      connections = await this.ensureFreshGoogleConnection(connections, settings);
      const { lexemes, duolingoCheckSkipped } = await this.fetchActiveCourseLexemes(
        this.state.activeCourse,
        settings,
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

      const exportOptions = {
        deckTitle: settings.ankiDeckTitle,
        includeRomanization: !settings.disableRomanization,
      };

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

      downloadBlob(result, this.downloader);
      this.setState({ settings, connections, error: undefined });
      this.setLoading(false, undefined, '');
      return result;
    } catch (err) {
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
