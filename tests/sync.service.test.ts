import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  type AppSettings,
  type ConnectionState,
} from '../src/models/settings';
import type { CourseSyncCache } from '../src/models/sync';
import {
  computeEntryContentHash,
  type DuolingoLexeme,
  type VocabEntry,
} from '../src/models/vocab';
import {
  AnkiConnectError,
  type AnkiNoteInfo,
  type AnkiNoteInput,
  type AnkiRepository,
} from '../src/repositories/anki.repo';
import {
  GoogleAuthError,
  type SheetMetadata,
  type SheetRowData,
  type SheetsRepository,
} from '../src/repositories/sheets.repo';
import { StorageRepository, type StorageBackend } from '../src/repositories/storage.repo';
import { ANKI_MODEL_NAME, buildAnkiCardContent } from '../src/services/anki-card.service';
import { formatVocabRomanization } from '../src/services/romanize.service';
import { buildMergedEntriesAndDiff, SyncService } from '../src/services/sync.service';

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

function makeVocabEntry(
  overrides: Partial<VocabEntry> & Pick<VocabEntry, 'word' | 'translation'>,
): VocabEntry {
  const word = overrides.word.trim();
  const translation = overrides.translation.trim();
  const romanization = overrides.romanization ?? '';
  const tags = overrides.tags ?? (overrides.source === 'manual' ? [] : ['duo']);
  return {
    id: overrides.id ?? word.normalize('NFC').toLowerCase(),
    word,
    translation,
    romanization,
    romanizationCustomized: overrides.romanizationCustomized ?? false,
    tags,
    source: overrides.source ?? 'duolingo',
    contentHash:
      overrides.contentHash ??
      computeEntryContentHash({
        word,
        translation,
        romanization,
        tags,
      }),
  };
}

function makeEmptyCache(courseKey = 'en->ko'): CourseSyncCache {
  return {
    courseKey,
    knownDuolingoKeys: [],
    customRomanizedKeys: [],
    syncedNoteHashes: {},
    syncedNoteIds: {},
  };
}

interface MockSheetsState {
  meta: SheetMetadata;
  rows: SheetRowData[];
  includeRomanizationHeader: boolean;
  writtenCalls: Array<{
    meta: SheetMetadata;
    rows: readonly SheetRowData[];
    includeRomanizationColumn: boolean;
  }>;
}

function createMockSheetsRepo(
  initialRows: readonly SheetRowData[] = [],
  metaOverrides: Partial<SheetMetadata> = {},
): { readonly repo: SheetsRepository; readonly state: MockSheetsState } {
  const state: MockSheetsState = {
    meta: {
      spreadsheetId: metaOverrides.spreadsheetId ?? 'sheet-1',
      spreadsheetUrl: metaOverrides.spreadsheetUrl ?? 'https://docs.google.com/spreadsheets/d/sheet-1',
      sheetId: metaOverrides.sheetId ?? 42,
      sheetTitle: metaOverrides.sheetTitle ?? 'en->ko',
    },
    rows: [...initialRows],
    includeRomanizationHeader: true,
    writtenCalls: [],
  };

  const repo: SheetsRepository = {
    ensureDuovocabSpreadsheet: vi.fn(async (_token, courseKey) => ({
      ...state.meta,
      sheetTitle: courseKey === 'en->ko' ? 'EN -> KO' : courseKey,
    })),
    ensureCourseSheetTab: vi.fn(async (_token, spreadsheetId, spreadsheetUrl, courseKey) => ({
      spreadsheetId,
      spreadsheetUrl: spreadsheetUrl || state.meta.spreadsheetUrl,
      sheetId: state.meta.sheetId,
      sheetTitle: courseKey === 'en->ko' ? 'EN -> KO' : courseKey,
    })),
    readAllRows: vi.fn(async () => ({
      includeRomanizationHeader: state.includeRomanizationHeader,
      rows: state.rows,
    })),
    writeSanitizedSheet: vi.fn(async (_token, meta, rows, options) => {
      state.rows = [...rows];
      state.writtenCalls.push({
        meta,
        rows,
        includeRomanizationColumn: options.includeRomanizationColumn,
      });
    }),
    deleteUnusedDefaultSheet1: vi.fn(async () => true),
  };

  return { repo, state };
}

function createMockAnkiRepo(overrides: Partial<AnkiRepository> = {}): AnkiRepository {
  let nextId = 500;
  return {
    checkConnection: vi.fn(async () => 6),
    getDeckNames: vi.fn(async () => ['Default', 'Duovocab']),
    ensureDeck: vi.fn(async () => 1),
    getModelNames: vi.fn(async () => [ANKI_MODEL_NAME]),
    ensureBasicReversedModel: vi.fn(async () => undefined),
    findNotes: vi.fn(async () => []),
    findCards: vi.fn(async () => []),
    notesInfo: vi.fn(async (): Promise<readonly AnkiNoteInfo[]> => []),
    changeDeck: vi.fn(async () => undefined),
    addNotes: vi.fn(async (notes: readonly AnkiNoteInput[]) =>
      notes.map(() => {
        nextId += 1;
        return nextId;
      }),
    ),
    updateNoteFields: vi.fn(async () => undefined),
    updateNoteTags: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('sync.service', () => {
  describe('buildMergedEntriesAndDiff', () => {
    it('enforces exact source-of-truth precedence for Duolingo and manual entries', () => {
      const lexemes: DuolingoLexeme[] = [
        {
          word: '사과',
          translation: 'apple (fresh)',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
        {
          word: '물',
          translation: 'water',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
      ];

      const sheetEntries: VocabEntry[] = [
        makeVocabEntry({
          word: '사과',
          translation: 'stale translation in sheet',
          romanization: 'custom-sagwa',
          romanizationCustomized: true,
          tags: ['duo', 'fruit', 'food'],
          source: 'duolingo',
        }),
        makeVocabEntry({
          word: '물',
          translation: 'water',
          romanization: 'old-auto-mul',
          romanizationCustomized: false,
          tags: ['duo', 'drinks'],
          source: 'duolingo',
        }),
        makeVocabEntry({
          word: '커피',
          translation: 'coffee',
          romanization: 'keopi-custom',
          romanizationCustomized: true,
          tags: ['cafe'],
          source: 'manual',
        }),
      ];

      const settings: AppSettings = {
        ...DEFAULT_APP_SETTINGS,
        simplifyRomanization: false,
        disableRomanization: false,
        includeNonDuolingoWords: true,
      };

      const res = buildMergedEntriesAndDiff({
        duolingoLexemes: lexemes,
        sheetEntries,
        cache: makeEmptyCache('en->ko'),
        settings,
        learningLanguage: 'ko',
      });

      expect(res.newDuolingoCount).toBe(2);
      expect(res.sheetEntriesToWrite).not.toBeNull();
      expect(res.mergedEntries).toHaveLength(3);

      const sagwa = res.mergedEntries[0]!;
      expect(sagwa.word).toBe('사과');
      expect(sagwa.translation).toBe('apple (fresh)'); // Duolingo wins
      expect(sagwa.romanization).toBe('custom-sagwa'); // Customized Sheet romanization preserved
      expect(sagwa.romanizationCustomized).toBe(true);
      expect(sagwa.tags).toEqual(['duo', 'fruit', 'food']); // Sheet tags preserved with 'duo' first

      const mul = res.mergedEntries[1]!;
      expect(mul.romanization).toBe(
        formatVocabRomanization('물', settings, 'ko'),
      ); // Recomputed because not customized
      expect(mul.romanizationCustomized).toBe(false);
      expect(mul.tags).toEqual(['duo', 'drinks']);

      const coffee = res.mergedEntries[2]!;
      expect(coffee.source).toBe('manual');
      expect(coffee.translation).toBe('coffee');
      expect(coffee.romanization).toBe('keopi-custom');
      expect(coffee.tags).toEqual(['cafe']);

      expect(res.diff.toAdd.map((e) => e.word)).toEqual(['사과', '물', '커피']);
      expect(res.diff.skippedNonDuolingoCount).toBe(0);
    });

    it('clears romanization when disableRomanization is true even if romanizationCustomized was true', () => {
      const lexemes: DuolingoLexeme[] = [
        { word: '여우', translation: 'fox', learningLanguage: 'ko', fromLanguage: 'en' },
      ];
      const sheetEntries: VocabEntry[] = [
        makeVocabEntry({
          word: '여우',
          translation: 'fox',
          romanization: 'custom-yeou',
          romanizationCustomized: true,
          tags: ['duo'],
          source: 'duolingo',
        }),
      ];

      const res = buildMergedEntriesAndDiff({
        duolingoLexemes: lexemes,
        sheetEntries,
        cache: makeEmptyCache('en->ko'),
        settings: { ...DEFAULT_APP_SETTINGS, disableRomanization: true },
        learningLanguage: 'ko',
      });

      expect(res.mergedEntries[0]!.romanization).toBe('');
      expect(res.mergedEntries[0]!.romanizationCustomized).toBe(false);
    });

    it('excludes manual entries from Anki diff when includeNonDuolingoWords is false', () => {
      const lexemes: DuolingoLexeme[] = [
        { word: '하나', translation: 'one', learningLanguage: 'ko', fromLanguage: 'en' },
      ];
      const sheetEntries: VocabEntry[] = [
        makeVocabEntry({ word: '하나', translation: 'one', tags: ['duo'], source: 'duolingo' }),
        makeVocabEntry({ word: '둘', translation: 'two', tags: ['numbers'], source: 'manual' }),
        makeVocabEntry({ word: '셋', translation: 'three', tags: ['numbers'], source: 'manual' }),
      ];

      const res = buildMergedEntriesAndDiff({
        duolingoLexemes: lexemes,
        sheetEntries,
        cache: makeEmptyCache('en->ko'),
        settings: { ...DEFAULT_APP_SETTINGS, includeNonDuolingoWords: false },
        learningLanguage: 'ko',
      });

      expect(res.mergedEntries).toHaveLength(3);
      expect(res.sheetEntriesToWrite).toHaveLength(3);
      expect(res.diff.toAdd.map((e) => e.word)).toEqual(['하나']);
      expect(res.diff.skippedNonDuolingoCount).toBe(2);
    });

    it('detects Spreadsheet tag and romanization edits even when newDuolingoCount === 0', () => {
      const lexemes: DuolingoLexeme[] = [
        { word: '여우', translation: 'fox', learningLanguage: 'ko', fromLanguage: 'en' },
        { word: '물', translation: 'water', learningLanguage: 'ko', fromLanguage: 'en' },
      ];
      const autoYeouRom = formatVocabRomanization('여우', DEFAULT_APP_SETTINGS, 'ko');
      const autoMulRom = formatVocabRomanization('물', DEFAULT_APP_SETTINGS, 'ko');

      const oldYeouHash = computeEntryContentHash({
        word: '여우',
        translation: 'fox',
        romanization: autoYeouRom,
        tags: ['duo'],
      });
      const oldMulHash = computeEntryContentHash({
        word: '물',
        translation: 'water',
        romanization: autoMulRom,
        tags: ['duo'],
      });

      const cache: CourseSyncCache = {
        courseKey: 'en->ko',
        knownDuolingoKeys: ['여우', '물'],
        syncedNoteHashes: {
          여우: oldYeouHash,
          물: oldMulHash,
        },
        syncedNoteIds: {
          여우: 101,
          물: 102,
        },
      };

      const sheetEntries: VocabEntry[] = [
        makeVocabEntry({
          word: '여우',
          translation: 'fox',
          romanization: 'yeo-oo-custom',
          romanizationCustomized: true,
          tags: ['duo', 'animals'],
          source: 'duolingo',
        }),
        makeVocabEntry({
          word: '물',
          translation: 'water',
          romanization: autoMulRom,
          romanizationCustomized: false,
          tags: ['duo'],
          source: 'duolingo',
        }),
      ];

      const res = buildMergedEntriesAndDiff({
        duolingoLexemes: lexemes,
        sheetEntries,
        cache,
        settings: DEFAULT_APP_SETTINGS,
        learningLanguage: 'ko',
      });

      expect(res.newDuolingoCount).toBe(0);
      expect(res.diff.toAdd).toHaveLength(0);
      expect(res.diff.unchangedCount).toBe(1);
      expect(res.diff.toUpdate).toHaveLength(1);
      expect(res.diff.toUpdate[0]!.entry.word).toBe('여우');
      expect(res.diff.toUpdate[0]!.noteId).toBe(101);
    });

    it('processes 5,000 entries under 1,500ms', () => {
      const lexemes: DuolingoLexeme[] = [];
      const sheetEntries: VocabEntry[] = [];
      const knownKeys: string[] = [];
      const syncedNoteHashes: Record<string, string> = {};
      const syncedNoteIds: Record<string, number> = {};

      for (let i = 0; i < 5_000; i++) {
        const word = `word-${i}`;
        const translation = `meaning-${i}`;
        lexemes.push({
          word,
          translation,
          learningLanguage: 'es',
          fromLanguage: 'en',
        });
        const entry = makeVocabEntry({
          word,
          translation,
          tags: i % 10 === 0 ? ['duo', 'edited'] : ['duo'],
          source: 'duolingo',
        });
        sheetEntries.push(entry);
        knownKeys.push(entry.id);
        syncedNoteIds[entry.id] = i + 1;
        syncedNoteHashes[entry.id] =
          i % 10 === 0
            ? computeEntryContentHash({
                word,
                translation,
                romanization: '',
                tags: ['duo'],
              })
            : entry.contentHash;
      }

      const start = performance.now();
      const res = buildMergedEntriesAndDiff({
        duolingoLexemes: lexemes,
        sheetEntries,
        cache: {
          courseKey: 'en->es',
          knownDuolingoKeys: knownKeys,
          syncedNoteHashes,
          syncedNoteIds,
        },
        settings: DEFAULT_APP_SETTINGS,
        learningLanguage: 'es',
      });
      const elapsed = performance.now() - start;

      expect(res.mergedEntries).toHaveLength(5_000);
      expect(res.diff.toUpdate).toHaveLength(500);
      expect(res.diff.unchangedCount).toBe(4_500);
      expect(elapsed).toBeLessThan(1_500);
    });
  });

  describe('SyncService.sync', () => {
    const baseConnections: ConnectionState = {
      ...DEFAULT_CONNECTION_STATE,
      googleSheetsConnected: true,
      googleAccessToken: 'valid-token',
      googleSpreadsheetId: 'sheet-1',
      googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
      ankiConnectConnected: true,
    };

    it('performs Google-only sync, writes updated sheet, updates knownDuolingoKeys, and returns ankiSynced=false', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo, state } = createMockSheetsRepo([
        { word: 'manual-word', translation: 'manual meaning', romanization: '', tags: 'custom' },
      ]);
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '여우', translation: 'fox', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: {
          ...baseConnections,
          ankiConnectConnected: false,
        },
      });

      expect(result).toEqual({
        addedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        duolingoNewWordsCount: 1,
        sheetSynced: true,
        ankiSynced: false,
        warnings: [],
      });

      expect(ankiRepo.ensureDeck).not.toHaveBeenCalled();
      expect(ankiRepo.addNotes).not.toHaveBeenCalled();
      expect(state.writtenCalls).toHaveLength(1);
      // Duo entries sorted to top before manual entries
      expect(state.rows.map((r) => r.word)).toEqual(['여우', 'manual-word']);

      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.knownDuolingoKeys).toEqual(['여우']);
      expect(savedCache.syncedNoteHashes).toEqual({});
    });

    it('performs Anki-only sync without touching Google Sheets', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '사과', translation: 'apple', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: {
          ...DEFAULT_CONNECTION_STATE,
          googleSheetsConnected: false,
          ankiConnectConnected: true,
        },
      });

      expect(result).toEqual({
        addedCount: 1,
        updatedCount: 0,
        unchangedCount: 0,
        duolingoNewWordsCount: 1,
        sheetSynced: false,
        ankiSynced: true,
        warnings: [],
      });
      expect(sheetsRepo.readAllRows).not.toHaveBeenCalled();
      expect(ankiRepo.ensureDeck).toHaveBeenCalledWith('Korean [Duovocab]', 'http://127.0.0.1:8765');
      expect(ankiRepo.ensureBasicReversedModel).toHaveBeenCalledOnce();
      expect(ankiRepo.addNotes).toHaveBeenCalledOnce();

      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.syncedNoteIds['사과']).toBe(501);
      expect(savedCache.knownDuolingoKeys).toEqual(['사과']);
    });

    it('syncs Spreadsheet tag and customized romanization edits to Anki when newDuolingoCount === 0', async () => {
      const autoRom = formatVocabRomanization('여우', DEFAULT_APP_SETTINGS, 'ko');
      const oldHash = computeEntryContentHash({
        word: '여우',
        translation: 'fox',
        romanization: autoRom,
        tags: ['duo'],
      });
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['여우'],
          customRomanizedKeys: [],
          syncedNoteHashes: { 여우: oldHash },
          syncedNoteIds: { 여우: 777 },
        },
      });

      const { repo: sheetsRepo } = createMockSheetsRepo([
        { word: '여우', translation: 'fox', romanization: 'custom-fox', tags: 'duo, animals' },
      ]);
      const ankiRepo = createMockAnkiRepo({
        findNotes: vi.fn(async (query: string) =>
          query === 'deck:"Korean [Duovocab]"' ? [777] : [],
        ),
      });
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '여우', translation: 'fox', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: baseConnections,
      });

      expect(result.duolingoNewWordsCount).toBe(0);
      expect(result.updatedCount).toBe(1);
      expect(result.addedCount).toBe(0);
      expect(ankiRepo.updateNoteFields).toHaveBeenCalledWith(
        777,
        expect.objectContaining({
          Front: 'fox',
          Back: expect.stringContaining('custom-fox'),
        }),
        'http://127.0.0.1:8765',
      );
      expect(ankiRepo.updateNoteTags).toHaveBeenCalledWith(
        777,
        ['duo', 'animals'],
        'http://127.0.0.1:8765',
      );

      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.customRomanizedKeys).toContain('여우');
    });

    it('recovers from addNotes returning null for duplicate Anki notes via findNotes + update', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo({
        addNotes: vi.fn(async () => [null]),
        findNotes: vi.fn(async () => [888]),
      });
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->es',
        learningLanguage: 'es',
        duolingoLexemes: [
          { word: 'hola', translation: 'say "hello"', learningLanguage: 'es', fromLanguage: 'en' },
        ],
        settings: { ...DEFAULT_APP_SETTINGS, ankiDeckTitle: 'My "Spanish" Deck' },
        connections: {
          ...DEFAULT_CONNECTION_STATE,
          ankiConnectConnected: true,
        },
      });

      expect(result.addedCount).toBe(0);
      expect(result.updatedCount).toBe(1);
      expect(ankiRepo.findNotes).toHaveBeenCalledWith(
        'deck:"Spanish [My \\"Spanish\\" Deck]" Front:"say &quot;hello&quot;"',
        'http://127.0.0.1:8765',
      );
      expect(ankiRepo.updateNoteFields).toHaveBeenCalledWith(
        888,
        {
          Front: 'say &quot;hello&quot;',
          Back: '<div class="duovocab-word">hola</div>',
        },
        'http://127.0.0.1:8765',
      );
      expect(ankiRepo.updateNoteTags).toHaveBeenCalledWith(
        888,
        ['duo'],
        'http://127.0.0.1:8765',
      );

      const savedCache = await storageRepo.getCourseSyncCache('en->es');
      expect(savedCache.syncedNoteIds['hola']).toBe(888);
    });

    it('recovers from deleted Anki noteId by dropping stale noteId and re-adding via addNotes', async () => {
      const oldEntry = makeVocabEntry({
        word: '물',
        translation: 'water',
        romanization: 'old',
        tags: ['duo'],
        source: 'duolingo',
      });
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['물'],
          syncedNoteHashes: { 물: oldEntry.contentHash },
          syncedNoteIds: { 물: 999 },
        },
      });

      const { repo: sheetsRepo } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo({
        updateNoteFields: vi.fn(async () => {
          throw new AnkiConnectError('updateNoteFields', 'Note was not found: 999');
        }),
        addNotes: vi.fn(async () => [1234]),
      });

      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });
      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '물', translation: 'water', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: {
          ...DEFAULT_CONNECTION_STATE,
          ankiConnectConnected: true,
        },
      });

      expect(result.addedCount).toBe(1);
      expect(result.updatedCount).toBe(0);
      expect(ankiRepo.addNotes).toHaveBeenCalledOnce();

      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.syncedNoteIds['물']).toBe(1234);
    });

    it('moves tracked cards via findCards and changeDeck when ankiDeckTitle changes', async () => {
      const entry = makeVocabEntry({
        word: '하나',
        translation: 'one',
        romanization: formatVocabRomanization('하나', DEFAULT_APP_SETTINGS, 'ko'),
        tags: ['duo'],
        source: 'duolingo',
      });
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['하나'],
          syncedNoteHashes: { 하나: entry.contentHash },
          syncedNoteIds: { 하나: 301 },
        },
      });

      const { repo: sheetsRepo } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo({
        findCards: vi.fn(async () => [401, 402]),
        findNotes: vi.fn(async (query: string) =>
          query === 'deck:"Korean [Renamed Korean]"' ? [301] : [],
        ),
      });

      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });
      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '하나', translation: 'one', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: { ...DEFAULT_APP_SETTINGS, ankiDeckTitle: 'Renamed Korean' },
        connections: {
          ...DEFAULT_CONNECTION_STATE,
          ankiConnectConnected: true,
        },
      });

      expect(result.unchangedCount).toBe(1);
      expect(ankiRepo.ensureDeck).toHaveBeenCalledWith('Korean [Renamed Korean]', 'http://127.0.0.1:8765');
      expect(ankiRepo.findCards).toHaveBeenCalledWith(
        'nid:301 -deck:"Korean [Renamed Korean]"',
        'http://127.0.0.1:8765',
      );
      expect(ankiRepo.changeDeck).toHaveBeenCalledWith(
        [401, 402],
        'Korean [Renamed Korean]',
        'http://127.0.0.1:8765',
      );
    });

    it('normalizes CR/LF newlines to spaces in escaped Anki search queries', async () => {
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->es': {
          courseKey: 'en->es',
          knownDuolingoKeys: [],
          syncedNoteHashes: {},
          syncedNoteIds: { tracked: 12 },
        },
      });
      const { repo: sheetsRepo } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo({
        addNotes: vi.fn(async () => [null]),
        findNotes: vi.fn(async () => [900]),
      });

      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });
      const result = await syncService.sync({
        courseKey: 'en->es',
        learningLanguage: 'es',
        duolingoLexemes: [
          { word: 'hola', translation: 'line1\r\nline2\nline3', learningLanguage: 'es', fromLanguage: 'en' },
        ],
        settings: { ...DEFAULT_APP_SETTINGS, ankiDeckTitle: 'Deck\r\nName' },
        connections: {
          ...DEFAULT_CONNECTION_STATE,
          ankiConnectConnected: true,
        },
      });

      expect(result.updatedCount).toBe(1);
      expect(ankiRepo.findCards).toHaveBeenCalledWith(
        'nid:12 -deck:"Spanish [Deck Name]"',
        'http://127.0.0.1:8765',
      );
      expect(ankiRepo.findNotes).toHaveBeenCalledWith(
        'deck:"Spanish [Deck Name]" Front:"line1 line2 line3"',
        'http://127.0.0.1:8765',
      );
    });

    it('preserves knownDuolingoKeys and duo sheet rows with warning when duolingoCheckSkipped is true and lexemes are empty', async () => {
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['여우'],
          syncedNoteHashes: {},
          syncedNoteIds: {},
        },
      });
      const { repo: sheetsRepo, state } = createMockSheetsRepo([
        { word: '여우', translation: 'fox', romanization: 'yeou', tags: 'duo, animals' },
      ]);
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [],
        duolingoCheckSkipped: true,
        settings: DEFAULT_APP_SETTINGS,
        connections: {
          ...baseConnections,
          ankiConnectConnected: false,
        },
      });

      expect(result.duolingoNewWordsCount).toBe(0);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('logged out');
      expect(state.rows).toHaveLength(1);
      expect(state.rows[0]!.word).toBe('여우');

      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.knownDuolingoKeys).toEqual(['여우']);
    });

    it('includes duolingoSkipReason in warning when provided', async () => {
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['여우'],
          syncedNoteHashes: {},
          syncedNoteIds: {},
        },
      });
      const { repo: sheetsRepo } = createMockSheetsRepo([
        { word: '여우', translation: 'fox', romanization: 'yeou', tags: 'duo' },
      ]);
      const syncService = new SyncService({
        storageRepo,
        sheetsRepo,
        ankiRepo: createMockAnkiRepo(),
      });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [],
        duolingoCheckSkipped: true,
        duolingoSkipReason: 'Duolingo session unauthorized (HTTP 403).',
        settings: DEFAULT_APP_SETTINGS,
        connections: {
          ...baseConnections,
          ankiConnectConnected: false,
        },
      });

      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('HTTP 403');
    });

    it('counts duplicate Anki note with identical fields and tags as unchanged without rewriting and caches noteId', async () => {
      const storageRepo = createMemoryStorageRepo();
      const ankiRepo = createMockAnkiRepo();
      const existingEntry = {
        id: '하얀색',
        word: '하얀색',
        translation: 'white',
        romanization: 'hayansaek',
        romanizationCustomized: false,
        tags: ['duo'],
        source: 'duolingo' as const,
        contentHash: '',
      };
      const card = buildAnkiCardContent(existingEntry);
      ankiRepo.addNotes = vi.fn().mockResolvedValue([null]);
      ankiRepo.findNotes = vi.fn().mockResolvedValue([501]);
      ankiRepo.notesInfo = vi.fn().mockResolvedValue([
        {
          noteId: 501,
          modelName: ANKI_MODEL_NAME,
          fields: {
            Front: { value: card.front },
            Back: { value: card.back },
          },
          tags: [...card.tags],
        },
      ]);

      const syncService = new SyncService({
        storageRepo,
        sheetsRepo: createMockSheetsRepo([]).repo,
        ankiRepo,
      });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' },
        ],
        settings: { ...DEFAULT_APP_SETTINGS, disableRomanization: false },
        connections: { ...baseConnections, googleSheetsConnected: false },
      });

      expect(result.addedCount).toBe(0);
      expect(result.updatedCount).toBe(0);
      expect(result.unchangedCount).toBe(1);
      expect(result.warnings).toEqual([]);
      expect(ankiRepo.updateNoteFields).not.toHaveBeenCalled();
      expect(ankiRepo.updateNoteTags).not.toHaveBeenCalled();

      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.syncedNoteIds['하얀색']).toBe(501);
    });

    it('clears stale Google token and rethrows GoogleAuthError(401)', async () => {
      const storageRepo = createMemoryStorageRepo({
        duovocab_connections: {
          ...baseConnections,
          googleSheetsConnected: true,
          googleAccessToken: 'expired-token',
        },
      });
      const { repo: sheetsRepo } = createMockSheetsRepo();
      (sheetsRepo.ensureCourseSheetTab as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new GoogleAuthError(401, 'Token expired'),
      );
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      await expect(
        syncService.sync({
          courseKey: 'en->ko',
          learningLanguage: 'ko',
          duolingoLexemes: [
            { word: '여우', translation: 'fox', learningLanguage: 'ko', fromLanguage: 'en' },
          ],
          settings: DEFAULT_APP_SETTINGS,
          connections: baseConnections,
        }),
      ).rejects.toThrowError(GoogleAuthError);

      const updatedConnections = await storageRepo.getConnectionState();
      expect(updatedConnections.googleSheetsConnected).toBe(false);
      expect(updatedConnections.googleAccessToken).toBeUndefined();
      expect(ankiRepo.addNotes).not.toHaveBeenCalled();
    });

    it('respects includeNonDuolingoWords=false during full sync', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo } = createMockSheetsRepo([
        { word: '커피', translation: 'coffee', romanization: 'keopi', tags: 'cafe' },
      ]);
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '물', translation: 'water', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: { ...DEFAULT_APP_SETTINGS, includeNonDuolingoWords: false },
        connections: baseConnections,
      });

      expect(result.addedCount).toBe(1);
      expect(ankiRepo.addNotes).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            fields: expect.objectContaining({ Front: 'water' }),
            tags: ['duo'],
          }),
        ],
        'http://127.0.0.1:8765',
      );
    });

    it('preserves previously synced duo rows with warning when Duolingo unexpectedly returns 0 lexemes', async () => {
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['여우', '사과'],
          syncedNoteHashes: {},
          syncedNoteIds: {},
        },
      });
      const { repo: sheetsRepo, state } = createMockSheetsRepo([
        { word: '여우', translation: 'fox', romanization: 'yeou', tags: 'duo' },
        { word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo' },
      ]);
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [],
        duolingoCheckSkipped: false,
        settings: DEFAULT_APP_SETTINGS,
        connections: {
          ...baseConnections,
          ankiConnectConnected: false,
        },
      });

      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('0 learned words');
      expect(state.rows.map((r) => r.word)).toEqual(['여우', '사과']);

      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.knownDuolingoKeys).toEqual(['여우', '사과']);
    });

    it('omits Romanization column in Sheets for Roman-script courses (e.g. German)', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo, state } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      await syncService.sync({
        courseKey: 'en->de',
        learningLanguage: 'de',
        duolingoLexemes: [
          { word: 'Apfel', translation: 'apple', learningLanguage: 'de', fromLanguage: 'en' },
        ],
        settings: { ...DEFAULT_APP_SETTINGS, disableRomanization: false },
        connections: { ...baseConnections, ankiConnectConnected: false },
      });

      expect(state.writtenCalls).toHaveLength(1);
      expect(state.writtenCalls[0]!.includeRomanizationColumn).toBe(false);
    });

    it('calls deleteUnusedDefaultSheet1 on first sync and ignores deletion failures gracefully', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo } = createMockSheetsRepo();
      (sheetsRepo.deleteUnusedDefaultSheet1 as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('Sheet1 protected'),
      );
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '물', translation: 'water', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...baseConnections, ankiConnectConnected: false },
      });

      expect(sheetsRepo.deleteUnusedDefaultSheet1).toHaveBeenCalledWith('valid-token', 'sheet-1');
      expect(result.sheetSynced).toBe(true);
      expect(result.warnings.some((w) => w.includes('Sheet1'))).toBe(true);
    });

    it('prevents duplicate inserts by checking existing notes in target deck before addNotes even when cache is empty', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo({
        findNotes: vi.fn(async (query: string) =>
          query === 'deck:"Korean [Duovocab]"' ? [901] : [],
        ),
        notesInfo: vi.fn(async () => [
          {
            noteId: 901,
            modelName: ANKI_MODEL_NAME,
            fields: {
              Front: { value: 'apple' },
              Back: { value: '<div class="duovocab-word">사과</div>\n<summary style="font-size: 0.8em;">sagwa</summary>' },
            },
            tags: ['duo'],
          },
        ]),
      });
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '사과', translation: 'apple', learningLanguage: 'ko', fromLanguage: 'en' },
          { word: '물', translation: 'water', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...baseConnections, googleSheetsConnected: false },
      });

      expect(result.unchangedCount).toBe(1);
      expect(result.addedCount).toBe(1);
      expect(result.updatedCount).toBe(0);
      expect(ankiRepo.addNotes).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            deckName: 'Korean [Duovocab]',
            fields: expect.objectContaining({ Front: 'water' }),
          }),
        ],
        'http://127.0.0.1:8765',
      );
      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.syncedNoteIds['사과']).toBe(901);
      expect(savedCache.syncedNoteIds['물']).toBe(501);
    });

    it('keeps words from different languages isolated in separate Duovocab (CODE) decks', async () => {
      const storageRepo = createMemoryStorageRepo();
      const { repo: sheetsRepo } = createMockSheetsRepo();
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });

      await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '사과', translation: 'apple', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...baseConnections, googleSheetsConnected: false },
      });
      await syncService.sync({
        courseKey: 'en->de',
        learningLanguage: 'de',
        duolingoLexemes: [
          { word: 'Apfel', translation: 'apple', learningLanguage: 'de', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...baseConnections, googleSheetsConnected: false },
      });

      expect(ankiRepo.ensureDeck).toHaveBeenNthCalledWith(1, 'Korean [Duovocab]', 'http://127.0.0.1:8765');
      expect(ankiRepo.ensureDeck).toHaveBeenNthCalledWith(2, 'German [Duovocab]', 'http://127.0.0.1:8765');
    });

    it('re-adds cached unchanged words when the target Anki deck is empty or notes were deleted', async () => {
      const rom = formatVocabRomanization('하얀색', DEFAULT_APP_SETTINGS, 'ko');
      const entry = makeVocabEntry({
        word: '하얀색',
        translation: 'white',
        romanization: rom,
        tags: ['duo'],
        source: 'duolingo',
      });
      const storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['하얀색'],
          syncedNoteHashes: { 하얀색: entry.contentHash },
          syncedNoteIds: { 하얀색: 7001 },
        },
      });
      const ankiRepo = createMockAnkiRepo({
        findNotes: vi.fn(async () => []),
        findCards: vi.fn(async () => []),
        addNotes: vi.fn(async () => [8001]),
      });
      const syncService = new SyncService({
        storageRepo,
        sheetsRepo: createMockSheetsRepo([]).repo,
        ankiRepo,
      });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '하얀색', translation: 'white', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...baseConnections, googleSheetsConnected: false },
      });

      expect(result.addedCount).toBe(1);
      expect(result.unchangedCount).toBe(0);
      expect(ankiRepo.addNotes).toHaveBeenCalledOnce();
      const savedCache = await storageRepo.getCourseSyncCache('en->ko');
      expect(savedCache.syncedNoteIds['하얀색']).toBe(8001);
    });

    it('passes deck-scoped allowDuplicate options so synonyms and cross-language translations are both added', async () => {
      const storageRepo = createMemoryStorageRepo();
      const ankiRepo = createMockAnkiRepo();
      const syncService = new SyncService({
        storageRepo,
        sheetsRepo: createMockSheetsRepo([]).repo,
        ankiRepo,
      });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '이에요', translation: 'is, am, are', learningLanguage: 'ko', fromLanguage: 'en' },
          { word: '예요', translation: 'is, am, are', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...baseConnections, googleSheetsConnected: false },
      });

      expect(result.addedCount).toBe(2);
      expect(ankiRepo.addNotes).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            deckName: 'Korean [Duovocab]',
            fields: expect.objectContaining({ Front: 'is, am, are' }),
            options: { allowDuplicate: true, duplicateScope: 'deck' },
          }),
          expect.objectContaining({
            deckName: 'Korean [Duovocab]',
            fields: expect.objectContaining({ Front: 'is, am, are' }),
            options: { allowDuplicate: true, duplicateScope: 'deck' },
          }),
        ],
        'http://127.0.0.1:8765',
      );
    });

    it('never overwrites a different word note in another deck during duplicate recovery', async () => {
      const storageRepo = createMemoryStorageRepo();
      const ankiRepo = createMockAnkiRepo({
        addNotes: vi.fn(async () => [null]),
        findNotes: vi.fn(async (query: string) =>
          query === 'Front:"white"' ? [4242] : [],
        ),
        notesInfo: vi.fn(async () => [
          {
            noteId: 4242,
            modelName: ANKI_MODEL_NAME,
            fields: {
              Front: { value: 'white' },
              Back: { value: '<div class="duovocab-word">weiß</div>' },
            },
            tags: ['duo'],
          },
        ]),
      });
      const syncService = new SyncService({
        storageRepo,
        sheetsRepo: createMockSheetsRepo([]).repo,
        ankiRepo,
      });

      const result = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '하얀색', translation: 'white', learningLanguage: 'ko', fromLanguage: 'en' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...baseConnections, googleSheetsConnected: false },
      });

      expect(ankiRepo.updateNoteFields).not.toHaveBeenCalled();
      expect(ankiRepo.updateNoteTags).not.toHaveBeenCalled();
      expect(result.updatedCount).toBe(0);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('하얀색');
    });
  });
});
