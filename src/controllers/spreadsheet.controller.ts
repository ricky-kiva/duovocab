import type { AppSettings, ConnectionState } from '../models/settings';
import type { BackgroundGoogleAuthResponse, CourseSyncCache } from '../models/sync';
import {
  computeEntryContentHash,
  normalizeWordKey,
  type DuolingoLexeme,
  type VocabEntry,
  type VocabSource,
} from '../models/vocab';
import type { DuolingoLexemesResponse } from '../repositories/duolingo.repo';
import { GoogleAuthError, type SheetMetadata } from '../repositories/sheets.repo';
import {
  bulkAssignTags,
  fillMissingRomanization,
  generateBaseCsvTemplate,
  parseImportedSpreadsheetFile,
  parseSpreadsheetRows,
  parseTagList,
  sanitizeEntries,
  toSheetRows,
  type BulkTagRange,
  type SanitizeResult,
} from '../services/spreadsheet.service';
import type { ControllerContext } from './types';

export interface SpreadsheetState {
  readonly courseKey: string;
  readonly learningLanguage?: string;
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

export interface SanitizeActionResult {
  readonly ok: boolean;
  readonly result?: SanitizeResult;
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface FillRomanizationActionResult {
  readonly ok: boolean;
  readonly updatedCount: number;
  readonly error?: string;
  readonly state: SpreadsheetState;
}

export interface ImportFileActionResult {
  readonly ok: boolean;
  readonly importedCount: number;
  readonly skippedCount: number;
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
  readonly googleClientIdFallback?: string;
}

interface ResolvedCourseInfo {
  readonly courseKey: string;
  readonly fromLanguage?: string;
  readonly learningLanguage?: string;
}

const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const SUPPORTED_IMPORT_EXTENSIONS = ['.csv', '.tsv', '.xlsx', '.xls'] as const;
const TEMPLATE_FILENAME = 'duovocab-template.csv';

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

function getBuildGoogleClientId(): string {
  try {
    const env = (
      import.meta as unknown as {
        readonly env?: { readonly VITE_GOOGLE_CLIENT_ID?: string };
      }
    ).env;
    return typeof env?.VITE_GOOGLE_CLIENT_ID === 'string'
      ? env.VITE_GOOGLE_CLIENT_ID.trim()
      : '';
  } catch {
    return '';
  }
}

function hasSupportedImportExtension(filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  return SUPPORTED_IMPORT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export class SpreadsheetController {
  private readonly ctx: ControllerContext;
  private readonly downloadFile: FileDownloader;
  private readonly now: () => number;
  private readonly googleClientIdFallback?: string;
  private readonly listeners = new Set<(state: SpreadsheetState) => void>();

  private state: SpreadsheetState = {
    courseKey: 'default',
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
    this.googleClientIdFallback = deps.googleClientIdFallback;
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

    return {
      courseKey,
      ...(fromLanguage !== undefined ? { fromLanguage } : {}),
      ...(learningLanguage !== undefined ? { learningLanguage } : {}),
    };
  }

  private async resolveValidAccessToken(
    settings: AppSettings,
  ): Promise<{ readonly accessToken: string; readonly connections: ConnectionState }> {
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

    const clientId = this.resolveGoogleClientId(settings);
    let authResponse: BackgroundGoogleAuthResponse | null = null;
    try {
      authResponse = await this.ctx.sendBackgroundMessage<BackgroundGoogleAuthResponse>({
        type: 'DUOVOCAB_GOOGLE_AUTH',
        interactive: false,
        clientId,
      });
    } catch (err) {
      const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
      await this.ctx.onConnectionsChanged(cleared);
      throw new GoogleAuthError(
        401,
        extractErrorMessage(
          err,
          'Google authentication expired. Please reconnect Google Sheets.',
        ),
      );
    }

    if (!authResponse || !authResponse.ok || !authResponse.accessToken.trim()) {
      const cleared = await this.ctx.storageRepo.clearGoogleTokenOnly();
      await this.ctx.onConnectionsChanged(cleared);
      const reason =
        authResponse && !authResponse.ok && authResponse.error.trim().length > 0
          ? authResponse.error
          : 'Google authentication expired. Please reconnect Google Sheets.';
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
            courseKey: courseInfo.courseKey,
            learningLanguage: courseInfo.learningLanguage,
            entries: [],
            hasLoaded: false,
            spreadsheetUrl: undefined,
            warning: undefined,
            statusMessage: undefined,
          });
        }

        const { accessToken, connections } = await this.resolveValidAccessToken(settings);
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);
        const entries = await this.readEntriesFromSheet(accessToken, meta, courseInfo);

        const nextState: SpreadsheetState = {
          courseKey: courseInfo.courseKey,
          ...(courseInfo.learningLanguage !== undefined
            ? { learningLanguage: courseInfo.learningLanguage }
            : {}),
          entries,
          disableRomanization: settings.disableRomanization,
          simplifyRomanization: settings.simplifyRomanization,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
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
        const { accessToken, connections } = await this.resolveValidAccessToken(settings);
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
        const hasDuo =
          rawTags.some((t) => t.trim().toLowerCase() === 'duo') ||
          (patch.tags === undefined && current.source === 'duolingo');
        const nextTags = normalizeTagArray(rawTags, hasDuo);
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

        await this.ctx.sheetsRepo.writeSanitizedSheet(
          accessToken,
          meta,
          toSheetRows(nextEntries),
          { includeRomanizationColumn: !settings.disableRomanization },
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
          courseKey: courseInfo.courseKey,
          ...(courseInfo.learningLanguage !== undefined
            ? { learningLanguage: courseInfo.learningLanguage }
            : {}),
          entries: nextEntries,
          disableRomanization: settings.disableRomanization,
          simplifyRomanization: settings.simplifyRomanization,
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
        const { accessToken, connections } = await this.resolveValidAccessToken(settings);
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? this.state.entries
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);
        const tagResult =
          precomputedTagResult ?? bulkAssignTags(baseEntries, range, tagsInput);
        if (tagResult.error !== undefined) {
          const nextState: SpreadsheetState = {
            ...this.state,
            courseKey: courseInfo.courseKey,
            ...(courseInfo.learningLanguage !== undefined
              ? { learningLanguage: courseInfo.learningLanguage }
              : {}),
            entries: baseEntries,
            disableRomanization: settings.disableRomanization,
            simplifyRomanization: settings.simplifyRomanization,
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

        await this.ctx.sheetsRepo.writeSanitizedSheet(
          accessToken,
          meta,
          toSheetRows(tagResult.entries),
          { includeRomanizationColumn: !settings.disableRomanization },
        );

        const nextState: SpreadsheetState = {
          courseKey: courseInfo.courseKey,
          ...(courseInfo.learningLanguage !== undefined
            ? { learningLanguage: courseInfo.learningLanguage }
            : {}),
          entries: tagResult.entries,
          disableRomanization: settings.disableRomanization,
          simplifyRomanization: settings.simplifyRomanization,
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

  async sanitize(): Promise<SanitizeActionResult> {
    return this.runWithLoading<SanitizeActionResult>('Sanitizing spreadsheet...', async () => {
      try {
        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        const { accessToken, connections } = await this.resolveValidAccessToken(settings);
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

        await this.ctx.sheetsRepo.writeSanitizedSheet(
          accessToken,
          meta,
          toSheetRows(sanitizeResult.entries),
          { includeRomanizationColumn: !settings.disableRomanization },
        );

        const cache = await this.ctx.storageRepo.getCourseSyncCache(courseInfo.courseKey);
        const nextKnownDuolingoKeys = sanitizeResult.duolingoCheckSkipped
          ? [...cache.knownDuolingoKeys]
          : sanitizeResult.entries.filter((e) => e.source === 'duolingo').map((e) => e.id);

        const nextCustomRomanizedKeys = settings.disableRomanization
          ? [...(cache.customRomanizedKeys ?? [])]
          : sanitizeResult.entries.filter((e) => e.romanizationCustomized).map((e) => e.id);

        await this.ctx.storageRepo.saveCourseSyncCache({
          ...cache,
          knownDuolingoKeys: nextKnownDuolingoKeys,
          customRomanizedKeys: nextCustomRomanizedKeys,
        });

        const statusMessage = sanitizeResult.duolingoCheckSkipped
          ? `Sanitized ${sanitizeResult.entries.length} row(s) (removed ${sanitizeResult.removedIncompleteCount} incomplete).`
          : `Sanitized ${sanitizeResult.entries.length} row(s): removed ${sanitizeResult.removedIncompleteCount} incomplete, ${sanitizeResult.removedStaleDuoCount} stale, re-inserted ${sanitizeResult.reinsertedDuoCount} Duolingo row(s).`;

        const nextState: SpreadsheetState = {
          courseKey: courseInfo.courseKey,
          ...(courseInfo.learningLanguage !== undefined
            ? { learningLanguage: courseInfo.learningLanguage }
            : {}),
          entries: sanitizeResult.entries,
          disableRomanization: settings.disableRomanization,
          simplifyRomanization: settings.simplifyRomanization,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          ...(sanitizeResult.warning !== undefined ? { warning: sanitizeResult.warning } : {}),
          statusMessage,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            result: sanitizeResult,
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
        const { accessToken, connections } = await this.resolveValidAccessToken(settings);
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? this.state.entries
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);

        const filled = fillMissingRomanization(
          baseEntries,
          settings,
          courseInfo.learningLanguage,
        );

        if (filled.updatedCount > 0) {
          await this.ctx.sheetsRepo.writeSanitizedSheet(
            accessToken,
            meta,
            toSheetRows(filled.entries),
            { includeRomanizationColumn: !settings.disableRomanization },
          );
        }

        const statusMessage = settings.disableRomanization
          ? 'Romanization is disabled in Settings.'
          : filled.updatedCount > 0
            ? `Filled romanization for ${filled.updatedCount} row(s).`
            : 'All non-Roman manual words already have romanization.';

        const nextState: SpreadsheetState = {
          courseKey: courseInfo.courseKey,
          ...(courseInfo.learningLanguage !== undefined
            ? { learningLanguage: courseInfo.learningLanguage }
            : {}),
          entries: filled.entries,
          disableRomanization: settings.disableRomanization,
          simplifyRomanization: settings.simplifyRomanization,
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

  async importFile(file: ImportableFile): Promise<ImportFileActionResult> {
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
              skippedCount: 0,
              error,
              state: nextState,
            },
            error,
          };
        }

        const settings = await this.ctx.storageRepo.getSettings();
        const courseInfo = this.resolveCourseInfo(settings);
        const { accessToken, connections } = await this.resolveValidAccessToken(settings);
        const meta = await this.ensureCourseSheetMeta(accessToken, connections, courseInfo.courseKey);

        const baseEntries = this.state.hasLoaded
          ? this.state.entries
          : await this.readEntriesFromSheet(accessToken, meta, courseInfo);

        const buffer = await file.arrayBuffer();
        const parsed = parseImportedSpreadsheetFile(
          file.name,
          buffer,
          baseEntries,
          settings,
          courseInfo.learningLanguage,
        );

        if (parsed.importedCount > 0) {
          await this.ctx.sheetsRepo.writeSanitizedSheet(
            accessToken,
            meta,
            toSheetRows(parsed.entries),
            { includeRomanizationColumn: !settings.disableRomanization },
          );

          const customKeys = parsed.entries
            .filter((entry) => entry.romanizationCustomized)
            .map((entry) => entry.id);
          if (customKeys.length > 0 && !settings.disableRomanization) {
            const cache = await this.ctx.storageRepo.getCourseSyncCache(courseInfo.courseKey);
            const mergedCustom = Array.from(
              new Set([...(cache.customRomanizedKeys ?? []), ...customKeys]),
            );
            await this.ctx.storageRepo.saveCourseSyncCache({
              ...cache,
              customRomanizedKeys: mergedCustom,
            });
          }
        }

        const nextState: SpreadsheetState = {
          courseKey: courseInfo.courseKey,
          ...(courseInfo.learningLanguage !== undefined
            ? { learningLanguage: courseInfo.learningLanguage }
            : {}),
          entries: parsed.entries,
          disableRomanization: settings.disableRomanization,
          simplifyRomanization: settings.simplifyRomanization,
          spreadsheetUrl: meta.spreadsheetUrl,
          loading: false,
          hasLoaded: true,
          statusMessage: `Imported ${parsed.importedCount} row(s) (${parsed.skippedCount} skipped).`,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            importedCount: parsed.importedCount,
            skippedCount: parsed.skippedCount,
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
            skippedCount: 0,
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }

  async downloadBaseTemplate(): Promise<DownloadTemplateActionResult> {
    return this.runWithLoading<DownloadTemplateActionResult>('Preparing CSV template...', async () => {
      try {
        const settings = await this.ctx.storageRepo.getSettings();
        const data = generateBaseCsvTemplate({
          disableRomanization: settings.disableRomanization,
        });

        await this.downloadFile({
          filename: TEMPLATE_FILENAME,
          mimeType: 'text/csv;charset=utf-8',
          data,
        });

        const nextState: SpreadsheetState = {
          ...this.state,
          disableRomanization: settings.disableRomanization,
          simplifyRomanization: settings.simplifyRomanization,
          loading: false,
          statusMessage: `Downloaded ${TEMPLATE_FILENAME}.`,
        };
        this.setState(nextState);
        return {
          result: {
            ok: true,
            filename: TEMPLATE_FILENAME,
            state: nextState,
          },
        };
      } catch (err) {
        const error = extractErrorMessage(err, 'Failed to download CSV template.');
        const nextState: SpreadsheetState = {
          ...this.state,
          loading: false,
          error,
        };
        this.setState(nextState);
        return {
          result: {
            ok: false,
            filename: TEMPLATE_FILENAME,
            error,
            state: nextState,
          },
          error,
        };
      }
    });
  }
}

export { parseTagList };
