import {
  DEFAULT_GOOGLE_CLIENT_ID,
  type AppSettings,
  type ConnectionState,
} from '../models/settings';
import {
  GOOGLE_SESSION_EXPIRED_MESSAGE,
  toFriendlyGoogleAuthError,
  type BackgroundGoogleAuthResponse,
  type BackgroundJobResponse,
  type BackgroundJobsStatusResponse,
  type CourseSyncCache,
} from '../models/sync';
import {
  computeEntryContentHash,
  formatCoursePairLabel,
  normalizeWordKey,
  type DuolingoLexeme,
  type VocabEntry,
  type VocabSource,
} from '../models/vocab';
import type { DuolingoLexemesResponse } from '../repositories/duolingo.repo';
import { GoogleAuthError, type SheetMetadata } from '../repositories/sheets.repo';
import {
  bulkAssignTags,
  bulkRemoveTags,
  fillMissingRomanization,
  generateBaseCsvTemplate,
  generateBaseXlsxTemplate,
  isNonRomanLanguage,
  parseAndValidateImportFile,
  parseSpreadsheetRows,
  parseTagList,
  sanitizeEntries,
  shouldIncludeRomanizationColumn,
  toSheetRows,
  type BulkTagRange,
  type SanitizeResult,
  type SkippedWorksheetInfo,
} from '../services/spreadsheet.service';
import type { ControllerContext } from './types';

export interface SpreadsheetState {
  readonly courseKey: string;
  readonly fromLanguage?: string;
  readonly learningLanguage?: string;
  readonly courseLabel: string;
  readonly isNonRomanCourse: boolean;
  readonly includeRomanizationColumn: boolean;
  readonly entries: readonly VocabEntry[];
  readonly disableRomanization: boolean;
  readonly simplifyRomanization: boolean;
  readonly spreadsheetUrl?: string;
  readonly loading: boolean;
  readonly hasLoaded: boolean;
  readonly warning?: string;
  readonly error?: string;
  readonly statusMessage?: string;
}

export interface RowUpdatePatch {
  readonly word?: string;
  readonly translation?: string;
  readonly romanization?: string;
  readonly tags?: readonly string[];
}

export interface BulkTagActionResult {
  readonly ok: boolean;
  readonly matchedCount: number;
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface BulkRemoveTagActionResult {
  readonly ok: boolean;
  readonly matchedCount: number;
  readonly removedTagCount: number;
  readonly blockedProtectedTags: readonly string[];
  readonly warning?: string;
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface SanitizeActionResult {
  readonly ok: boolean;
  readonly result?: SanitizeResult;
  readonly removedSheetTitles?: readonly string[];
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface FillRomanizationActionResult {
  readonly ok: boolean;
  readonly updatedCount: number;
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface ImportFileOptions {
  readonly fromLanguage?: string;
  readonly learningLanguage?: string;
}

export interface ImportFileActionResult {
  readonly ok: boolean;
  readonly importedCount: number;
  readonly importedSheets: readonly string[];
  readonly skippedSheets: readonly SkippedWorksheetInfo[];
  readonly skippedCount: number;
  readonly ignoredLanguageSelection: boolean;
  readonly warning?: string;
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface DownloadTemplateActionResult {
  readonly ok: boolean;
  readonly filename: string;
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface ImportableFile {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface DownloadFilePayload {
  readonly filename: string;
  readonly mimeType: string;
  readonly data: Uint8Array;
}

export type FileDownloader = (payload: DownloadFilePayload) => void | Promise<void>;

export interface SpreadsheetControllerDeps {
  readonly downloadFile?: FileDownloader;
  readonly now?: () => number;
}

interface ResolvedCourseInfo {
  readonly courseKey: string;
  readonly fromLanguage?: string;
  readonly learningLanguage?: string;
  readonly courseLabel: string;
}

const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const SUPPORTED_IMPORT_EXTENSIONS = ['.csv', '.tsv', '.xlsx', '.xls'] as const;
const CSV_TEMPLATE_FILENAME = 'duovocab-template.csv';
const XLSX_TEMPLATE_FILENAME = 'duovocab-template.xlsx';
const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function defaultDownloadFile(payload: DownloadFilePayload): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error('File download API is unavailable in this environment.');
  }

  const copy = new Uint8Array(payload.data);
  const blob = new Blob([copy], { type: payload.mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = payload.filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

function normalizeTagArray(tags: readonly string[], placeDuoFirst: boolean): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const token = trimmed.toLowerCase() === 'duo' ? 'duo' : trimmed;
    if (seen.has(token)) {
      continue;
    }
    seen.add(token);
    ordered.push(token);
  }

  if (placeDuoFirst && seen.has('duo')) {
    return ['duo', ...ordered.filter((t) => t !== 'duo')];
  }

  return ordered;
}

function hasSupportedImportExtension(filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  return SUPPORTED_IMPORT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export class SpreadsheetController {
  private readonly ctx: ControllerContext;
  private readonly downloadFile: FileDownloader;
  private readonly now: () => number;
  private readonly listeners = new Set<(state: SpreadsheetState) => void>();

  private state: SpreadsheetState = {
    courseKey: 'default',
    courseLabel: 'default',
    isNonRomanCourse: false,
    includeRomanizationColumn: false,
    entries: [],
    disableRomanization: false,
    simplifyRomanization: false,
    loading: false,
    hasLoaded: false,
  };

  constructor(ctx: ControllerContext, deps: SpreadsheetControllerDeps = {}) {
    this.ctx = ctx;
    this.downloadFile = deps.downloadFile ?? defaultDownloadFile;
    this.now = deps.now ?? (() => Date.now());
  }

  getState(): SpreadsheetState {
    return this.state;
  }

  subscribe(listener: (state: SpreadsheetState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: SpreadsheetState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private buildCourseStateFields(
    courseInfo: ResolvedCourseInfo,
    settings: Pick<AppSettings, 'disableRomanization' | 'simplifyRomanization'>,
  ): Pick<
    SpreadsheetState,
    | 'courseKey'
    | 'fromLanguage'
    | 'learningLanguage'
    | 'courseLabel'
    | 'isNonRomanCourse'
    | 'includeRomanizationColumn'
    | 'disableRomanization'
    | 'simplifyRomanization'
  > {
    const isNonRomanCourse = Boolean(
      courseInfo.learningLanguage && isNonRomanLanguage(courseInfo.learningLanguage),
    );
    const includeRomanizationColumn = shouldIncludeRomanizationColumn(
      courseInfo.learningLanguage,
      settings.disableRomanization,
    );
    return {
      courseKey: courseInfo.courseKey,
      ...(courseInfo.fromLanguage !== undefined ? { fromLanguage: courseInfo.fromLanguage } : {}),
      ...(courseInfo.learningLanguage !== undefined
        ? { learningLanguage: courseInfo.learningLanguage }
        : {}),
      courseLabel: courseInfo.courseLabel,
      isNonRomanCourse,
      includeRomanizationColumn,
      disableRomanization: settings.disableRomanization,
      simplifyRomanization: settings.simplifyRomanization,
    };
  }

  private resolveCourseInfo(settings: AppSettings): ResolvedCourseInfo {
    const activeCourse = this.ctx.getActiveCourse?.() ?? null;
    const fromLanguage =
      activeCourse?.fromLanguage?.trim() || settings.selectedFromLanguage?.trim() || undefined;
    const learningLanguage =
      activeCourse?.learningLanguage?.trim() ||
      settings.selectedLearningLanguage?.trim() ||
      undefined;

    const courseKey =
      fromLanguage && learningLanguage ? `${fromLanguage}->${learningLanguage}` : 'default';
    const courseLabel =
      fromLanguage && learningLanguage
        ? formatCoursePairLabel(fromLanguage, learningLanguage)
        : 'default';

    return {
      courseKey,
      courseLabel,
      ...(fromLanguage !== undefined ? { fromLanguage } : {}),
      ...(learningLanguage !== undefined ? { learningLanguage } : {}),
    };
  }

  async refreshForCourse(): Promise<void> {
    const settings = await this.ctx.storageRepo.getSettings();
    const courseInfo = this.resolveCourseInfo(settings);
    const courseFields = this.buildCourseStateFields(courseInfo, settings);
    const courseChanged = this.state.courseKey !== courseInfo.courseKey;

    this.setState({
      ...this.state,
      ...courseFields,
      ...(courseChanged
        ? {
            entries: [],
            hasLoaded: false,
            spreadsheetUrl: undefined,
            warning: undefined,
            statusMessage: undefined,
            error: undefined,
          }
        : {}),
    });
  }

  private async resolveValidAccessToken(): Promise<{
    readonly accessToken: string;
    readonly connections: ConnectionState;
  }> {
    let conn = await this.ctx.storageRepo.getConnectionState();
    if (!conn.googleSheetsConnected) {
      throw new GoogleAuthError(
        401,
        'Google Sheets is not connected. Please connect Google Sheets first.',
      );
    }

    const currentToken = conn.googleAccessToken?.trim() ?? '';
    const isExpired =
      conn.googleTokenExpiresAt !== undefined &&
      conn.googleTokenExpiresAt <= this.now() + TOKEN_EXPIRY_BUFFER_MS;

    if (currentToken.length > 0 && !isExpired) {
      return { accessToken: currentToken, connections: conn };
    }

    let authResponse: BackgroundGoogleAuthResponse | null = null;
    try {
      authResponse = await this.ctx.sendBackgroundMessage<BackgroundGoogleAuthResponse>({
        type: 'DUOVOCAB_GOOGLE_AUTH',
        interactive: false,
        clientId: DEFAULT_GOOGLE_CLIENT_ID,
      });
    } catch (err) {
      const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
      await this.ctx.onConnectionsChanged(cleared);
      throw new GoogleAuthError(
        401,
        toFriendlyGoogleAuthError(err, GOOGLE_SESSION_EXPIRED_MESSAGE),
      );
    }

    if (!authResponse || !authResponse.ok || !authResponse.accessToken.trim()) {
      const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
      await this.ctx.onConnectionsChanged(cleared);
      const reason =
        authResponse && !authResponse.ok && authResponse.error.trim().length > 0
          ? toFriendlyGoogleAuthError(authResponse.error, GOOGLE_SESSION_EXPIRED_MESSAGE)
          : GOOGLE_SESSION_EXPIRED_MESSAGE;
      throw new GoogleAuthError(401, reason);
    }

    conn = await this.ctx.storageRepo.saveConnectionState({
      googleSheetsConnected: true,
      googleAccessToken: authResponse.accessToken,
      googleTokenExpiresAt: authResponse.expiresAt,
    });
    await this.ctx.onConnectionsChanged(conn);

    return { accessToken: authResponse.accessToken, connections: conn };
  }

  private async ensureCourseSheetMeta(
    accessToken: string,
    conn: ConnectionState,
    courseKey: string,
  ): Promise<SheetMetadata> {
    const meta = conn.googleSpreadsheetId
      ? await this.ctx.sheetsRepo.ensureCourseSheetTab(
          accessToken,
          conn.googleSpreadsheetId,
          conn.googleSpreadsheetUrl ?? '',
          courseKey,
        )
      : await this.ctx.sheetsRepo.ensureDuovocabSpreadsheet(accessToken, courseKey);

    if (
      conn.googleSpreadsheetId !== meta.spreadsheetId ||
      conn.googleSpreadsheetUrl !== meta.spreadsheetUrl ||
      conn.googleSheetTabs?.[courseKey] !== meta.sheetId
    ) {
      const updatedConn = await this.ctx.storageRepo.saveConnectionState({
        googleSpreadsheetId: meta.spreadsheetId,
        googleSpreadsheetUrl: meta.spreadsheetUrl,
        googleSheetTabs: {
          ...(conn.googleSheetTabs ?? {}),
          [courseKey]: meta.sheetId,
        },
      });
      await this.ctx.onConnectionsChanged(updatedConn);
    }

    return meta;
  }

  private async readEntriesFromSheet(
    accessToken: string,
    meta: SheetMetadata,
    courseInfo: ResolvedCourseInfo,
  ): Promise<VocabEntry[]> {
    const cache = await this.ctx.storageRepo.getCourseSyncCache(courseInfo.courseKey);
    const customRomanizedKeys = new Set(cache.customRomanizedKeys ?? []);
    const { rows } = await this.ctx.sheetsRepo.readAllRows(
      accessToken,
      meta.spreadsheetId,
      meta.sheetTitle,
    );
    return parseSpreadsheetRows(rows, {
      ...(courseInfo.learningLanguage !== undefined
        ? { learningLanguage: courseInfo.learningLanguage }
        : {}),
      customRomanizedKeys,
    });
  }

  private async handleActionError(err: unknown, fallbackMessage: string): Promise<string> {
    if (err instanceof GoogleAuthError) {
      const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
      await this.ctx.onConnectionsChanged(cleared);
    }
    return extractErrorMessage(err, fallbackMessage);
  }

  private async runWithLoading<T>(
    label: string,
    action: () => Promise<{ readonly result: T; readonly error?: string }>,
  ): Promise<T> {
    this.setState({
      ...this.state,
      loading: true,
      error: undefined,
    });
    this.ctx.onLoadingChange({ loading: true, label });

    let errorText: string | undefined;
    try {
      const outcome = await action();
      errorText = outcome.error;
      return outcome.result;
    } finally {
      if (this.state.loading) {
        this.setState({
          ...this.state,
          loading: false,
        });
      }
      this.ctx.onLoadingChange(
        errorText !== undefined && errorText.length > 0
          ? { loading: false, label, error: errorText }
          : { loading: false, label, error: '' },
      );
    }
  }

  private async fetchDuolingoLexemesForSanitize(
    courseInfo: ResolvedCourseInfo,
  ): Promise<readonly DuolingoLexeme[] | null> {
    if (!courseInfo.fromLanguage || !courseInfo.learningLanguage) {
      return null;
    }

    try {
      const response = await this.ctx.sendBackgroundMessage<DuolingoLexemesResponse>({
        type: 'DUOVOCAB_FETCH_DUOLINGO',
        fromLanguage: courseInfo.fromLanguage,
        learningLanguage: courseInfo.learningLanguage,
      });

      if (isRecord(response) && response.ok === true && Array.isArray(response.lexemes)) {
        return response.lexemes as readonly DuolingoLexeme[];
      }
      return null;
    } catch {
      return null;
    }
  }

  async loadRows(): Promise<SpreadsheetState> {
    this.setState({
      ...this.state,
      warning: undefined,
      statusMessage: undefined,
      error: undefined,
    });

    return this.runWithLoading('Loading spreadsheet...', async () => {
      try {
        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        if (this.state.courseKey !== courseInfo.courseKey) {
          this.setState({
            ...this.state,
            ...this.buildCourseStateFields(courseInfo, settings),
            entries: [],
            hasLoaded: false,
            spreadsheetUrl: undefined,
            warning: undefined,
            statusMessage: undefined,
          });
        }

        const { accessToken, connections } = await this.resolveValidAccessToken();
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);
        const entries = await this.readEntriesFromSheet(accessToken, meta, courseInfo);

        let warning: string | undefined;
        let statusMessage: string | undefined;
        if (this.ctx.runBackgroundJobs) {
          try {
            const jobsRes = await this.ctx.sendBackgroundMessage<BackgroundJobsStatusResponse>({
              type: 'DUOVOCAB_GET_ACTIVE_JOBS',
            });
            const sanitizeJob = jobsRes?.ok ? jobsRes.jobs.sanitize : undefined;
            if (sanitizeJob?.status === 'running') {
              statusMessage = 'Sanitizing spreadsheet...';
            } else if (sanitizeJob?.status === 'succeeded' && sanitizeJob.courseKey === courseInfo.courseKey) {
              statusMessage = sanitizeJob.message;
              warning = sanitizeJob.warning;
            }
          } catch {
            // Non-fatal
          }
        }

        const nextState: SpreadsheetState = {
          ...this.buildCourseStateFields(courseInfo, settings),
          entries,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          ...(warning !== undefined ? { warning } : {}),
          ...(statusMessage !== undefined ? { statusMessage } : {}),
        };
        this.setState(nextState);
        return { result: nextState };
      } catch (err) {
        const error = await this.handleActionError(err, 'Failed to load spreadsheet rows.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return { result: nextState, error };
      }
    });
  }

  async updateRow(index: number, patch: RowUpdatePatch): Promise<SpreadsheetState> {
    return this.runWithLoading('Saving row...', async () => {
      try {
        if (this.state.hasLoaded) {
          const preloaded = this.state.entries[index];
          if (!preloaded) {
            const error = `Row ${index + 1} does not exist.`;
            const nextState: SpreadsheetState = {
              ...this.state,
              loading: false,
              error,
              statusMessage: undefined,
            };
            this.setState(nextState);
            return { result: nextState, error };
          }

          const preWord = (patch.word ?? preloaded.word).trim();
          const preTranslation = (patch.translation ?? preloaded.translation).trim();
          if (preWord.length === 0 || preTranslation.length === 0) {
            const error =
              preWord.length === 0
                ? 'Word cannot be empty.'
                : 'Translation cannot be empty.';
            const nextState: SpreadsheetState = {
              ...this.state,
              loading: false,
              error,
              statusMessage: undefined,
            };
            this.setState(nextState);
            return { result: nextState, error };
          }
        }

        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        const { accessToken, connections } = await this.resolveValidAccessToken();
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? [...this.state.entries]
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);

        const current = baseEntries[index];
        if (!current) {
          const error = `Row ${index + 1} does not exist.`;
          const nextState: SpreadsheetState = {
            ...this.state,
            loading: false,
            error,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return { result: nextState, error };
        }

        const nextWord = (patch.word ?? current.word).trim();
        const nextTranslation = (patch.translation ?? current.translation).trim();
        if (nextWord.length === 0 || nextTranslation.length === 0) {
          const error =
            nextWord.length === 0
              ? 'Word cannot be empty.'
              : 'Translation cannot be empty.';
          const nextState: SpreadsheetState = {
            ...this.state,
            loading: false,
            error,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return { result: nextState, error };
        }

        const nextRomanization = (patch.romanization ?? current.romanization).trim();
        const rawTags = patch.tags !== undefined ? patch.tags : current.tags;
        const wasDuo = current.source === 'duolingo' || current.tags.includes('duo');
        const hasDuo =
          wasDuo || rawTags.some((t) => t.trim().toLowerCase() === 'duo');
        const nextTags = normalizeTagArray(
          wasDuo ? ['duo', ...rawTags] : rawTags,
          hasDuo,
        );
        const nextSource: VocabSource = nextTags.includes('duo') ? 'duolingo' : 'manual';

        const romanizationChanged =
          patch.romanization !== undefined && nextRomanization !== current.romanization.trim();
        const nextRomanizationCustomized = romanizationChanged
          ? nextRomanization.length > 0
          : current.romanizationCustomized;

        const nextId = normalizeWordKey(nextWord);
        const updatedEntry: VocabEntry = {
          id: nextId,
          word: nextWord,
          translation: nextTranslation,
          romanization: nextRomanization,
          romanizationCustomized: nextRomanizationCustomized,
          tags: nextTags,
          source: nextSource,
          contentHash: computeEntryContentHash({
            word: nextWord,
            translation: nextTranslation,
            romanization: nextRomanization,
            tags: nextTags,
          }),
        };

        const nextEntries = baseEntries.map((entry, idx) => (idx === index ? updatedEntry : entry));
        const includeRomanizationColumn = shouldIncludeRomanizationColumn(
          courseInfo.learningLanguage,
          settings.disableRomanization,
        );

        await this.ctx.sheetsRepo.writeSanitizedSheet(
          accessToken,
          meta,
          toSheetRows(nextEntries),
          { includeRomanizationColumn },
        );

        if (romanizationChanged || nextId !== current.id) {
          const cache = await this.ctx.storageRepo.getCourseSyncCache(courseInfo.courseKey);
          const customSet = new Set(cache.customRomanizedKeys ?? []);

          if (current.id !== nextId && !nextEntries.some((e) => e.id === current.id)) {
            customSet.delete(current.id);
          }

          if (updatedEntry.romanizationCustomized) {
            customSet.add(updatedEntry.id);
          } else if (romanizationChanged) {
            customSet.delete(updatedEntry.id);
          }

          const updatedCache: CourseSyncCache = {
            ...cache,
            customRomanizedKeys: Array.from(customSet),
          };
          await this.ctx.storageRepo.saveCourseSyncCache(updatedCache);
        }

        const nextState: SpreadsheetState = {
          ...this.buildCourseStateFields(courseInfo, settings),
          entries: nextEntries,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          statusMessage: `Saved row ${index + 1}.`,
        };
        this.setState(nextState);
        return { result: nextState };
      } catch (err) {
        const error = await this.handleActionError(err, 'Failed to update spreadsheet row.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return { result: nextState, error };
      }
    });
  }

  async bulkTag(range: BulkTagRange, tagsInput: string): Promise<BulkTagActionResult> {
    return this.runWithLoading<BulkTagActionResult>('Applying bulk tags...', async () => {
      try {
        const precomputedTagResult = this.state.hasLoaded
          ? bulkAssignTags(this.state.entries, range, tagsInput)
          : null;
        if (precomputedTagResult && precomputedTagResult.error !== undefined) {
          const nextState: SpreadsheetState = {
            ...this.state,
            loading: false,
            error: precomputedTagResult.error,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return {
            result: {
              ok: false,
              matchedCount: 0,
              error: precomputedTagResult.error,
              state: nextState,
            },
            error: precomputedTagResult.error,
          };
        }

        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        const { accessToken, connections } = await this.resolveValidAccessToken();
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? this.state.entries
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);
        const tagResult =
          precomputedTagResult ?? bulkAssignTags(baseEntries, range, tagsInput);
        if (tagResult.error !== undefined) {
          const nextState: SpreadsheetState = {
            ...this.buildCourseStateFields(courseInfo, settings),
            entries: baseEntries,
            spreadsheetUrl: meta.spreadsheetUrl,
            loading: false,
            hasLoaded: true,
            error: tagResult.error,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return {
            result: {
              ok: false,
              matchedCount: 0,
              error: tagResult.error,
              state: nextState,
            },
            error: tagResult.error,
          };
        }

        const includeRomanizationColumn = shouldIncludeRomanizationColumn(
          courseInfo.learningLanguage,
          settings.disableRomanization,
        );

        await this.ctx.sheetsRepo.writeSanitizedSheet(
          accessToken,
          meta,
          toSheetRows(tagResult.entries),
          { includeRomanizationColumn },
        );

        const nextState: SpreadsheetState = {
          ...this.buildCourseStateFields(courseInfo, settings),
          entries: tagResult.entries,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          statusMessage: `Applied tags to ${tagResult.matchedCount} row(s).`,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            matchedCount: tagResult.matchedCount,
            state: nextState,
          },
        };
      } catch (err) {
        const error = await this.handleActionError(err, 'Failed to apply bulk tags.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return {
          result: {
            ok: false,
            matchedCount: 0,
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }

  async bulkRemoveTags(range: BulkTagRange, tagsInput: string): Promise<BulkRemoveTagActionResult> {
    return this.runWithLoading<BulkRemoveTagActionResult>('Removing bulk tags...', async () => {
      try {
        const precomputed = this.state.hasLoaded
          ? bulkRemoveTags(this.state.entries, range, tagsInput)
          : null;
        if (precomputed && precomputed.error !== undefined) {
          const nextState: SpreadsheetState = {
            ...this.state,
            loading: false,
            error: precomputed.error,
            warning: precomputed.warning,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return {
            result: {
              ok: false,
              matchedCount: 0,
              removedTagCount: 0,
              blockedProtectedTags: precomputed.blockedProtectedTags,
              ...(precomputed.warning !== undefined ? { warning: precomputed.warning } : {}),
              error: precomputed.error,
              state: nextState,
            },
            error: precomputed.error,
          };
        }

        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        const { accessToken, connections } = await this.resolveValidAccessToken();
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? this.state.entries
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);
        const removeResult = precomputed ?? bulkRemoveTags(baseEntries, range, tagsInput);

        if (removeResult.error !== undefined) {
          const nextState: SpreadsheetState = {
            ...this.buildCourseStateFields(courseInfo, settings),
            entries: baseEntries,
            spreadsheetUrl: meta.spreadsheetUrl,
            loading: false,
            hasLoaded: true,
            warning: removeResult.warning,
            error: removeResult.error,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return {
            result: {
              ok: false,
              matchedCount: 0,
              removedTagCount: 0,
              blockedProtectedTags: removeResult.blockedProtectedTags,
              ...(removeResult.warning !== undefined ? { warning: removeResult.warning } : {}),
              error: removeResult.error,
              state: nextState,
            },
            error: removeResult.error,
          };
        }

        if (removeResult.removedTagCount > 0) {
          const includeRomanizationColumn = shouldIncludeRomanizationColumn(
            courseInfo.learningLanguage,
            settings.disableRomanization,
          );
          await this.ctx.sheetsRepo.writeSanitizedSheet(
            accessToken,
            meta,
            toSheetRows(removeResult.entries),
            { includeRomanizationColumn },
          );
        }

        const statusMessage =
          removeResult.removedTagCount > 0
            ? `Removed ${removeResult.removedTagCount} tag(s) across ${removeResult.matchedCount} row(s).`
            : removeResult.blockedProtectedTags.length > 0
              ? 'No removable tags were changed.'
              : `No matching tags found across ${removeResult.matchedCount} row(s).`;

        const nextState: SpreadsheetState = {
          ...this.buildCourseStateFields(courseInfo, settings),
          entries: removeResult.entries,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          ...(removeResult.warning !== undefined ? { warning: removeResult.warning } : {}),
          statusMessage,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            matchedCount: removeResult.matchedCount,
            removedTagCount: removeResult.removedTagCount,
            blockedProtectedTags: removeResult.blockedProtectedTags,
            ...(removeResult.warning !== undefined ? { warning: removeResult.warning } : {}),
            state: nextState,
          },
        };
      } catch (err) {
        const error = await this.handleActionError(err, 'Failed to remove bulk tags.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return {
          result: {
            ok: false,
            matchedCount: 0,
            removedTagCount: 0,
            blockedProtectedTags: [],
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }

  async sanitize(): Promise<SanitizeActionResult> {
    return this.runWithLoading<SanitizeActionResult>('Sanitizing spreadsheet...', async () => {
      try {
        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);

        if (this.ctx.runBackgroundJobs) {
          const jobRes = await this.ctx.sendBackgroundMessage<BackgroundJobResponse>({
            type: 'DUOVOCAB_RUN_SANITIZE',
            courseKey: courseInfo.courseKey,
            ...(courseInfo.fromLanguage !== undefined
              ? { fromLanguage: courseInfo.fromLanguage }
              : {}),
            ...(courseInfo.learningLanguage !== undefined
              ? { learningLanguage: courseInfo.learningLanguage }
              : {}),
          });
          if (!jobRes.ok) {
            const error = toFriendlyGoogleAuthError(jobRes.error, 'Failed to sanitize spreadsheet.');
            const latestConn = await this.ctx.storageRepo.getConnectionState();
            await this.ctx.onConnectionsChanged(latestConn);
            const nextState: SpreadsheetState = {
              ...this.state,
              loading: false,
              error,
            };
            this.setState(nextState);
            return { result: { ok: false, error, state: nextState }, error };
          }
          const { accessToken, connections } = await this.resolveValidAccessToken();
          const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);
          const reloadedEntries = await this.readEntriesFromSheet(accessToken, meta, courseInfo);
          const nextState: SpreadsheetState = {
            ...this.buildCourseStateFields(courseInfo, settings),
            entries: reloadedEntries,
            spreadsheetUrl: meta.spreadsheetUrl,
            loading: false,
            hasLoaded: true,
            ...(jobRes.job.warning !== undefined ? { warning: jobRes.job.warning } : {}),
            ...(jobRes.job.message !== undefined ? { statusMessage: jobRes.job.message } : {}),
          };
          this.setState(nextState);
          return { result: { ok: true, state: nextState } };
        }

        const { accessToken, connections } = await this.resolveValidAccessToken();
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? this.state.entries
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);

        const duolingoLexemes = await this.fetchDuolingoLexemesForSanitize(courseInfo);
        const sanitizeResult = sanitizeEntries(
          baseEntries,
          duolingoLexemes,
          settings,
          courseInfo.learningLanguage,
        );

        const includeRomanizationColumn = shouldIncludeRomanizationColumn(
          courseInfo.learningLanguage,
          settings.disableRomanization,
        );

        await this.ctx.sheetsRepo.writeSanitizedSheet(
          accessToken,
          meta,
          toSheetRows(sanitizeResult.entries),
          { includeRomanizationColumn },
        );

        let removedSheetTitles: readonly string[] = [];
        const warnings: string[] = [];
        if (sanitizeResult.warning !== undefined) {
          warnings.push(sanitizeResult.warning);
        }
        if (typeof this.ctx.sheetsRepo.cleanupDuovocabSheets === 'function') {
          try {
            const keepSet = new Set<string>([meta.sheetTitle, courseInfo.courseLabel]);
            for (const trackedKey of Object.keys(connections.googleSheetTabs ?? {})) {
              const trimmedKey = trackedKey.trim();
              if (!trimmedKey) {
                continue;
              }
              keepSet.add(trimmedKey);
              const pairMatch = /^([a-z]{2,3})\s*(?:->|→)\s*([a-z]{2,3})$/i.exec(trimmedKey);
              if (pairMatch && pairMatch[1] && pairMatch[2]) {
                keepSet.add(formatCoursePairLabel(pairMatch[1], pairMatch[2]));
              }
            }
            removedSheetTitles = await this.ctx.sheetsRepo.cleanupDuovocabSheets(
              accessToken,
              meta.spreadsheetId,
              { keepSheetTitles: Array.from(keepSet) },
            );
          } catch (cleanupErr) {
            warnings.push(
              `Could not remove unused sheets: ${extractErrorMessage(cleanupErr, 'cleanup failed')}.`,
            );
          }
        }

        const cache = await this.ctx.storageRepo.getCourseSyncCache(courseInfo.courseKey);
        const nextKnownDuolingoKeys = sanitizeResult.duolingoCheckSkipped
          ? [...cache.knownDuolingoKeys]
          : sanitizeResult.entries.filter((e) => e.source === 'duolingo').map((e) => e.id);

        const nextCustomRomanizedKeys = !includeRomanizationColumn
          ? [...(cache.customRomanizedKeys ?? [])]
          : sanitizeResult.entries.filter((e) => e.romanizationCustomized).map((e) => e.id);

        await this.ctx.storageRepo.saveCourseSyncCache({
          ...cache,
          knownDuolingoKeys: nextKnownDuolingoKeys,
          customRomanizedKeys: nextCustomRomanizedKeys,
        });

        const baseStatus = sanitizeResult.duolingoCheckSkipped
          ? `Sanitized ${sanitizeResult.entries.length} row(s) (removed ${sanitizeResult.removedIncompleteCount} incomplete).`
          : `Sanitized ${sanitizeResult.entries.length} row(s): removed ${sanitizeResult.removedIncompleteCount} incomplete, ${sanitizeResult.removedStaleDuoCount} stale, re-inserted ${sanitizeResult.reinsertedDuoCount} Duolingo row(s).`;
        const statusMessage =
          removedSheetTitles.length > 0
            ? `${baseStatus} Removed unused sheet(s): ${removedSheetTitles.join(', ')}.`
            : baseStatus;
        const warning = warnings.length > 0 ? warnings.join(' ') : undefined;

        const nextState: SpreadsheetState = {
          ...this.buildCourseStateFields(courseInfo, settings),
          entries: sanitizeResult.entries,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          ...(warning !== undefined ? { warning } : {}),
          statusMessage,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            result: sanitizeResult,
            removedSheetTitles,
            state: nextState,
          },
        };
      } catch (err) {
        const error = await this.handleActionError(err, 'Failed to sanitize spreadsheet.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return {
          result: {
            ok: false,
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }

  async fillRomanization(): Promise<FillRomanizationActionResult> {
    return this.runWithLoading<FillRomanizationActionResult>('Filling missing romanization...', async () => {
      try {
        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        const { accessToken, connections } = await this.resolveValidAccessToken();
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? this.state.entries
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);

        const filled = fillMissingRomanization(
          baseEntries,
          settings,
          courseInfo.learningLanguage,
        );

        const includeRomanizationColumn = shouldIncludeRomanizationColumn(
          courseInfo.learningLanguage,
          settings.disableRomanization,
        );

        if (filled.updatedCount > 0) {
          await this.ctx.sheetsRepo.writeSanitizedSheet(
            accessToken,
            meta,
            toSheetRows(filled.entries),
            { includeRomanizationColumn },
          );
        }

        const statusMessage = settings.disableRomanization
          ? 'Romanization is disabled in Settings.'
          : filled.updatedCount > 0
            ? `Filled romanization for ${filled.updatedCount} row(s).`
            : 'All non-Roman manual words already have romanization.';

        const nextState: SpreadsheetState = {
          ...this.buildCourseStateFields(courseInfo, settings),
          entries: filled.entries,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          statusMessage,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            updatedCount: filled.updatedCount,
            state: nextState,
          },
        };
      } catch (err) {
        const error = await this.handleActionError(err, 'Failed to fill romanization.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return {
          result: {
            ok: false,
            updatedCount: 0,
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }

  async importFile(
    file: ImportableFile,
    options?: ImportFileOptions,
  ): Promise<ImportFileActionResult> {
    return this.runWithLoading<ImportFileActionResult>(`Importing ${file.name}...`, async () => {
      try {
        if (!hasSupportedImportExtension(file.name)) {
          const error = `Unsupported spreadsheet file "${file.name}". Expected .csv, .tsv, .xlsx, or .xls.`;
          const nextState: SpreadsheetState = {
            ...this.state,
            loading: false,
            error,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return {
            result: {
              ok: false,
              importedCount: 0,
              importedSheets: [],
              skippedSheets: [],
              skippedCount: 0,
              ignoredLanguageSelection: false,
              error,
              state: nextState,
            },
            error,
          };
        }

        const settings = await this.ctx.storageRepo.getSettings();
        const activeCourseInfo = this.resolveCourseInfo(settings);
        const selectedFromLanguage = options?.fromLanguage?.trim() || activeCourseInfo.fromLanguage;
        const selectedLearningLanguage =
          options?.learningLanguage?.trim() || activeCourseInfo.learningLanguage;

        const buffer = await file.arrayBuffer();
        const parsed = parseAndValidateImportFile({
          fileName: file.name,
          data: buffer,
          ...(selectedFromLanguage !== undefined ? { selectedFromLanguage } : {}),
          ...(selectedLearningLanguage !== undefined ? { selectedLearningLanguage } : {}),
          settings,
        });

        if (!parsed.ok) {
          const error = parsed.error ?? parsed.warning ?? 'Import validation failed.';
          const nextState: SpreadsheetState = {
            ...this.buildCourseStateFields(activeCourseInfo, settings),
            entries: this.state.entries,
            spreadsheetUrl: this.state.spreadsheetUrl,
            hasLoaded: this.state.hasLoaded,
            loading: false,
            warning: parsed.warning ?? error,
            error,
            statusMessage: undefined,
          };
          this.setState(nextState);
          return {
            result: {
              ok: false,
              importedCount: 0,
              importedSheets: [],
              skippedSheets: parsed.skippedSheets,
              skippedCount: 0,
              ignoredLanguageSelection: parsed.ignoredLanguageSelection,
              ...(parsed.warning !== undefined ? { warning: parsed.warning } : {}),
              error,
              state: nextState,
            },
            error,
          };
        }

        const { accessToken, connections } = await this.resolveValidAccessToken();
        let totalImportedCount = 0;
        let totalSkippedCount = 0;
        const importedSheets: string[] = [];
        let latestSpreadsheetUrl = this.state.spreadsheetUrl;
        let nextActiveEntries = this.state.entries;
        let activeHasLoaded = this.state.hasLoaded;
        let currentConn = connections;

        for (const worksheet of parsed.worksheets) {
          const wsCourseKey = `${worksheet.fromLanguage}->${worksheet.learningLanguage}`;
          const wsCourseInfo: ResolvedCourseInfo = {
            courseKey: wsCourseKey,
            fromLanguage: worksheet.fromLanguage,
            learningLanguage: worksheet.learningLanguage,
            courseLabel: worksheet.sheetTitle,
          };
          const meta = await this.ensureCourseSheetMeta(accessToken, currentConn, wsCourseKey);
          currentConn = await this.ctx.storageRepo.getConnectionState();
          latestSpreadsheetUrl = meta.spreadsheetUrl;

          const baseEntries =
            wsCourseKey === activeCourseInfo.courseKey && activeHasLoaded
              ? [...nextActiveEntries]
              : await this.readEntriesFromSheet(accessToken, meta, wsCourseInfo);

          const existingByKey = new Set(baseEntries.map((entry) => normalizeWordKey(entry.word)));
          const addedEntries: VocabEntry[] = [];
          let sheetSkippedCount = worksheet.skippedCount;

          for (const candidate of worksheet.entries) {
            const key = normalizeWordKey(candidate.word);
            if (!key || existingByKey.has(key)) {
              sheetSkippedCount += 1;
              continue;
            }
            existingByKey.add(key);
            addedEntries.push(candidate);
          }

          const mergedEntries = [...baseEntries, ...addedEntries];
          if (addedEntries.length > 0) {
            await this.ctx.sheetsRepo.writeSanitizedSheet(
              accessToken,
              meta,
              toSheetRows(mergedEntries),
              { includeRomanizationColumn: worksheet.includeRomanizationColumn },
            );

            const customKeys = addedEntries
              .filter((entry) => entry.romanizationCustomized)
              .map((entry) => entry.id);
            if (customKeys.length > 0 && worksheet.includeRomanizationColumn) {
              const cache = await this.ctx.storageRepo.getCourseSyncCache(wsCourseKey);
              const mergedCustom = Array.from(
                new Set([...(cache.customRomanizedKeys ?? []), ...customKeys]),
              );
              await this.ctx.storageRepo.saveCourseSyncCache({
                ...cache,
                customRomanizedKeys: mergedCustom,
              });
            }
          }

          totalImportedCount += addedEntries.length;
          totalSkippedCount += sheetSkippedCount;
          importedSheets.push(worksheet.sheetTitle);

          if (wsCourseKey === activeCourseInfo.courseKey) {
            nextActiveEntries = mergedEntries;
            activeHasLoaded = true;
          }
        }

        const sheetSummary = importedSheets.length > 0 ? ` into ${importedSheets.join(', ')}` : '';
        const statusMessage = `Imported ${totalImportedCount} row(s)${sheetSummary} (${totalSkippedCount} skipped).`;

        const nextState: SpreadsheetState = {
          ...this.buildCourseStateFields(activeCourseInfo, settings),
          entries: nextActiveEntries,
          spreadsheetUrl: latestSpreadsheetUrl,
          loading: false,
          hasLoaded: activeHasLoaded,
          ...(parsed.warning !== undefined ? { warning: parsed.warning } : {}),
          statusMessage,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            importedCount: totalImportedCount,
            importedSheets,
            skippedSheets: parsed.skippedSheets,
            skippedCount: totalSkippedCount,
            ignoredLanguageSelection: parsed.ignoredLanguageSelection,
            ...(parsed.warning !== undefined ? { warning: parsed.warning } : {}),
            state: nextState,
          },
        };
      } catch (err) {
        const error = await this.handleActionError(err, 'Failed to import spreadsheet file.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return {
          result: {
            ok: false,
            importedCount: 0,
            importedSheets: [],
            skippedSheets: [],
            skippedCount: 0,
            ignoredLanguageSelection: false,
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }

  async downloadTemplate(format: 'csv' | 'xlsx' = 'csv'): Promise<DownloadTemplateActionResult> {
    const filename = format === 'xlsx' ? XLSX_TEMPLATE_FILENAME : CSV_TEMPLATE_FILENAME;
    const label = format === 'xlsx' ? 'Preparing XLSX template...' : 'Preparing CSV template...';
    return this.runWithLoading<DownloadTemplateActionResult>(label, async () => {
      try {
        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        const data =
          format === 'xlsx'
            ? generateBaseXlsxTemplate(
                courseInfo.fromLanguage ?? 'en',
                courseInfo.learningLanguage ?? 'ko',
                settings,
              )
            : generateBaseCsvTemplate(settings, courseInfo.learningLanguage);

        await this.downloadFile({
          filename,
          mimeType: format === 'xlsx' ? XLSX_MIME_TYPE : 'text/csv;charset=utf-8',
          data,
        });

        const nextState: SpreadsheetState = {
          ...this.state,
          ...this.buildCourseStateFields(courseInfo, settings),
          loading: false,
          statusMessage: `Downloaded ${filename}.`,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            filename,
            state: nextState,
          },
        };
      } catch (err) {
        const error = extractErrorMessage(err, `Failed to download ${format.toUpperCase()} template.`);
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return {
          result: {
            ok: false,
            filename,
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }

  async downloadBaseTemplate(): Promise<DownloadTemplateActionResult> {
    return this.downloadTemplate('csv');
  }
}

export { parseTagList };
