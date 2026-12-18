// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionState } from '../src/models/settings';
import type { BackgroundRequest } from '../src/models/sync';
import type { DuolingoCourse } from '../src/models/vocab';
import type { AnkiRepository } from '../src/repositories/anki.repo';
import type {
  DuolingoAuthResponse,
  DuolingoLexemesResponse,
  DuolingoRepository,
} from '../src/repositories/duolingo.repo';
import type { SheetRowData, SheetsRepository } from '../src/repositories/sheets.repo';
import { StorageRepository, type StorageBackend } from '../src/repositories/storage.repo';
import { SyncService } from '../src/services/sync.service';
import { initPopupShell, type PopupShellHandle } from '../src/ui/popup';

const KOREAN_COURSE: DuolingoCourse = {
  id: 'DUOLINGO_KO_EN',
  title: 'Korean',
  fromLanguage: 'en',
  learningLanguage: 'ko',
  xp: 1200,
};

const SPANISH_COURSE: DuolingoCourse = {
  id: 'DUOLINGO_ES_EN',
  title: 'Spanish',
  fromLanguage: 'en',
  learningLanguage: 'es',
  xp: 600,
};

function loadPopupHtmlIntoDocument(doc: Document): void {
  const htmlPath = resolve(__dirname, '../src/ui/popup.html');
  const rawHtml = readFileSync(htmlPath, 'utf8');
  const bodyMatch = rawHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (!bodyMatch?.[1]) {
    throw new Error('Could not parse <body> from src/ui/popup.html');
  }
  const sanitizedBody = bodyMatch[1].replace(/<script[\s\S]*?<\/script>/gi, '');
  doc.body.innerHTML = sanitizedBody;
}

function createMemoryStorageRepo(initialData: Record<string, unknown> = {}): StorageRepository {
  const store = new Map<string, unknown>(Object.entries(initialData));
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

function createHarness(options: {
  readonly authResponse?: DuolingoAuthResponse;
  readonly rowsByTab?: Readonly<Record<string, readonly SheetRowData[]>>;
  readonly initialConnections?: Partial<ConnectionState>;
} = {}) {
  const storageRepo = createMemoryStorageRepo();
  const authResponse: DuolingoAuthResponse = options.authResponse ?? {
    authenticated: true,
    userId: 'user-1',
    username: 'learner',
    courses: [KOREAN_COURSE, SPANISH_COURSE],
  };

  const duolingoRepo: DuolingoRepository = {
    checkAuthAndCourses: vi.fn(async () => authResponse),
    fetchLearnedLexemes: vi.fn(async (): Promise<DuolingoLexemesResponse> => ({
      ok: true,
      lexemes: [],
      source: 'api',
    })),
  };

  const sheetsRepo: SheetsRepository = {
    ensureDuovocabSpreadsheet: vi.fn(async (_token, courseKey) => ({
      spreadsheetId: 'sheet-1',
      spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
      sheetId: courseKey === 'en->es' ? 2 : 1,
      sheetTitle: courseKey,
    })),
    ensureCourseSheetTab: vi.fn(async (_token, spreadsheetId, spreadsheetUrl, courseKey) => ({
      spreadsheetId,
      spreadsheetUrl: spreadsheetUrl || 'https://docs.google.com/spreadsheets/d/sheet-1',
      sheetId: courseKey === 'en->es' ? 2 : 1,
      sheetTitle: courseKey,
    })),
    readAllRows: vi.fn(async (_token, _spreadsheetId, sheetTitle) => ({
      includeRomanizationHeader: true,
      rows: options.rowsByTab?.[sheetTitle] ?? [
        {
          word: '사랑',
          translation: 'love',
          romanization: 'sarang',
          tags: 'duo',
        },
      ],
    })),
    writeSanitizedSheet: vi.fn(async () => undefined),
  };

  const ankiRepo: AnkiRepository = {
    checkConnection: vi.fn(async () => 6),
    getDeckNames: vi.fn(async () => ['Default', 'Duovocab']),
    ensureDeck: vi.fn(async () => 1),
    getModelNames: vi.fn(async () => ['Basic (and reversed card)']),
    ensureBasicReversedModel: vi.fn(async () => undefined),
    findNotes: vi.fn(async () => []),
    findCards: vi.fn(async () => []),
    notesInfo: vi.fn(async () => []),
    changeDeck: vi.fn(async () => undefined),
    addNotes: vi.fn(async () => []),
    updateNoteFields: vi.fn(async () => undefined),
    updateNoteTags: vi.fn(async () => undefined),
  };

  const syncService = new SyncService({
    storageRepo,
    sheetsRepo,
    ankiRepo,
  });

  const sendBackgroundMessageSpy = vi.fn(async (req: BackgroundRequest): Promise<unknown> => {
    if (req.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
      return authResponse;
    }
    if (req.type === 'DUOVOCAB_FETCH_DUOLINGO') {
      return { ok: true, lexemes: [], source: 'api' };
    }
    return {
      ok: true,
      accessToken: 'google-token-123',
      expiresAt: Date.now() + 3_600_000,
    };
  });

  const sendBackgroundMessage = <T>(req: BackgroundRequest): Promise<T> =>
    sendBackgroundMessageSpy(req) as Promise<T>;

  return {
    storageRepo,
    duolingoRepo,
    sheetsRepo,
    ankiRepo,
    syncService,
    sendBackgroundMessage,
    async applyInitialConnections(): Promise<void> {
      if (options.initialConnections) {
        await storageRepo.saveConnectionState(options.initialConnections);
      }
    },
  };
}

describe('Popup shell integration with real Home, Spreadsheet, and Settings views', () => {
  let activeShell: PopupShellHandle | null = null;

  afterEach(() => {
    activeShell?.destroy();
    activeShell = null;
    document.body.replaceChildren();
  });

  it('mounts real Home view on init with #language-chooser and hides #tab-spreadsheet when disconnected', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness();

    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    expect(activeShell.getActiveTab()).toBe('home');

    const tabSpreadsheet = document.getElementById('tab-spreadsheet') as HTMLButtonElement;
    expect(tabSpreadsheet.hidden).toBe(true);

    await vi.waitFor(() => {
      const chooser = document.getElementById('language-chooser');
      expect(chooser).not.toBeNull();
      expect(chooser?.hidden).toBe(false);
    });

    const loggedOutBanner = document.getElementById('logged-out-banner');
    expect(loggedOutBanner?.hidden).toBe(true);
    expect(document.getElementById('btn-connect-google')).not.toBeNull();
    expect(document.getElementById('btn-connect-anki')).not.toBeNull();
  });

  it('renders #logged-out-banner on Home when Duolingo session is logged out', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness({
      authResponse: {
        authenticated: false,
        reason: 'logged_out',
        message: 'Logged out',
      },
    });

    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    await vi.waitFor(() => {
      const banner = document.getElementById('logged-out-banner');
      expect(banner?.hidden).toBe(false);
    });

    const chooser = document.getElementById('language-chooser');
    expect(chooser?.hidden).toBe(true);
  });

  it('switches to #tab-settings, renders real Settings controls, and reflects updated settings on Home', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness();

    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    await vi.waitFor(() => {
      expect(document.getElementById('language-chooser')?.hidden).toBe(false);
    });

    const tabSettings = document.getElementById('tab-settings') as HTMLButtonElement;
    tabSettings.click();

    expect(activeShell.getActiveTab()).toBe('settings');

    await vi.waitFor(() => {
      expect(document.getElementById('chk-simplify-romanization')).not.toBeNull();
      expect(document.getElementById('input-anki-deck')).not.toBeNull();
      expect(document.getElementById('export-options-list')).not.toBeNull();
      expect(document.getElementById('input-google-client-id')).not.toBeNull();
      expect(document.getElementById('google-redirect-url')).not.toBeNull();
    });

    const chkHideHome = document.getElementById('chk-hide-home-connections') as HTMLInputElement;
    chkHideHome.checked = true;
    chkHideHome.dispatchEvent(new Event('change'));

    await vi.waitFor(async () => {
      const saved = await harness.storageRepo.getSettings();
      expect(saved.hideHomeConnections).toBe(true);
    });

    const tabHome = document.getElementById('tab-home') as HTMLButtonElement;
    tabHome.click();

    await vi.waitFor(() => {
      const homeConnections = document.getElementById('home-connections');
      expect(homeConnections?.hidden).toBe(true);
    });
  });

  it('reveals #tab-spreadsheet when Google Sheets connects, mounts real Spreadsheet view, and hides/returns Home on disconnect', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness({
      rowsByTab: {
        'en->ko': [{ word: '물', translation: 'water', romanization: 'mul', tags: 'duo' }],
        'en->es': [{ word: 'agua', translation: 'water', romanization: '', tags: 'duo' }],
      },
    });

    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    await vi.waitFor(() => {
      expect(document.getElementById('language-chooser')?.hidden).toBe(false);
    });

    // Switch active course to Spanish on Home before opening Spreadsheet
    const spanishChip = document.querySelector(
      'button[data-course-id="DUOLINGO_ES_EN"]',
    ) as HTMLButtonElement | null;
    expect(spanishChip).not.toBeNull();
    spanishChip?.click();

    await vi.waitFor(() => {
      expect(activeShell?.context.getActiveCourse?.()?.id).toBe('DUOLINGO_ES_EN');
    });

    const connectedState: ConnectionState = {
      googleSheetsConnected: true,
      googleAccessToken: 'valid-token',
      googleTokenExpiresAt: Date.now() + 3_600_000,
      googleSpreadsheetId: 'sheet-1',
      googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
      ankiConnectConnected: false,
      ankiConnectUrl: 'http://127.0.0.1:8765',
    };

    await harness.storageRepo.saveConnectionState(connectedState);
    await activeShell.context.onConnectionsChanged(connectedState);

    const tabSpreadsheet = document.getElementById('tab-spreadsheet') as HTMLButtonElement;
    expect(tabSpreadsheet.hidden).toBe(false);

    tabSpreadsheet.click();
    expect(activeShell.getActiveTab()).toBe('spreadsheet');

    await vi.waitFor(() => {
      expect(document.getElementById('btn-sanitize')).not.toBeNull();
      expect(document.getElementById('bulk-tag-form')).not.toBeNull();
      const table = document.getElementById('spreadsheet-table');
      expect(table).not.toBeNull();
      const wordInput = table?.querySelector('input[data-field="word"]') as HTMLInputElement | null;
      expect(wordInput?.value).toBe('agua');
    });

    expect(harness.sheetsRepo.readAllRows).toHaveBeenCalledWith(
      'valid-token',
      'sheet-1',
      'en->es',
    );

    const disconnectedState: ConnectionState = {
      googleSheetsConnected: false,
      ankiConnectConnected: false,
      ankiConnectUrl: 'http://127.0.0.1:8765',
    };

    await harness.storageRepo.clearGoogleConnection();
    await activeShell.context.onConnectionsChanged(disconnectedState);

    expect(tabSpreadsheet.hidden).toBe(true);
    expect(activeShell.getActiveTab()).toBe('home');

    await vi.waitFor(() => {
      expect(document.getElementById('language-chooser')?.hidden).toBe(false);
    });
  });
});
