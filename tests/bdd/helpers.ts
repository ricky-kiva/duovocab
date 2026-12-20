import { vi } from 'vitest';
import type { AnkiNoteInfo, AnkiNoteInput, AnkiRepository } from '../../src/repositories/anki.repo';
import type {
  SheetMetadata,
  SheetRowData,
  SheetsRepository,
} from '../../src/repositories/sheets.repo';
import { StorageRepository, type StorageBackend } from '../../src/repositories/storage.repo';
import { ANKI_MODEL_NAME } from '../../src/services/anki-card.service';

export const POPUP_HTML_FIXTURE = `
<div id="app" class="app-shell">
  <header class="app-header">
    <div class="brand-row">
      <h1 class="brand-title">Duovocab</h1>
      <div id="global-loading" class="loading-indicator is-hidden" hidden>
        <span id="global-loading-label" class="is-hidden" hidden></span>
      </div>
    </div>
    <div id="global-error" class="banner banner-error is-hidden" role="alert" hidden></div>
    <nav class="tab-bar" role="tablist" aria-label="Duovocab views">
      <button id="tab-home" type="button" role="tab" aria-selected="true" aria-controls="tab-panel">Home</button>
      <button id="tab-spreadsheet" type="button" role="tab" aria-selected="false" aria-controls="tab-panel" hidden class="is-hidden">Sheets</button>
      <button id="tab-settings" type="button" role="tab" aria-selected="false" aria-controls="tab-panel">Settings</button>
    </nav>
  </header>
  <main id="tab-panel" role="tabpanel" aria-labelledby="tab-home"></main>
</div>
`;

export function createMemoryStorageRepo(initial: Record<string, unknown> = {}): StorageRepository {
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

export function createMockSheetsRepo(initialRows: readonly SheetRowData[] = []): {
  readonly repo: SheetsRepository;
  rows: SheetRowData[];
  writeCalls: Array<{
    readonly meta: SheetMetadata;
    readonly rows: readonly SheetRowData[];
    readonly includeRomanizationColumn: boolean;
  }>;
} {
  const state = {
    rows: [...initialRows],
    writeCalls: [] as Array<{
      readonly meta: SheetMetadata;
      readonly rows: readonly SheetRowData[];
      readonly includeRomanizationColumn: boolean;
    }>,
  };

  const repo: SheetsRepository = {
    ensureDuovocabSpreadsheet: vi.fn(async (_token, courseKey) => ({
      spreadsheetId: 'bdd-sheet-1',
      spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/bdd-sheet-1',
      sheetId: 10,
      sheetTitle: courseKey === 'en->ko' ? 'EN -> KO' : 'EN -> DE',
    })),
    ensureCourseSheetTab: vi.fn(async (_token, spreadsheetId, spreadsheetUrl, courseKey) => ({
      spreadsheetId,
      spreadsheetUrl: spreadsheetUrl || 'https://docs.google.com/spreadsheets/d/bdd-sheet-1',
      sheetId: courseKey === 'en->de' ? 11 : 10,
      sheetTitle: courseKey === 'en->de' ? 'EN -> DE' : 'EN -> KO',
    })),
    readAllRows: vi.fn(async () => ({
      includeRomanizationHeader: true,
      rows: state.rows,
    })),
    writeSanitizedSheet: vi.fn(async (_token, meta, rows, options) => {
      state.rows = [...rows];
      state.writeCalls.push({
        meta,
        rows: [...rows],
        includeRomanizationColumn: options.includeRomanizationColumn,
      });
    }),
    deleteUnusedDefaultSheet1: vi.fn(async () => true),
    cleanupDuovocabSheets: vi.fn(async () => []),
  };

  return {
    repo,
    get rows() {
      return state.rows;
    },
    set rows(next: SheetRowData[]) {
      state.rows = next;
    },
    writeCalls: state.writeCalls,
  };
}

export function createMockAnkiRepo(overrides: Partial<AnkiRepository> = {}): {
  readonly repo: AnkiRepository;
  readonly addedNotes: AnkiNoteInput[];
} {
  let nextId = 1000;
  const addedNotes: AnkiNoteInput[] = [];

  const repo: AnkiRepository = {
    checkConnection: vi.fn(async () => 6),
    getDeckNames: vi.fn(async () => ['Default']),
    ensureDeck: vi.fn(async () => 1),
    getModelNames: vi.fn(async () => [ANKI_MODEL_NAME]),
    ensureBasicReversedModel: vi.fn(async () => undefined),
    findNotes: vi.fn(async () => []),
    findCards: vi.fn(async () => []),
    notesInfo: vi.fn(async (): Promise<readonly AnkiNoteInfo[]> => []),
    changeDeck: vi.fn(async () => undefined),
    addNotes: vi.fn(async (notes: readonly AnkiNoteInput[]) => {
      addedNotes.push(...notes);
      return notes.map(() => {
        nextId += 1;
        return nextId;
      });
    }),
    updateNoteFields: vi.fn(async () => undefined),
    updateNoteTags: vi.fn(async () => undefined),
    ...overrides,
  };

  return { repo, addedNotes };
}
