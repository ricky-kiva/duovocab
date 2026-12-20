// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi, type Mock } from 'vitest';
import * as XLSX from 'xlsx';
import {
  SpreadsheetController,
  type DownloadFilePayload,
} from '../src/controllers/spreadsheet.controller';
import type { ControllerContext } from '../src/controllers/types';
import {
  DEFAULT_GOOGLE_CLIENT_ID,
  type AppSettings,
  type ConnectionState,
} from '../src/models/settings';
import type { BackgroundRequest, OperationStatus } from '../src/models/sync';
import type { DuolingoCourse, DuolingoLexeme } from '../src/models/vocab';
import type { AnkiRepository } from '../src/repositories/anki.repo';
import type { DuolingoRepository } from '../src/repositories/duolingo.repo';
import {
  GoogleAuthError,
  type SheetMetadata,
  type SheetRowData,
  type SheetsRepository,
} from '../src/repositories/sheets.repo';
import { StorageRepository, type StorageBackend } from '../src/repositories/storage.repo';
import { SyncService } from '../src/services/sync.service';
import { createSpreadsheetView, SpreadsheetView } from '../src/ui/views/spreadsheet.view';

function createMemoryStorageRepo(initial: Record<string, unknown> = {}): StorageRepository {
  const store = new Map<string, unknown>(Object.entries(initial));
  const backend: StorageBackend = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const key of list) {
        if (store.has(key)) {
          out[key] = store.get(key);
        }
      }
      return out;
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, value);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        store.delete(key);
      }
    },
  };
  return new StorageRepository(backend);
}

interface MockSheetsHarness {
  readonly repo: SheetsRepository;
  rows: SheetRowData[];
  meta: SheetMetadata;
  readonly writeCalls: Array<{
    readonly accessToken: string;
    readonly meta: SheetMetadata;
    readonly rows: readonly SheetRowData[];
    readonly includeRomanizationColumn: boolean;
  }>;
  readonly ensureSpreadsheetMock: Mock<(accessToken: string, courseKey: string) => void>;
  readonly ensureTabMock: Mock<
    (accessToken: string, spreadsheetId: string, spreadsheetUrl: string, courseKey: string) => void
  >;
  readonly readRowsMock: Mock<(accessToken: string, spreadsheetId: string, sheetTitle: string) => void>;
  readonly writeSheetMock: Mock<
    (
      accessToken: string,
      meta: SheetMetadata,
      rows: readonly SheetRowData[],
      options: { readonly includeRomanizationColumn: boolean },
    ) => void
  >;
  readonly cleanupSheetsMock: Mock<
    (
      accessToken: string,
      spreadsheetId: string,
      options: { readonly keepSheetTitles: readonly string[] },
    ) => Promise<readonly string[]>
  >;
}

function createMockSheetsHarness(
  initialRows: readonly SheetRowData[] = [],
  metaOverrides: Partial<SheetMetadata> = {},
): MockSheetsHarness {
  const writeCalls: MockSheetsHarness['writeCalls'] = [];
  const harness: MockSheetsHarness = {
    rows: [...initialRows],
    meta: {
      spreadsheetId: metaOverrides.spreadsheetId ?? 'sheet-123',
      spreadsheetUrl:
        metaOverrides.spreadsheetUrl ?? 'https://docs.google.com/spreadsheets/d/sheet-123',
      sheetId: metaOverrides.sheetId ?? 77,
      sheetTitle: metaOverrides.sheetTitle ?? 'en->ko',
    },
    writeCalls,
    ensureSpreadsheetMock: vi.fn(),
    ensureTabMock: vi.fn(),
    readRowsMock: vi.fn(),
    writeSheetMock: vi.fn(),
    cleanupSheetsMock: vi.fn(async () => []),
    repo: {
      async ensureDuovocabSpreadsheet(accessToken, courseKey) {
        harness.ensureSpreadsheetMock(accessToken, courseKey);
        harness.meta = {
          ...harness.meta,
          sheetTitle: courseKey,
        };
        return harness.meta;
      },
      async ensureCourseSheetTab(accessToken, spreadsheetId, spreadsheetUrl, courseKey) {
        harness.ensureTabMock(accessToken, spreadsheetId, spreadsheetUrl, courseKey);
        harness.meta = {
          spreadsheetId,
          spreadsheetUrl:
            spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
          sheetId: harness.meta.sheetId,
          sheetTitle: courseKey,
        };
        return harness.meta;
      },
      async listSheetTabs() {
        return [{ sheetId: harness.meta.sheetId, title: harness.meta.sheetTitle, index: 0 }];
      },
      async deleteUnusedDefaultSheet1() {
        return false;
      },
      async cleanupDuovocabSheets(accessToken, spreadsheetId, options) {
        return harness.cleanupSheetsMock(accessToken, spreadsheetId, options);
      },
      async readAllRows(accessToken, spreadsheetId, sheetTitle) {
        harness.readRowsMock(accessToken, spreadsheetId, sheetTitle);
        return {
          includeRomanizationHeader: true,
          rows: [...harness.rows],
        };
      },
      async writeSanitizedSheet(accessToken, meta, rows, options) {
        harness.writeSheetMock(accessToken, meta, rows, options);
        harness.rows = [...rows];
        writeCalls.push({
          accessToken,
          meta,
          rows: [...rows],
          includeRomanizationColumn: options.includeRomanizationColumn,
        });
      },
    },
  };

  return harness;
}

interface TestContextHarness {
  readonly ctx: ControllerContext;
  readonly storageRepo: StorageRepository;
  readonly sheets: MockSheetsHarness;
  readonly loadingStatuses: OperationStatus[];
  readonly connectionUpdates: ConnectionState[];
  readonly sendBackgroundMessageMock: Mock<(req: BackgroundRequest) => Promise<unknown>>;
  setActiveCourse(course: DuolingoCourse | null): void;
}

async function createTestContext(options: {
  readonly initialRows?: readonly SheetRowData[];
  readonly activeCourse?: DuolingoCourse | null;
  readonly settings?: Partial<AppSettings>;
  readonly connections?: Partial<ConnectionState>;
  readonly sendBackgroundMessage?: (req: BackgroundRequest) => Promise<unknown>;
} = {}): Promise<TestContextHarness> {
  const storageRepo = createMemoryStorageRepo();
  if (options.settings) {
    await storageRepo.saveSettings(options.settings);
  }
  await storageRepo.saveConnectionState({
    googleSheetsConnected: true,
    googleAccessToken: 'tok-valid',
    googleTokenExpiresAt: Date.now() + 3_600_000,
    googleSpreadsheetId: 'sheet-123',
    googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-123',
    googleSheetTabs: { 'en->ko': 77 },
    ...options.connections,
  });

  const sheets = createMockSheetsHarness(options.initialRows ?? []);
  const loadingStatuses: OperationStatus[] = [];
  const connectionUpdates: ConnectionState[] = [];
  let activeCourse: DuolingoCourse | null =
    options.activeCourse !== undefined
      ? options.activeCourse
      : {
          id: 'DUOLINGO_KO_EN',
          title: 'Korean',
          fromLanguage: 'en',
          learningLanguage: 'ko',
        };

  const sendBackgroundMessageMock = vi.fn(
    options.sendBackgroundMessage ??
      (async (req: BackgroundRequest) => {
        if (req.type === 'DUOVOCAB_FETCH_DUOLINGO') {
          return { ok: false, authenticated: false, error: 'Logged out' };
        }
        return { ok: false, error: 'Unavailable' };
      }),
  );

  const duolingoRepo = {} as DuolingoRepository;
  const ankiRepo = {} as AnkiRepository;
  const syncService = new SyncService({
    storageRepo,
    sheetsRepo: sheets.repo,
    ankiRepo,
  });

  const ctx: ControllerContext = {
    storageRepo,
    duolingoRepo,
    sheetsRepo: sheets.repo,
    ankiRepo,
    syncService,
    sendBackgroundMessage: sendBackgroundMessageMock as ControllerContext['sendBackgroundMessage'],
    onLoadingChange(status) {
      loadingStatuses.push(status);
    },
    onConnectionsChanged(connections) {
      connectionUpdates.push(connections);
    },
    getActiveCourse: () => activeCourse,
  };

  return {
    ctx,
    storageRepo,
    sheets,
    loadingStatuses,
    connectionUpdates,
    sendBackgroundMessageMock,
    setActiveCourse(course) {
      activeCourse = course;
    },
  };
}

function makeMockFile(name: string, bytes: Uint8Array | string): {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
} {
  const encoded = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  const copy = new Uint8Array(encoded.length);
  copy.set(encoded);
  const buffer = copy.buffer;
  return {
    name,
    async arrayBuffer() {
      return buffer;
    },
  };
}

describe('SpreadsheetController', () => {
  it('loadRows() resolves active course tab, ensures spreadsheet when missing, parses custom romanization, and emits loading state', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo, fruit' },
        { word: '물', translation: 'water', romanization: 'mul-custom', tags: 'drink' },
      ],
      connections: {
        googleSpreadsheetId: undefined,
        googleSpreadsheetUrl: undefined,
        googleSheetTabs: undefined,
      },
    });
    await harness.storageRepo.saveCourseSyncCache({
      courseKey: 'en->ko',
      knownDuolingoKeys: ['사과'],
      customRomanizedKeys: ['물'],
      syncedNoteHashes: {},
      syncedNoteIds: {},
    });

    const controller = new SpreadsheetController(harness.ctx);
    const state = await controller.loadRows();

    expect(state.courseKey).toBe('en->ko');
    expect(state.entries).toHaveLength(2);
    expect(state.entries[0]!.source).toBe('duolingo');
    expect(state.entries[0]!.romanizationCustomized).toBe(false);
    expect(state.entries[1]!.romanizationCustomized).toBe(true);
    expect(harness.sheets.ensureSpreadsheetMock).toHaveBeenCalledWith('tok-valid', 'en->ko');

    const savedConn = await harness.storageRepo.getConnectionState();
    expect(savedConn.googleSpreadsheetId).toBe('sheet-123');
    expect(savedConn.googleSheetTabs?.['en->ko']).toBe(77);

    expect(harness.loadingStatuses[0]).toEqual({ loading: true, label: 'Loading spreadsheet...' });
    expect(harness.loadingStatuses[harness.loadingStatuses.length - 1]).toEqual({
      loading: false,
      label: 'Loading spreadsheet...',
      error: '',
    });

    // Falls back to 'default' when neither active course nor settings languages are available
    harness.setActiveCourse(null);
    const defaultState = await controller.loadRows();
    expect(defaultState.courseKey).toBe('default');
    expect(harness.sheets.ensureTabMock).toHaveBeenCalledWith(
      'tok-valid',
      'sheet-123',
      'https://docs.google.com/spreadsheets/d/sheet-123',
      'default',
    );
  });

  it('updateRow() marks romanizationCustomized = true, persists customRomanizedKeys, recomputes contentHash, and writes back to Google Sheets', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '여우', translation: 'fox', romanization: 'yeou', tags: 'duo' },
      ],
    });
    const controller = new SpreadsheetController(harness.ctx);
    await controller.loadRows();
    const initialHash = controller.getState().entries[0]!.contentHash;

    const updatedState = await controller.updateRow(0, { romanization: 'yôu-edited' });

    const entry = updatedState.entries[0]!;
    expect(entry.romanization).toBe('yôu-edited');
    expect(entry.romanizationCustomized).toBe(true);
    expect(entry.contentHash).not.toBe(initialHash);

    const cache = await harness.storageRepo.getCourseSyncCache('en->ko');
    expect(cache.customRomanizedKeys).toContain('여우');

    expect(harness.sheets.writeCalls).toHaveLength(1);
    expect(harness.sheets.writeCalls[0]!.rows[0]!.romanization).toBe('yôu-edited');
  });

  it('bulkTag() applies 2-based ascending/descending range tags and returns validation error cleanly on header row 1', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '하나', translation: 'one', romanization: 'hana', tags: 'duo' },
        { word: '둘', translation: 'two', romanization: 'dul', tags: 'duo' },
        { word: '셋', translation: 'three', romanization: 'set', tags: 'manual' },
      ],
    });
    const controller = new SpreadsheetController(harness.ctx);
    await controller.loadRows();

    const badResult = await controller.bulkTag({ kind: 'index', start: '1', end: '2' }, 'unit1');
    expect(badResult.ok).toBe(false);
    expect(badResult.matchedCount).toBe(0);
    expect(badResult.error).toMatch(/2/);
    expect(harness.sheets.writeCalls).toHaveLength(0);

    const descResult = await controller.bulkTag({ kind: 'index', start: '4', end: '2' }, 'all');
    expect(descResult.ok).toBe(true);
    expect(descResult.matchedCount).toBe(3);
    expect(descResult.state.entries[0]!.tags).toEqual(['duo', 'all']);
    expect(harness.sheets.writeCalls).toHaveLength(1);

    const goodResult = await controller.bulkTag(
      { kind: 'word', start: '둘', end: '셋' },
      'numbers, core',
    );
    expect(goodResult.ok).toBe(true);
    expect(goodResult.matchedCount).toBe(2);
    expect(goodResult.state.entries[1]!.tags).toEqual(['duo', 'all', 'numbers', 'core']);
    expect(goodResult.state.entries[2]!.tags).toEqual(['manual', 'all', 'numbers', 'core']);
    expect(harness.sheets.writeCalls).toHaveLength(2);
  });

  it('bulkRemoveTags() removes non-protected tags, protects duo with warning, and updateRow() prevents stripping duo', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '하나', translation: 'one', romanization: 'hana', tags: 'duo, oldtag' },
        { word: '둘', translation: 'two', romanization: 'dul', tags: 'duo, keep' },
      ],
    });
    const controller = new SpreadsheetController(harness.ctx);
    await controller.loadRows();

    const removeRes = await controller.bulkRemoveTags(
      { kind: 'index', start: '3', end: '2' },
      'oldtag, duo',
    );
    expect(removeRes.ok).toBe(true);
    expect(removeRes.removedTagCount).toBe(1);
    expect(removeRes.blockedProtectedTags).toEqual(['duo']);
    expect(removeRes.warning).toMatch(/duo.*protected/i);
    expect(removeRes.state.entries[0]!.tags).toEqual(['duo']);
    expect(removeRes.state.entries[1]!.tags).toEqual(['duo', 'keep']);

    const afterEdit = await controller.updateRow(0, { tags: ['custom'] });
    expect(afterEdit.entries[0]!.tags).toEqual(['duo', 'custom']);
    expect(afterEdit.entries[0]!.source).toBe('duolingo');
  });

  it('refreshForCourse() updates courseLabel, isNonRomanCourse, and includeRomanizationColumn reactively', async () => {
    const harness = await createTestContext({
      initialRows: [{ word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' }],
    });
    const controller = new SpreadsheetController(harness.ctx);
    const koState = await controller.loadRows();
    expect(koState.courseLabel).toBe('EN -> KO');
    expect(koState.isNonRomanCourse).toBe(true);
    expect(koState.includeRomanizationColumn).toBe(true);

    harness.setActiveCourse({
      id: 'DUOLINGO_DE_EN',
      title: 'German',
      fromLanguage: 'en',
      learningLanguage: 'de',
    });
    await controller.refreshForCourse();
    const deState = controller.getState();
    expect(deState.courseLabel).toBe('EN -> DE');
    expect(deState.isNonRomanCourse).toBe(false);
    expect(deState.includeRomanizationColumn).toBe(false);
    expect(deState.entries).toEqual([]);
    expect(deState.hasLoaded).toBe(false);

    harness.sheets.rows = [{ word: 'Apfel', translation: 'apple', romanization: '', tags: 'duo' }];
    await controller.loadRows();
    await controller.updateRow(0, { word: 'Apfel', translation: 'apple (fresh)' });
    expect(harness.sheets.writeCalls.at(-1)?.includeRomanizationColumn).toBe(false);
  });

  it('sanitize() prunes stale duo rows and updates knownDuolingoKeys when Duolingo is logged in, and skips duo pruning with warning when logged out', async () => {
    const lexemes: DuolingoLexeme[] = [
      { word: '사과', translation: 'apple', fromLanguage: 'en', learningLanguage: 'ko' },
      { word: '우유', translation: 'milk', fromLanguage: 'en', learningLanguage: 'ko' },
    ];

    // Case 1: Logged out -> passes null, skips duo pruning, preserves knownDuolingoKeys, sets warning
    const loggedOutHarness = await createTestContext({
      initialRows: [
        { word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' },
        { word: '빈단어', translation: '', romanization: '', tags: 'manual' },
        { word: '삭제됨', translation: 'old', romanization: 'sakjedoem', tags: 'duo' },
      ],
      sendBackgroundMessage: async () => ({
        ok: false,
        authenticated: false,
        error: 'Logged out',
      }),
    });
    await loggedOutHarness.storageRepo.saveCourseSyncCache({
      courseKey: 'en->ko',
      knownDuolingoKeys: ['사과', '삭제됨'],
      customRomanizedKeys: [],
      syncedNoteHashes: {},
      syncedNoteIds: {},
    });

    const loggedOutController = new SpreadsheetController(loggedOutHarness.ctx);
    await loggedOutController.loadRows();
    const skippedRes = await loggedOutController.sanitize();

    expect(skippedRes.ok).toBe(true);
    expect(skippedRes.result?.duolingoCheckSkipped).toBe(true);
    expect(skippedRes.result?.warning).toMatch(/logged out/i);
    expect(skippedRes.state.warning).toMatch(/logged out/i);
    expect(skippedRes.state.entries.map((e) => e.word)).toEqual(['사과', '삭제됨']);
    const skippedCache = await loggedOutHarness.storageRepo.getCourseSyncCache('en->ko');
    expect(skippedCache.knownDuolingoKeys).toEqual(['사과', '삭제됨']);

    // Case 2: Logged in -> prunes stale duo, inserts missing duo, preserves custom romanization, sorts duo first
    const loggedInHarness = await createTestContext({
      initialRows: [
        { word: '커피', translation: 'coffee', romanization: 'keopi', tags: 'drink' },
        { word: '삭제됨', translation: 'old', romanization: 'old-rom', tags: 'duo' },
        { word: '사과', translation: 'apple', romanization: 'custom-apple', tags: 'fruit, duo' },
      ],
      sendBackgroundMessage: async (req) => {
        if (req.type === 'DUOVOCAB_FETCH_DUOLINGO') {
          return { ok: true, lexemes, source: 'api' };
        }
        return { ok: false, error: 'Unsupported' };
      },
    });
    await loggedInHarness.storageRepo.saveCourseSyncCache({
      courseKey: 'en->ko',
      knownDuolingoKeys: ['삭제됨'],
      customRomanizedKeys: ['사과'],
      syncedNoteHashes: {},
      syncedNoteIds: {},
    });

    const loggedInController = new SpreadsheetController(loggedInHarness.ctx);
    await loggedInController.loadRows();
    const res = await loggedInController.sanitize();

    expect(res.ok).toBe(true);
    expect(res.result?.duolingoCheckSkipped).toBe(false);
    expect(res.result?.removedStaleDuoCount).toBe(1);
    expect(res.result?.reinsertedDuoCount).toBe(1);
    expect(res.state.entries.map((e) => e.word)).toEqual(['사과', '우유', '커피']);
    expect(res.state.entries[0]!.tags).toEqual(['duo', 'fruit']);
    expect(res.state.entries[0]!.romanization).toBe('custom-apple');

    const updatedCache = await loggedInHarness.storageRepo.getCourseSyncCache('en->ko');
    expect(updatedCache.knownDuolingoKeys).toEqual(['사과', '우유']);
    expect(updatedCache.customRomanizedKeys).toEqual(['사과']);
    expect(loggedInHarness.sheets.cleanupSheetsMock).toHaveBeenCalledWith(
      'tok-valid',
      'sheet-123',
      { keepSheetTitles: ['en->ko', 'EN -> KO'] },
    );
  });

  it('sanitize() reports removed unused Duovocab sheets while preserving unrelated user sheets', async () => {
    const harness = await createTestContext({
      initialRows: [{ word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' }],
      connections: {
        googleSheetTabs: { 'en->ko': 77, 'en->de': 88 },
      },
    });
    harness.sheets.cleanupSheetsMock.mockResolvedValueOnce(['Sheet1', 'en->fr']);
    const controller = new SpreadsheetController(harness.ctx);
    await controller.loadRows();

    const res = await controller.sanitize();
    expect(res.ok).toBe(true);
    expect(harness.sheets.cleanupSheetsMock).toHaveBeenCalledWith(
      'tok-valid',
      'sheet-123',
      { keepSheetTitles: ['en->ko', 'EN -> KO', 'en->de', 'EN -> DE'] },
    );
    expect(res.removedSheetTitles).toEqual(['Sheet1', 'en->fr']);
    expect(res.state.statusMessage).toContain('Sheet1, en->fr');

    harness.sheets.cleanupSheetsMock.mockRejectedValueOnce(new Error('quota exceeded'));
    const failCleanupRes = await controller.sanitize();
    expect(failCleanupRes.ok).toBe(true);
    expect(failCleanupRes.state.warning).toMatch(/could not remove unused sheets/i);
  });

  it('fillRomanization() populates missing non-Roman manual words and writes to Google Sheet', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '김치', translation: 'kimchi', romanization: '', tags: 'food' },
        { word: 'bonjour', translation: 'hello', romanization: '', tags: 'french' },
        { word: '한국어', translation: 'Korean', romanization: '', tags: 'duo' },
      ],
    });
    const controller = new SpreadsheetController(harness.ctx);
    await controller.loadRows();

    const res = await controller.fillRomanization();
    expect(res.ok).toBe(true);
    expect(res.updatedCount).toBe(1);
    expect(res.state.entries[0]!.romanization).toBe('gimchi');
    expect(res.state.entries[1]!.romanization).toBe('');
    expect(res.state.entries[2]!.romanization).toBe('');
    expect(harness.sheets.writeCalls).toHaveLength(1);
  });

  it('importFile() parses valid .csv and strict EN -> KO .xlsx files, skips invalid sheets with warning, and rejects bad formats', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '한국어', translation: 'Korean', romanization: 'hangukeo', tags: 'duo' },
      ],
    });
    const controller = new SpreadsheetController(harness.ctx);
    await controller.loadRows();

    const csvFile = makeMockFile(
      'extra.csv',
      '\uFEFFWord,Translation,Romanization,Tags\n김치,kimchi,, "duo, food"\n',
    );
    const csvRes = await controller.importFile(csvFile, { fromLanguage: 'en', learningLanguage: 'ko' });
    expect(csvRes.ok).toBe(true);
    expect(csvRes.importedCount).toBe(1);
    expect(csvRes.importedSheets).toEqual(['EN -> KO']);
    const kimchi = csvRes.state.entries.find((e) => e.word === '김치')!;
    expect(kimchi.source).toBe('manual');
    expect(kimchi.tags).toEqual(['food']);
    expect(kimchi.romanization).toBe('gimchi');
    expect(harness.sheets.writeCalls).toHaveLength(1);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Word', 'Translation', 'Romanization', 'Tags'],
        ['우유', 'milk', 'custom-milk', 'duo, drink'],
      ]),
      'EN -> KO',
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['Word', 'Translation', 'Tags'],
        ['skipme', 'nope', ''],
      ]),
      'Sheet1',
    );
    const xlsxBytes = new Uint8Array(
      XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer,
    );
    const xlsxRes = await controller.importFile(makeMockFile('extra.xlsx', xlsxBytes), {
      fromLanguage: 'fr',
      learningLanguage: 'de',
    });
    expect(xlsxRes.ok).toBe(true);
    expect(xlsxRes.ignoredLanguageSelection).toBe(true);
    expect(xlsxRes.importedCount).toBe(1);
    expect(xlsxRes.importedSheets).toEqual(['EN -> KO']);
    expect(xlsxRes.skippedSheets.map((s) => s.sheetName)).toEqual(['Sheet1']);
    expect(xlsxRes.state.warning).toContain('Sheet1');
    const milk = xlsxRes.state.entries.find((e) => e.word === '우유')!;
    expect(milk.source).toBe('manual');
    expect(milk.tags).toEqual(['drink']);
    expect(milk.romanization).toBe('custom-milk');
    expect(milk.romanizationCustomized).toBe(true);

    const cache = await harness.storageRepo.getCourseSyncCache('en->ko');
    expect(cache.customRomanizedKeys).toContain('우유');

    const badFileRes = await controller.importFile(makeMockFile('notes.json', '[]'));
    expect(badFileRes.ok).toBe(false);
    expect(badFileRes.error).toMatch(/unsupported/i);
  });

  it('downloadTemplate() generates CSV and XLSX templates with course-named Excel sheet and matching Roman/non-Roman columns', async () => {
    const downloads: DownloadFilePayload[] = [];
    const harness = await createTestContext({
      settings: { disableRomanization: false },
    });
    const controller = new SpreadsheetController(harness.ctx, {
      downloadFile: (payload) => {
        downloads.push(payload);
      },
    });

    const res4 = await controller.downloadTemplate('csv');
    expect(res4.ok).toBe(true);
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.filename).toBe('duovocab-template.csv');
    const text4 = new TextDecoder('utf-8').decode(downloads[0]!.data.slice(3));
    expect(text4.startsWith('Word,Translation,Romanization,Tags\r\n')).toBe(true);

    const resXlsx = await controller.downloadTemplate('xlsx');
    expect(resXlsx.ok).toBe(true);
    expect(downloads[1]!.filename).toBe('duovocab-template.xlsx');
    const wb = XLSX.read(downloads[1]!.data, { type: 'array' });
    expect(wb.SheetNames).toEqual(['EN -> KO']);

    await harness.storageRepo.saveSettings({ disableRomanization: true });
    const res3 = await controller.downloadBaseTemplate();
    expect(res3.ok).toBe(true);
    expect(downloads).toHaveLength(3);
    const text3 = new TextDecoder('utf-8').decode(downloads[2]!.data.slice(3));
    expect(text3.startsWith('Word,Translation,Tags\r\n')).toBe(true);
  });

  it('refreshes expired Google token via DUOVOCAB_GOOGLE_AUTH (interactive: false) using DEFAULT_GOOGLE_CLIENT_ID and clears token on GoogleAuthError(401)', async () => {
    const nowMs = 1_750_000_000_000;
    const harness = await createTestContext({
      initialRows: [{ word: '물', translation: 'water', romanization: 'mul', tags: '' }],
      connections: {
        googleAccessToken: 'tok-expiring',
        googleTokenExpiresAt: nowMs + 10_000, // within 60s buffer
      },
      sendBackgroundMessage: async (req) => {
        if (req.type === 'DUOVOCAB_GOOGLE_AUTH') {
          expect(req.interactive).toBe(false);
          expect(req.clientId).toBe(DEFAULT_GOOGLE_CLIENT_ID);
          return {
            ok: true,
            accessToken: 'tok-refreshed',
            expiresAt: nowMs + 3_600_000,
          };
        }
        return { ok: false, error: 'unexpected' };
      },
    });

    const controller = new SpreadsheetController(harness.ctx, { now: () => nowMs });
    const loaded = await controller.loadRows();
    expect(loaded.entries).toHaveLength(1);
    expect(harness.sheets.readRowsMock).toHaveBeenCalledWith('tok-refreshed', 'sheet-123', 'en->ko');
    const refreshedConn = await harness.storageRepo.getConnectionState();
    expect(refreshedConn.googleAccessToken).toBe('tok-refreshed');

    // Now simulate HTTP 401 GoogleAuthError from Sheets API
    harness.sheets.repo.writeSanitizedSheet = async () => {
      throw new GoogleAuthError(401, 'Unauthorized');
    };
    const after401 = await controller.updateRow(0, { translation: 'cold water' });
    expect(after401.error).toMatch(/unauthorized/i);

    const clearedConn = await harness.storageRepo.getConnectionState();
    expect(clearedConn.googleSheetsConnected).toBe(false);
    expect(clearedConn.googleAccessToken).toBeUndefined();
    expect(clearedConn.googleSpreadsheetId).toBe('sheet-123');
    expect(harness.connectionUpdates.at(-1)?.googleSheetsConnected).toBe(false);
  });

  it('loadRows() clears stale warning and statusMessage, and resets stale entries/hasLoaded if courseKey changed before failing', async () => {
    const harness = await createTestContext({
      initialRows: [{ word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' }],
    });
    const controller = new SpreadsheetController(harness.ctx);
    await controller.loadRows();

    // Populate warning and statusMessage via logged-out sanitize
    await controller.sanitize();
    expect(controller.getState().warning).toMatch(/logged out/i);
    expect(controller.getState().statusMessage).toMatch(/Sanitized/i);
    expect(controller.getState().hasLoaded).toBe(true);

    // Switch active course and fail readAllRows
    harness.setActiveCourse({
      id: 'DUOLINGO_ES_EN',
      title: 'Spanish',
      fromLanguage: 'en',
      learningLanguage: 'es',
    });
    harness.sheets.repo.readAllRows = async () => {
      throw new Error('Network error');
    };

    const nextState = await controller.loadRows();
    expect(nextState.courseKey).toBe('en->es');
    expect(nextState.entries).toEqual([]);
    expect(nextState.hasLoaded).toBe(false);
    expect(nextState.warning).toBeUndefined();
    expect(nextState.statusMessage).toBeUndefined();
    expect(nextState.error).toBe('Network error');
  });

  it('updateRow() rejects empty word or translation without writing to Google Sheets, and refreshes using DEFAULT_GOOGLE_CLIENT_ID', async () => {
    const nowMs = 1_750_000_000_000;
    const harness = await createTestContext({
      initialRows: [{ word: '물', translation: 'water', romanization: 'mul', tags: 'duo' }],
      connections: {
        googleAccessToken: 'expired-tok',
        googleTokenExpiresAt: nowMs - 1000,
      },
      sendBackgroundMessage: async (req) => {
        if (req.type === 'DUOVOCAB_GOOGLE_AUTH') {
          expect(req.clientId).toBe(DEFAULT_GOOGLE_CLIENT_ID);
          return {
            ok: true,
            accessToken: 'fresh-tok',
            expiresAt: nowMs + 3_600_000,
          };
        }
        return { ok: false, error: 'unexpected' };
      },
    });
    const controller = new SpreadsheetController(harness.ctx, {
      now: () => nowMs,
    });
    await controller.loadRows();

    const emptyWord = await controller.updateRow(0, { word: '   ' });
    expect(emptyWord.error).toMatch(/word cannot be empty/i);
    expect(harness.sheets.writeCalls).toHaveLength(0);

    const emptyTranslation = await controller.updateRow(0, { translation: '' });
    expect(emptyTranslation.error).toMatch(/translation cannot be empty/i);
    expect(harness.sheets.writeCalls).toHaveLength(0);
  });
});

describe('SpreadsheetView DOM', () => {
  it('renders required controls, duo bold badge, hides Romanization when disabled, handles inline edits, bulk tag errors, sanitize warnings, and prevents XSS', async () => {
    const xssPayload = '<img src=x onerror=alert(1)>';
    const harness = await createTestContext({
      initialRows: [
        { word: '사과', translation: xssPayload, romanization: 'sagwa', tags: 'duo, fruit' },
        { word: '커피', translation: 'coffee', romanization: 'keopi', tags: 'drink' },
      ],
      sendBackgroundMessage: async () => ({
        ok: false,
        authenticated: false,
        error: 'Logged out',
      }),
    });

    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSpreadsheetView(harness.ctx) as SpreadsheetView;
    view.mount(container);
    await view.whenReady();

    // Required DOM IDs
    const sanitizeBtn = container.querySelector('#btn-sanitize') as HTMLButtonElement;
    const fillRomBtn = container.querySelector('#btn-fill-romanization') as HTMLButtonElement;
    const importInput = container.querySelector('#input-import-file') as HTMLInputElement;
    const downloadTemplateBtn = container.querySelector(
      '#btn-download-template',
    ) as HTMLButtonElement;
    const bulkForm = container.querySelector('#bulk-tag-form') as HTMLFormElement;
    const table = container.querySelector('#spreadsheet-table') as HTMLTableElement;

    expect(sanitizeBtn).not.toBeNull();
    expect(sanitizeBtn.classList.contains('btn-primary')).toBe(true);
    expect(fillRomBtn).not.toBeNull();
    expect(fillRomBtn.classList.contains('btn-secondary')).toBe(true);
    const openSheetBtn = container.querySelector('#btn-open-sheet') as HTMLButtonElement;
    expect(openSheetBtn).not.toBeNull();
    expect(openSheetBtn.classList.contains('btn-secondary')).toBe(true);
    expect(openSheetBtn.textContent).toBe('Open');
    expect(sanitizeBtn.parentElement?.classList.contains('spreadsheet-actions-row')).toBe(true);
    expect(fillRomBtn.parentElement).toBe(sanitizeBtn.parentElement);
    expect(openSheetBtn.parentElement).toBe(sanitizeBtn.parentElement);
    expect(sanitizeBtn.parentElement?.lastElementChild).toBe(openSheetBtn);

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    openSheetBtn.click();
    expect(openSpy).toHaveBeenCalledWith(
      'https://docs.google.com/spreadsheets/d/sheet-123',
      '_blank',
      'noopener,noreferrer',
    );
    openSpy.mockRestore();

    expect(importInput).not.toBeNull();
    expect(importInput.accept).toBe('.csv,.tsv,.xlsx,.xls');
    expect(importInput.classList.contains('file-input-visually-hidden')).toBe(true);
    const filePickerRow = importInput.closest('.file-picker-row') as HTMLElement;
    expect(filePickerRow).not.toBeNull();
    const filePickerBtn = importInput.nextElementSibling as HTMLLabelElement;
    expect(filePickerBtn.tagName).toBe('LABEL');
    expect(filePickerBtn.htmlFor).toBe('input-import-file');
    expect(filePickerBtn.textContent).toBe('Choose File');
    expect(filePickerBtn.classList.contains('file-picker-btn')).toBe(true);
    expect(filePickerBtn.classList.contains('btn-secondary')).toBe(true);
    const fileExts = filePickerRow.querySelector('.file-picker-exts') as HTMLElement;
    expect(fileExts.textContent).toBe('.csv, .tsv, .xlsx, .xls');
    const importSection = container.querySelector('section[data-accordion-id="spreadsheet.import"]')!;
    const importNoticeInSection = importSection.querySelector('p.import-notice') as HTMLElement;
    expect(importNoticeInSection).not.toBeNull();
    expect(importNoticeInSection.textContent).toBe(
      'Named Excel sheets (e.g. EN → KO) override language selections.',
    );

    // Import language comboboxes display matching inline SVG flags for selected values & options
    const sourceFlag = importSection.querySelector(
      '#import-source-language-input',
    )?.parentElement?.querySelector('.combobox-selected-flag svg') as SVGSVGElement | null;
    const targetInput = importSection.querySelector(
      '#import-target-language-input',
    ) as HTMLInputElement;
    const targetFlag = targetInput.parentElement?.querySelector(
      '.combobox-selected-flag svg',
    ) as SVGSVGElement | null;
    expect(sourceFlag?.dataset.flagCode).toBe('en');
    expect(targetFlag?.dataset.flagCode).toBe('ko');
    expect(targetInput.classList.contains('has-flag')).toBe(true);
    targetInput.focus();
    const targetOptionFlag = importSection.querySelector(
      '#import-target-language-listbox li[data-code="ko"] svg',
    ) as SVGSVGElement | null;
    expect(targetOptionFlag?.dataset.flagCode).toBe('ko');

    // Regression guard: import combobox .has-flag padding-left must override the shorthand padding rule
    const stylesCss = readFileSync(resolve(process.cwd(), 'src/ui/styles.css'), 'utf8');
    const styleEl = document.createElement('style');
    styleEl.textContent = stylesCss;
    document.head.appendChild(styleEl);
    try {
      const paddingLeftPx = Number.parseFloat(getComputedStyle(targetInput).paddingLeft);
      expect(paddingLeftPx).toBeGreaterThanOrEqual(36);
    } finally {
      styleEl.remove();
    }

    // Bulk tagging Range Type label, Start empty default + placeholder, and conditional note
    const kindSelect = bulkForm.querySelector('#bulk-tag-kind') as HTMLSelectElement;
    const bulkStartInit = bulkForm.querySelector('#bulk-tag-start') as HTMLInputElement;
    const bulkIndexNote = bulkForm.querySelector('#bulk-tag-index-note') as HTMLElement;
    expect(kindSelect.options[0]?.textContent).toBe('Index (row)');
    expect(bulkStartInit.value).toBe('');
    expect(bulkStartInit.placeholder).toBe('Start row (≥ 2)');
    expect(bulkIndexNote.hidden).toBe(false);
    expect(bulkIndexNote.textContent).toBe('Starts at row 2 (row 1 contains column headers).');

    kindSelect.value = 'word';
    kindSelect.dispatchEvent(new Event('change'));
    expect(bulkIndexNote.hidden).toBe(true);
    expect(bulkStartInit.placeholder).toBe('Start');

    kindSelect.value = 'index';
    kindSelect.dispatchEvent(new Event('change'));
    expect(bulkIndexNote.hidden).toBe(false);
    expect(bulkStartInit.value).toBe('');
    expect(bulkStartInit.placeholder).toBe('Start row (≥ 2)');

    const downloadTemplateXlsxBtn = container.querySelector(
      '#btn-download-template-xlsx',
    ) as HTMLButtonElement;
    const templateRow = container.querySelector('.template-links-row') as HTMLElement;
    expect(templateRow).not.toBeNull();
    expect(templateRow.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Download template: (.csv) (.xlsx)',
    );
    expect(downloadTemplateBtn).not.toBeNull();
    expect(downloadTemplateBtn.textContent).toBe('.csv');
    expect(downloadTemplateBtn.classList.contains('template-link')).toBe(true);
    expect(downloadTemplateBtn.classList.contains('btn-secondary')).toBe(false);
    expect(downloadTemplateXlsxBtn).not.toBeNull();
    expect(downloadTemplateXlsxBtn.textContent).toBe('.xlsx');
    expect(downloadTemplateXlsxBtn.classList.contains('template-link')).toBe(true);

    const metaRow = container.querySelector('.spreadsheet-meta-row') as HTMLElement;
    expect(metaRow).not.toBeNull();
    expect(metaRow.querySelector('#spreadsheet-summary')).not.toBeNull();
    expect(metaRow.querySelector('#link-open-sheet')).not.toBeNull();

    expect(bulkForm).not.toBeNull();
    expect(table).not.toBeNull();

    // XSS safety: payload must not create <img> elements
    expect(container.querySelectorAll('img, script')).toHaveLength(0);

    // Table headers include Romanization when enabled
    const headers = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent);
    expect(headers).toEqual(['#', 'Word', 'Translation', 'Romanization', 'Tags']);

    // Row 1 has bold duo badge
    const firstRow = table.querySelector('tbody tr[data-row-index="0"]')!;
    const duoStrong = firstRow.querySelector('strong');
    expect(duoStrong?.textContent).toBe('duo');

    // Inline editing romanization updates controller + Google Sheet + customRomanizedKeys
    const romInput = firstRow.querySelector('input[data-field="romanization"]') as HTMLInputElement;
    romInput.value = 'custom-sagwa';
    romInput.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => {
      expect(harness.sheets.writeCalls.length).toBeGreaterThanOrEqual(1);
    });
    expect(harness.sheets.writeCalls.at(-1)?.rows[0]?.romanization).toBe('custom-sagwa');

    // Bulk tag form validation error shows banner
    const startInput = bulkForm.querySelector('#bulk-tag-start') as HTMLInputElement;
    const endInput = bulkForm.querySelector('#bulk-tag-end') as HTMLInputElement;
    const tagsInput = bulkForm.querySelector('#bulk-tag-tags') as HTMLInputElement;
    startInput.value = '5';
    endInput.value = '1';
    tagsInput.value = 'unit1';
    bulkForm.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => {
      const banner = container.querySelector('#spreadsheet-banner') as HTMLElement;
      expect(banner.hidden).toBe(false);
      expect(banner.classList.contains('banner-error')).toBe(true);
    });

    // Sanitize when logged out shows warning banner
    sanitizeBtn.click();
    await vi.waitFor(() => {
      const banner = container.querySelector('#spreadsheet-banner') as HTMLElement;
      expect(banner.hidden).toBe(false);
      expect(banner.classList.contains('banner-warning')).toBe(true);
      expect(banner.textContent).toMatch(/logged out/i);
    });

    // When disableRomanization is true, Romanization column is omitted
    await harness.storageRepo.saveSettings({ disableRomanization: true });
    await view.controller.loadRows();
    const headersDisabled = Array.from(table.querySelectorAll('thead th')).map(
      (th) => th.textContent,
    );
    expect(headersDisabled).toEqual(['#', 'Word', 'Translation', 'Tags']);

    view.unmount();
    expect(container.children).toHaveLength(0);
    container.remove();
  });

  it('preserves sibling cell DOM node and focus when tabbing from Cell A to Cell B during async updateRow', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' },
        { word: '물', translation: 'water', romanization: 'mul', tags: 'manual' },
      ],
    });

    let resolveWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      resolveWrite = resolve;
    });
    harness.sheets.repo.writeSanitizedSheet = async (_token, _meta, rows, options) => {
      harness.sheets.rows = [...rows];
      harness.sheets.writeCalls.push({
        accessToken: _token,
        meta: _meta,
        rows: [...rows],
        includeRomanizationColumn: options.includeRomanizationColumn,
      });
      await writeGate;
    };

    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSpreadsheetView(harness.ctx) as SpreadsheetView;
    view.mount(container);
    await view.whenReady();

    const cellA = container.querySelector(
      'tr[data-row-index="0"] input[data-field="word"]',
    ) as HTMLInputElement;
    const cellB = container.querySelector(
      'tr[data-row-index="0"] input[data-field="translation"]',
    ) as HTMLInputElement;

    cellA.focus();
    cellA.value = '풋사과';
    cellB.focus();
    expect(document.activeElement).toBe(cellB);

    cellA.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => {
      expect(view.controller.getState().loading).toBe(true);
      expect(harness.sheets.writeCalls).toHaveLength(1);
    });

    // During loading: true, Cell B must remain connected and focused
    expect(cellB.isConnected).toBe(true);
    expect(document.activeElement).toBe(cellB);

    resolveWrite();
    await vi.waitFor(() => {
      expect(view.controller.getState().loading).toBe(false);
    });

    // After updateRow finishes, Cell B must STILL be the same DOM node and keep focus
    expect(
      container.querySelector('tr[data-row-index="0"] input[data-field="translation"]'),
    ).toBe(cellB);
    expect(cellB.isConnected).toBe(true);
    expect(document.activeElement).toBe(cellB);

    view.unmount();
    container.remove();
  });

  it('renders every section as a collapsible accordion and persists each state independently', async () => {
    const harness = await createTestContext({
      initialRows: [
        { word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' },
      ],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSpreadsheetView(harness.ctx) as SpreadsheetView;
    view.mount(container);
    await view.whenReady();

    const sections = Array.from(
      container.querySelectorAll('section.panel-section.accordion[data-accordion-id]'),
    ) as HTMLElement[];
    expect(sections.map((s) => s.dataset.accordionId)).toEqual([
      'spreadsheet.actions',
      'spreadsheet.import',
      'spreadsheet.bulkTag',
      'spreadsheet.entries',
    ]);

    // Status banner sits outside all accordions so feedback stays visible when collapsed
    const banner = container.querySelector('#spreadsheet-banner') as HTMLElement;
    expect(banner.closest('.accordion')).toBeNull();

    // Verify ARIA contract and default expanded state
    for (const sec of sections) {
      const trigger = sec.querySelector('h2.accordion-heading > button.accordion-trigger') as HTMLButtonElement;
      const panelId = trigger.getAttribute('aria-controls')!;
      const panel = sec.querySelector(`#${panelId}`) as HTMLElement;
      expect(trigger).not.toBeNull();
      expect(trigger.querySelector('.accordion-title')?.textContent?.length).toBeGreaterThan(0);
      expect(trigger.querySelector('.accordion-chevron')?.getAttribute('aria-hidden')).toBe('true');
      expect(panel.classList.contains('accordion-panel')).toBe(true);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(panel.hidden).toBe(false);
      expect(sec.classList.contains('is-collapsed')).toBe(false);
    }

    // Collapse Import and Bulk Tagging independently
    const importTrigger = container.querySelector(
      'section[data-accordion-id="spreadsheet.import"] button.accordion-trigger',
    ) as HTMLButtonElement;
    const bulkTrigger = container.querySelector(
      'section[data-accordion-id="spreadsheet.bulkTag"] button.accordion-trigger',
    ) as HTMLButtonElement;
    importTrigger.click();
    bulkTrigger.click();

    await vi.waitFor(async () => {
      const states = await harness.storageRepo.getAccordionStates();
      expect(states['spreadsheet.import']).toBe(false);
      expect(states['spreadsheet.bulkTag']).toBe(false);
    });

    // Remount fresh view and verify persisted states restore independently
    view.unmount();
    const remountedView = createSpreadsheetView(harness.ctx) as SpreadsheetView;
    remountedView.mount(container);
    await remountedView.whenReady();

    await vi.waitFor(() => {
      const getExpanded = (id: string): string | null =>
        container
          .querySelector(`section[data-accordion-id="${id}"] button.accordion-trigger`)!
          .getAttribute('aria-expanded');
      expect(getExpanded('spreadsheet.actions')).toBe('true');
      expect(getExpanded('spreadsheet.import')).toBe('false');
      expect(getExpanded('spreadsheet.bulkTag')).toBe('false');
      expect(getExpanded('spreadsheet.entries')).toBe('true');
    });

    const importSection = container.querySelector(
      'section[data-accordion-id="spreadsheet.import"]',
    ) as HTMLElement;
    expect(importSection.classList.contains('is-collapsed')).toBe(true);
    expect((importSection.querySelector('.accordion-panel') as HTMLElement).hidden).toBe(true);

    remountedView.unmount();
    container.remove();
  });

  it('cleans up accordion listeners on unmount and does not let stale hydration overwrite an early toggle', async () => {
    const harness = await createTestContext({
      initialRows: [{ word: '물', translation: 'water', romanization: 'mul', tags: 'duo' }],
    });
    let resolveAccordionRead!: (value: Record<string, boolean>) => void;
    vi.spyOn(harness.storageRepo, 'getAccordionStates').mockImplementation(
      () => new Promise<Record<string, boolean>>((resolve) => {
        resolveAccordionRead = resolve;
      }),
    );
    const setAccordionSpy = vi.spyOn(harness.storageRepo, 'setAccordionState');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = createSpreadsheetView(harness.ctx) as SpreadsheetView;
    view.mount(container);

    const actionsTrigger = container.querySelector(
      'section[data-accordion-id="spreadsheet.actions"] button.accordion-trigger',
    ) as HTMLButtonElement;
    actionsTrigger.click();
    expect(actionsTrigger.getAttribute('aria-expanded')).toBe('false');

    resolveAccordionRead({
      'spreadsheet.actions': true,
      'spreadsheet.entries': false,
    });
    await view.whenReady();
    await Promise.resolve();

    expect(actionsTrigger.getAttribute('aria-expanded')).toBe('false');
    const entriesTrigger = container.querySelector(
      'section[data-accordion-id="spreadsheet.entries"] button.accordion-trigger',
    ) as HTMLButtonElement;
    expect(entriesTrigger.getAttribute('aria-expanded')).toBe('false');

    const callsBeforeUnmount = setAccordionSpy.mock.calls.length;
    view.unmount();
    actionsTrigger.click();
    expect(setAccordionSpy.mock.calls.length).toBe(callsBeforeUnmount);
    container.remove();
  });
});
