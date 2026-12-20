import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  DEFAULT_EXPORT_OPTIONS,
  type AppSettings,
  type ConnectionState,
  type ExportOptionConfig,
} from '../models/settings';
import type {
  BackgroundJobKind,
  BackgroundJobState,
  BackgroundJobStateMap,
  CourseSyncCache,
} from '../models/sync';
import type { ExportFormat } from '../models/vocab';

export interface StorageBackend {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const SETTINGS_STORAGE_KEY = 'duovocab_settings';
const ACCORDION_STATES_STORAGE_KEY = 'duovocab:accordionStates';
const CONNECTIONS_STORAGE_KEY = 'duovocab_connections';
const BACKGROUND_JOBS_STORAGE_KEY = 'duovocab_background_jobs';
const COURSE_CACHE_KEY_PREFIX = 'duovocab_course_cache:';

const VALID_BACKGROUND_JOB_KINDS: readonly BackgroundJobKind[] = [
  'sync',
  'sanitize',
  'connect_google',
  'connect_anki',
];

const VALID_EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'xlsx', 'apkg', 'tsv'];

interface BrowserPromiseStorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface ChromeCallbackStorageArea {
  get(
    keys?: string | string[] | null,
    callback?: (items: Record<string, unknown>) => void,
  ): Promise<Record<string, unknown>> | void;
  set(items: Record<string, unknown>, callback?: () => void): Promise<void> | void;
  remove(keys: string | string[], callback?: () => void): Promise<void> | void;
}

interface ExtensionGlobalShape {
  readonly browser?: { readonly storage?: { readonly local?: BrowserPromiseStorageArea } };
  readonly chrome?: {
    readonly storage?: { readonly local?: ChromeCallbackStorageArea };
    readonly runtime?: { readonly lastError?: { readonly message?: string } };
  };
}

function createDefaultStorageBackend(): StorageBackend {
  const getGlobal = (): ExtensionGlobalShape => globalThis as unknown as ExtensionGlobalShape;

  const invokeChromeCallback = <T>(
    area: ChromeCallbackStorageArea,
    invoke: (cb: (res: T) => void) => Promise<T> | void,
  ): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      try {
        const maybePromise = invoke((res: T) => {
          const err = getGlobal().chrome?.runtime?.lastError;
          if (err) {
            reject(new Error(err.message ?? 'Chrome storage error'));
          } else {
            resolve(res);
          }
        });
        if (maybePromise && typeof (maybePromise as Promise<T>).then === 'function') {
          (maybePromise as Promise<T>).then(resolve, reject);
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const missingStorageError = (): Error =>
    new Error('Browser extension storage.local API is unavailable in this environment.');

  return {
    get: async (keys) => {
      const g = getGlobal();
      const browserArea = g.browser?.storage?.local;
      if (browserArea) {
        return await browserArea.get(keys);
      }
      const chromeArea = g.chrome?.storage?.local;
      if (chromeArea) {
        return invokeChromeCallback<Record<string, unknown>>(chromeArea, (cb) =>
          chromeArea.get(keys, cb),
        );
      }
      throw missingStorageError();
    },
    set: async (items) => {
      const g = getGlobal();
      const browserArea = g.browser?.storage?.local;
      if (browserArea) {
        await browserArea.set(items);
        return;
      }
      const chromeArea = g.chrome?.storage?.local;
      if (chromeArea) {
        return invokeChromeCallback<void>(chromeArea, (cb) => chromeArea.set(items, () => cb(undefined)));
      }
      throw missingStorageError();
    },
    remove: async (keys) => {
      const g = getGlobal();
      const browserArea = g.browser?.storage?.local;
      if (browserArea) {
        await browserArea.remove(keys);
        return;
      }
      const chromeArea = g.chrome?.storage?.local;
      if (chromeArea) {
        return invokeChromeCallback<void>(chromeArea, (cb) =>
          chromeArea.remove(keys, () => cb(undefined)),
        );
      }
      throw missingStorageError();
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === 'string' && (VALID_EXPORT_FORMATS as readonly string[]).includes(value);
}

function normalizeExportOptions(raw: unknown): readonly ExportOptionConfig[] {
  const defaultByFormat = new Map<ExportFormat, boolean>(
    DEFAULT_EXPORT_OPTIONS.map((opt) => [opt.format, opt.visible]),
  );

  if (!Array.isArray(raw)) {
    return DEFAULT_EXPORT_OPTIONS.map((opt) => ({ ...opt }));
  }

  const seen = new Set<ExportFormat>();
  const normalized: ExportOptionConfig[] = [];

  for (const item of raw) {
    if (!isRecord(item) || !isExportFormat(item.format) || seen.has(item.format)) {
      continue;
    }
    seen.add(item.format);
    const defaultVisible = defaultByFormat.get(item.format) ?? true;
    normalized.push({
      format: item.format,
      visible: typeof item.visible === 'boolean' ? item.visible : defaultVisible,
    });
  }

  for (const fallback of DEFAULT_EXPORT_OPTIONS) {
    if (!seen.has(fallback.format)) {
      normalized.push({ ...fallback });
    }
  }

  return normalized;
}

function sanitizeOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function sanitizeSettings(raw: unknown): AppSettings {
  if (!isRecord(raw)) {
    return {
      ...DEFAULT_APP_SETTINGS,
      exportOptions: DEFAULT_EXPORT_OPTIONS.map((opt) => ({ ...opt })),
    };
  }

  const ankiDeckTitle =
    typeof raw.ankiDeckTitle === 'string' && raw.ankiDeckTitle.trim().length > 0
      ? raw.ankiDeckTitle
      : DEFAULT_APP_SETTINGS.ankiDeckTitle;

  const selectedCourseId = sanitizeOptionalString(raw.selectedCourseId);
  const selectedFromLanguage = sanitizeOptionalString(raw.selectedFromLanguage);
  const selectedLearningLanguage = sanitizeOptionalString(raw.selectedLearningLanguage);

  return {
    simplifyRomanization:
      typeof raw.simplifyRomanization === 'boolean'
        ? raw.simplifyRomanization
        : DEFAULT_APP_SETTINGS.simplifyRomanization,
    disableRomanization:
      typeof raw.disableRomanization === 'boolean'
        ? raw.disableRomanization
        : DEFAULT_APP_SETTINGS.disableRomanization,
    ankiDeckTitle,
    exportOptions: normalizeExportOptions(raw.exportOptions),
    includeNonDuolingoWords:
      typeof raw.includeNonDuolingoWords === 'boolean'
        ? raw.includeNonDuolingoWords
        : DEFAULT_APP_SETTINGS.includeNonDuolingoWords,
    ...(selectedCourseId !== undefined ? { selectedCourseId } : {}),
    ...(selectedFromLanguage !== undefined ? { selectedFromLanguage } : {}),
    ...(selectedLearningLanguage !== undefined ? { selectedLearningLanguage } : {}),
  };
}

function sanitizeAccordionStates(raw: unknown): Record<string, boolean> {
  if (!isRecord(raw)) {
    return {};
  }
  const sanitized: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'boolean') {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function sanitizeGoogleSheetTabs(raw: unknown): Readonly<Record<string, number>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const tabs: Record<string, number> = {};
  let hasAny = false;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      tabs[key] = value;
      hasAny = true;
    }
  }
  return hasAny ? tabs : undefined;
}

function sanitizeConnectionState(raw: unknown): ConnectionState {
  if (!isRecord(raw)) {
    return { ...DEFAULT_CONNECTION_STATE };
  }

  const googleAccessToken = sanitizeOptionalString(raw.googleAccessToken);
  const googleTokenExpiresAt =
    typeof raw.googleTokenExpiresAt === 'number' && Number.isFinite(raw.googleTokenExpiresAt)
      ? raw.googleTokenExpiresAt
      : undefined;
  const googleSpreadsheetId = sanitizeOptionalString(raw.googleSpreadsheetId);
  const googleSpreadsheetUrl = sanitizeOptionalString(raw.googleSpreadsheetUrl);
  const googleSheetTabs = sanitizeGoogleSheetTabs(raw.googleSheetTabs);
  const ankiConnectUrl =
    typeof raw.ankiConnectUrl === 'string' && raw.ankiConnectUrl.trim().length > 0
      ? raw.ankiConnectUrl
      : DEFAULT_CONNECTION_STATE.ankiConnectUrl;

  return {
    googleSheetsConnected:
      typeof raw.googleSheetsConnected === 'boolean'
        ? raw.googleSheetsConnected
        : DEFAULT_CONNECTION_STATE.googleSheetsConnected,
    ...(googleAccessToken !== undefined ? { googleAccessToken } : {}),
    ...(googleTokenExpiresAt !== undefined ? { googleTokenExpiresAt } : {}),
    ...(googleSpreadsheetId !== undefined ? { googleSpreadsheetId } : {}),
    ...(googleSpreadsheetUrl !== undefined ? { googleSpreadsheetUrl } : {}),
    ...(googleSheetTabs !== undefined ? { googleSheetTabs } : {}),
    ankiConnectConnected:
      typeof raw.ankiConnectConnected === 'boolean'
        ? raw.ankiConnectConnected
        : DEFAULT_CONNECTION_STATE.ankiConnectConnected,
    ankiConnectUrl,
  };
}

function sanitizeStringArray(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
}

function sanitizeCourseSyncCache(courseKey: string, raw: unknown): CourseSyncCache {
  if (!isRecord(raw)) {
    return {
      courseKey,
      knownDuolingoKeys: [],
      customRomanizedKeys: [],
      syncedNoteHashes: {},
      syncedNoteIds: {},
    };
  }

  const syncedNoteHashes: Record<string, string> = {};
  if (isRecord(raw.syncedNoteHashes)) {
    for (const [key, value] of Object.entries(raw.syncedNoteHashes)) {
      if (typeof value === 'string') {
        syncedNoteHashes[key] = value;
      }
    }
  }

  const syncedNoteIds: Record<string, number> = {};
  if (isRecord(raw.syncedNoteIds)) {
    for (const [key, value] of Object.entries(raw.syncedNoteIds)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        syncedNoteIds[key] = value;
      }
    }
  }

  const lastSyncedAt =
    typeof raw.lastSyncedAt === 'number' && Number.isFinite(raw.lastSyncedAt)
      ? raw.lastSyncedAt
      : undefined;

  return {
    courseKey: typeof raw.courseKey === 'string' && raw.courseKey.length > 0 ? raw.courseKey : courseKey,
    knownDuolingoKeys: sanitizeStringArray(raw.knownDuolingoKeys),
    customRomanizedKeys: sanitizeStringArray(raw.customRomanizedKeys),
    syncedNoteHashes,
    syncedNoteIds,
    ...(lastSyncedAt !== undefined ? { lastSyncedAt } : {}),
  };
}

function sanitizeBackgroundJobs(raw: unknown): BackgroundJobStateMap {
  if (!isRecord(raw)) {
    return {};
  }
  const out: Partial<Record<BackgroundJobKind, BackgroundJobState>> = {};
  for (const kind of VALID_BACKGROUND_JOB_KINDS) {
    const item = raw[kind];
    if (!isRecord(item)) {
      continue;
    }
    const status = item.status;
    if (status !== 'running' && status !== 'succeeded' && status !== 'failed') {
      continue;
    }
    const startedAt =
      typeof item.startedAt === 'number' && Number.isFinite(item.startedAt)
        ? item.startedAt
        : 0;
    const finishedAt =
      typeof item.finishedAt === 'number' && Number.isFinite(item.finishedAt)
        ? item.finishedAt
        : undefined;
    const courseKey = sanitizeOptionalString(item.courseKey);
    const message = sanitizeOptionalString(item.message);
    const warning = sanitizeOptionalString(item.warning);
    const warnings = Array.isArray(item.warnings)
      ? item.warnings.filter((w): w is string => typeof w === 'string')
      : undefined;
    const error = sanitizeOptionalString(item.error);
    const ankiVersion =
      typeof item.ankiVersion === 'number' && Number.isFinite(item.ankiVersion)
        ? item.ankiVersion
        : undefined;
    const syncResult =
      isRecord(item.syncResult) &&
      typeof item.syncResult.addedCount === 'number' &&
      typeof item.syncResult.updatedCount === 'number' &&
      typeof item.syncResult.unchangedCount === 'number' &&
      typeof item.syncResult.duolingoNewWordsCount === 'number' &&
      typeof item.syncResult.sheetSynced === 'boolean' &&
      typeof item.syncResult.ankiSynced === 'boolean' &&
      Array.isArray(item.syncResult.warnings)
        ? {
            addedCount: item.syncResult.addedCount,
            updatedCount: item.syncResult.updatedCount,
            unchangedCount: item.syncResult.unchangedCount,
            duolingoNewWordsCount: item.syncResult.duolingoNewWordsCount,
            sheetSynced: item.syncResult.sheetSynced,
            ankiSynced: item.syncResult.ankiSynced,
            warnings: item.syncResult.warnings.filter((w): w is string => typeof w === 'string'),
          }
        : undefined;

    out[kind] = {
      kind,
      status,
      startedAt,
      ...(finishedAt !== undefined ? { finishedAt } : {}),
      ...(courseKey !== undefined ? { courseKey } : {}),
      ...(message !== undefined ? { message } : {}),
      ...(warning !== undefined ? { warning } : {}),
      ...(warnings !== undefined ? { warnings } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(syncResult !== undefined ? { syncResult } : {}),
      ...(ankiVersion !== undefined ? { ankiVersion } : {}),
    };
  }
  return out;
}

export class StorageRepository {
  private readonly backend: StorageBackend;
  private accordionWriteQueue: Promise<void> = Promise.resolve();
  private backgroundJobWriteQueue: Promise<void> = Promise.resolve();

  constructor(backend?: StorageBackend) {
    this.backend = backend ?? createDefaultStorageBackend();
  }

  async getSettings(): Promise<AppSettings> {
    const result = await this.backend.get(SETTINGS_STORAGE_KEY);
    return sanitizeSettings(result[SETTINGS_STORAGE_KEY]);
  }

  async saveSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
    const current = await this.getSettings();
    const merged = sanitizeSettings({
      ...current,
      ...partial,
    });
    await this.backend.set({ [SETTINGS_STORAGE_KEY]: merged });
    return merged;
  }

  async getAccordionStates(): Promise<Record<string, boolean>> {
    const result = await this.backend.get(ACCORDION_STATES_STORAGE_KEY);
    return sanitizeAccordionStates(result[ACCORDION_STATES_STORAGE_KEY]);
  }

  async setAccordionState(sectionId: string, expanded: boolean): Promise<Record<string, boolean>> {
    let nextResult: Record<string, boolean> = {};
    const operation = this.accordionWriteQueue.then(async () => {
      const current = await this.getAccordionStates();
      const updated: Record<string, boolean> = {
        ...current,
        [sectionId]: expanded,
      };
      await this.backend.set({ [ACCORDION_STATES_STORAGE_KEY]: updated });
      nextResult = { ...updated };
    });
    this.accordionWriteQueue = operation.catch(() => undefined);
    await operation;
    return nextResult;
  }

  async getConnectionState(): Promise<ConnectionState> {
    const result = await this.backend.get(CONNECTIONS_STORAGE_KEY);
    return sanitizeConnectionState(result[CONNECTIONS_STORAGE_KEY]);
  }

  async saveConnectionState(partial: Partial<ConnectionState>): Promise<ConnectionState> {
    const current = await this.getConnectionState();
    const merged = sanitizeConnectionState({
      ...current,
      ...partial,
    });
    await this.backend.set({ [CONNECTIONS_STORAGE_KEY]: merged });
    return merged;
  }

  async clearGoogleConnection(): Promise<ConnectionState> {
    return this.saveConnectionState({
      googleSheetsConnected: false,
      googleAccessToken: undefined,
      googleTokenExpiresAt: undefined,
      googleSpreadsheetId: undefined,
      googleSpreadsheetUrl: undefined,
      googleSheetTabs: undefined,
    });
  }

  async clearGoogleTokenOnly(): Promise<ConnectionState> {
    return this.saveConnectionState({
      googleSheetsConnected: false,
      googleAccessToken: undefined,
      googleTokenExpiresAt: undefined,
    });
  }

  async clearAnkiConnection(): Promise<ConnectionState> {
    return this.saveConnectionState({
      ankiConnectConnected: false,
    });
  }

  async getCourseSyncCache(courseKey: string): Promise<CourseSyncCache> {
    const storageKey = `${COURSE_CACHE_KEY_PREFIX}${courseKey}`;
    const result = await this.backend.get(storageKey);
    return sanitizeCourseSyncCache(courseKey, result[storageKey]);
  }

  async saveCourseSyncCache(cache: CourseSyncCache): Promise<void> {
    const storageKey = `${COURSE_CACHE_KEY_PREFIX}${cache.courseKey}`;
    const sanitized = sanitizeCourseSyncCache(cache.courseKey, cache);
    await this.backend.set({ [storageKey]: sanitized });
  }

  async clearCourseSyncCache(courseKey: string): Promise<void> {
    const storageKey = `${COURSE_CACHE_KEY_PREFIX}${courseKey}`;
    await this.backend.remove(storageKey);
  }

  async getBackgroundJobs(): Promise<BackgroundJobStateMap> {
    const result = await this.backend.get(BACKGROUND_JOBS_STORAGE_KEY);
    return sanitizeBackgroundJobs(result[BACKGROUND_JOBS_STORAGE_KEY]);
  }

  async saveBackgroundJob(job: BackgroundJobState): Promise<BackgroundJobStateMap> {
    let nextJobs: BackgroundJobStateMap = {};
    const operation = this.backgroundJobWriteQueue.then(async () => {
      const current = await this.getBackgroundJobs();
      const updated = sanitizeBackgroundJobs({
        ...current,
        [job.kind]: job,
      });
      await this.backend.set({ [BACKGROUND_JOBS_STORAGE_KEY]: updated });
      nextJobs = updated;
    });
    this.backgroundJobWriteQueue = operation.catch(() => undefined);
    await operation;
    return nextJobs;
  }
}
