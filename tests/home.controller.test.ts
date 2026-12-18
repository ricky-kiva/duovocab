// @vitest-environment jsdom
import JSZip from 'jszip';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import {
  downloadBlob,
  HomeController,
  type HomeControllerOptions,
} from '../src/controllers/home.controller';
import type { ControllerContext } from '../src/controllers/types';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  type AppSettings,
  type ConnectionState,
} from '../src/models/settings';
import type {
  BackgroundGoogleAuthResponse,
  BackgroundRequest,
  OperationStatus,
  SyncResult,
} from '../src/models/sync';
import type { DuolingoCourse, DuolingoLexeme } from '../src/models/vocab';
import type { AnkiRepository } from '../src/repositories/anki.repo';
import type {
  DuolingoAuthResponse,
  DuolingoLexemesResponse,
  DuolingoRepository,
} from '../src/repositories/duolingo.repo';
import {
  GoogleAuthError,
  type SheetMetadata,
  type SheetRowData,
  type SheetsRepository,
} from '../src/repositories/sheets.repo';
import { StorageRepository, type StorageBackend } from '../src/repositories/storage.repo';
import type { ExportResult } from '../src/services/export.service';
import type { SyncService } from '../src/services/sync.service';
import { createHomeView } from '../src/ui/views/home.view';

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
  xp: 500,
};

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

interface TestHarnessOptions {
  readonly settings?: Partial<AppSettings>;
  readonly connections?: Partial<ConnectionState>;
  readonly authResponse?: DuolingoAuthResponse;
  readonly lexemesResponse?: DuolingoLexemesResponse;
  readonly googleAuthResponse?: BackgroundGoogleAuthResponse;
  readonly sheetRows?: readonly SheetRowData[];
  readonly ankiVersion?: number | null;
  readonly syncResult?: SyncResult;
  readonly userAgent?: string;
  readonly now?: () => number;
  readonly googleClientIdFallback?: string;
}

async function createTestHarness(opts: TestHarnessOptions = {}) {
  const storageRepo = createMemoryStorageRepo();
  if (opts.settings) {
    await storageRepo.saveSettings(opts.settings);
  }
  if (opts.connections) {
    await storageRepo.saveConnectionState(opts.connections);
  }

  const loadingHistory: OperationStatus[] = [];
  const connectionChanges: ConnectionState[] = [];
  const courseChanges: Array<DuolingoCourse | null> = [];
  const downloadedFiles: ExportResult[] = [];
  const backgroundRequests: BackgroundRequest[] = [];

  const authResponse: DuolingoAuthResponse = opts.authResponse ?? {
    authenticated: true,
    userId: 'user-1',
    username: 'learner',
    courses: [KOREAN_COURSE, SPANISH_COURSE],
  };

  const lexemesResponse: DuolingoLexemesResponse = opts.lexemesResponse ?? {
    ok: true,
    source: 'api',
    lexemes: [
      {
        word: '사랑',
        translation: 'love',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      {
        word: '친구',
        translation: 'friend',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
    ],
  };

  const googleAuthResponse: BackgroundGoogleAuthResponse = opts.googleAuthResponse ?? {
    ok: true,
    accessToken: 'google-token-123',
    expiresAt: 2_000_000,
  };

  const sendBackgroundMock = vi.fn(async (req: BackgroundRequest): Promise<unknown> => {
    backgroundRequests.push(req);
    if (req.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
      return authResponse;
    }
    if (req.type === 'DUOVOCAB_FETCH_DUOLINGO') {
      return lexemesResponse;
    }
    return googleAuthResponse;
  });

  const sendBackgroundMessage = <T>(req: BackgroundRequest): Promise<T> =>
    sendBackgroundMock(req) as Promise<T>;

  const sheetMeta: SheetMetadata = {
    spreadsheetId: 'sheet-id-1',
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-id-1',
    sheetId: 77,
    sheetTitle: 'en->ko',
  };

  const sheetsRepo: SheetsRepository = {
    ensureDuovocabSpreadsheet: vi.fn(async (_token, courseKey) => ({
      ...sheetMeta,
      sheetTitle: courseKey,
    })),
    ensureCourseSheetTab: vi.fn(async (_token, spreadsheetId, spreadsheetUrl, courseKey) => ({
      spreadsheetId,
      spreadsheetUrl: spreadsheetUrl || sheetMeta.spreadsheetUrl,
      sheetId: sheetMeta.sheetId,
      sheetTitle: courseKey,
    })),
    readAllRows: vi.fn(async () => ({
      includeRomanizationHeader: true,
      rows: opts.sheetRows ?? [],
    })),
    writeSanitizedSheet: vi.fn(async () => undefined),
  };

  const ankiRepo: AnkiRepository = {
    checkConnection: vi.fn(async () => (opts.ankiVersion !== undefined ? opts.ankiVersion : 6)),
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

  const duolingoRepo: DuolingoRepository = {
    checkAuthAndCourses: vi.fn(async () => authResponse),
    fetchLearnedLexemes: vi.fn(async () => lexemesResponse),
  };

  const syncService = {
    sync: vi.fn(
      async (): Promise<SyncResult> =>
        opts.syncResult ?? {
          addedCount: 2,
          updatedCount: 0,
          unchangedCount: 0,
          duolingoNewWordsCount: 2,
          sheetSynced: false,
          ankiSynced: true,
          warnings: [],
        },
    ),
  } as unknown as SyncService;

  const ctx: ControllerContext = {
    storageRepo,
    duolingoRepo,
    sheetsRepo,
    ankiRepo,
    syncService,
    sendBackgroundMessage,
    onLoadingChange: (status) => {
      loadingHistory.push(status);
    },
    onConnectionsChanged: (connections) => {
      connectionChanges.push(connections);
    },
    onCourseChanged: (course) => {
      courseChanges.push(course);
    },
  };

  const controllerOpts: HomeControllerOptions = {
    userAgent: opts.userAgent ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0',
    downloader: (result) => {
      downloadedFiles.push(result);
    },
    now: opts.now ?? (() => 1_000_000),
    googleClientIdFallback: opts.googleClientIdFallback ?? '',
  };

  return {
    ctx,
    storageRepo,
    sheetsRepo,
    ankiRepo,
    duolingoRepo,
    syncService,
    sendBackgroundMock,
    sendBackgroundMessage,
    controllerOpts,
    loadingHistory,
    connectionChanges,
    courseChanges,
    downloadedFiles,
    backgroundRequests,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('HomeController & HomeView', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('init() loads Language Chooser when authenticated without opening any duolingo.com tab', async () => {
    const tabsCreateSpy = vi.fn();
    (globalThis as unknown as { chrome?: unknown }).chrome = {
      tabs: { create: tabsCreateSpy },
    };

    try {
      const h = await createTestHarness({
        settings: { selectedCourseId: SPANISH_COURSE.id },
      });
      const container = document.createElement('div');
      document.body.appendChild(container);

      const view = createHomeView(h.ctx, h.controllerOpts);
      view.mount(container);
      await flushMicrotasks();

      expect(tabsCreateSpy).not.toHaveBeenCalled();
      expect(h.backgroundRequests[0]).toEqual({ type: 'DUOVOCAB_CHECK_DUOLINGO_AUTH' });

      const chooser = container.querySelector('#language-chooser') as HTMLElement;
      const loggedOutBanner = container.querySelector('#logged-out-banner') as HTMLElement;
      expect(chooser.hidden).toBe(false);
      expect(loggedOutBanner.hidden).toBe(true);

      const chips = Array.from(chooser.querySelectorAll('.language-chip')) as HTMLButtonElement[];
      expect(chips).toHaveLength(2);
      expect(chips[0]?.textContent).toBe('Korean (ko)');
      expect(chips[1]?.textContent).toBe('Spanish (es)');
      expect(chips[1]?.classList.contains('language-chip-active')).toBe(true);
      expect(h.courseChanges.at(-1)).toEqual(SPANISH_COURSE);

      view.unmount();
    } finally {
      delete (globalThis as unknown as { chrome?: unknown }).chrome;
    }
  });

  it('init() shows #logged-out-banner and hides #language-chooser when unauthenticated or message rejects', async () => {
    const h = await createTestHarness({
      authResponse: {
        authenticated: false,
        reason: 'logged_out',
        message: 'Logged out',
      },
    });
    h.sendBackgroundMock.mockRejectedValueOnce(new Error('Background unavailable'));

    const container = document.createElement('div');
    const view = createHomeView(h.ctx, h.controllerOpts);
    view.mount(container);
    await flushMicrotasks();

    const chooser = container.querySelector('#language-chooser') as HTMLElement;
    const loggedOutBanner = container.querySelector('#logged-out-banner') as HTMLElement;
    expect(chooser.hidden).toBe(true);
    expect(loggedOutBanner.hidden).toBe(false);
    expect(loggedOutBanner.textContent).toContain('duolingo.com');
    expect(view.controller.getState().authenticated).toBe(false);
    expect(h.courseChanges.at(-1)).toBeNull();

    view.unmount();
  });

  it('selectCourse() persists selected course fields to storageRepo and calls onCourseChanged', async () => {
    const h = await createTestHarness();
    const container = document.createElement('div');
    const view = createHomeView(h.ctx, h.controllerOpts);
    view.mount(container);
    await flushMicrotasks();

    const chips = Array.from(container.querySelectorAll('.language-chip')) as HTMLButtonElement[];
    chips[1]?.click();
    await flushMicrotasks();

    const saved = await h.storageRepo.getSettings();
    expect(saved.selectedCourseId).toBe(SPANISH_COURSE.id);
    expect(saved.selectedFromLanguage).toBe('en');
    expect(saved.selectedLearningLanguage).toBe('es');
    expect(h.courseChanges.at(-1)).toEqual(SPANISH_COURSE);
    expect(
      container.querySelector('[data-course-id="DUOLINGO_ES_EN"]')?.classList.contains('language-chip-active'),
    ).toBe(true);

    view.unmount();
  });

  it('hides #home-connections when hideHomeConnections is true or all services are connected, and renders only disconnected buttons otherwise', async () => {
    // 1. hideHomeConnections = true
    const hiddenHarness = await createTestHarness({
      settings: { hideHomeConnections: true },
    });
    const c1 = document.createElement('div');
    const v1 = createHomeView(hiddenHarness.ctx, hiddenHarness.controllerOpts);
    v1.mount(c1);
    await flushMicrotasks();
    expect((c1.querySelector('#home-connections') as HTMLElement).hidden).toBe(true);
    v1.unmount();

    // 2. Only Google Sheets connected -> only #btn-connect-anki shown
    const partialHarness = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok',
        ankiConnectConnected: false,
      },
    });
    const c2 = document.createElement('div');
    const v2 = createHomeView(partialHarness.ctx, partialHarness.controllerOpts);
    v2.mount(c2);
    await flushMicrotasks();
    const conn2 = c2.querySelector('#home-connections') as HTMLElement;
    expect(conn2.hidden).toBe(false);
    expect(conn2.querySelector('#btn-connect-google')).toBeNull();
    expect(conn2.querySelector('#btn-connect-anki')).not.toBeNull();
    v2.unmount();

    // 3. Both connected -> #home-connections hidden completely
    const fullHarness = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok',
        ankiConnectConnected: true,
      },
    });
    const c3 = document.createElement('div');
    const v3 = createHomeView(fullHarness.ctx, fullHarness.controllerOpts);
    v3.mount(c3);
    await flushMicrotasks();
    expect((c3.querySelector('#home-connections') as HTMLElement).hidden).toBe(true);
    v3.unmount();
  });

  it('shows Firefox Mobile AnkiConnectDroid APK + .apkg notice on Firefox Android, and hides AnkiConnectDroid completely on iOS', async () => {
    // Firefox Mobile (Android)
    const fxMobileHarness = await createTestHarness({
      userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0',
      ankiVersion: null,
    });
    const cMobile = document.createElement('div');
    const vMobile = createHomeView(fxMobileHarness.ctx, fxMobileHarness.controllerOpts);
    vMobile.mount(cMobile);
    await flushMicrotasks();

    const ankiBtn = cMobile.querySelector('#btn-connect-anki') as HTMLButtonElement;
    ankiBtn.click();
    await flushMicrotasks();

    const guideMobile = cMobile.querySelector('#anki-guide') as HTMLElement;
    const fxNotice = cMobile.querySelector('#firefox-mobile-notice') as HTMLElement;
    expect(guideMobile.hidden).toBe(false);
    expect(fxNotice.hidden).toBe(false);
    expect(fxNotice.textContent).toContain('AnkiConnectDroid');
    expect(fxNotice.textContent).toContain('.apkg');
    vMobile.unmount();

    // iOS (Firefox iOS / Safari iOS)
    const iosHarness = await createTestHarness({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 FxiOS/120.0 Mobile/15E148 Safari/605.1.15',
      ankiVersion: null,
    });
    const cIos = document.createElement('div');
    const vIos = createHomeView(iosHarness.ctx, iosHarness.controllerOpts);
    vIos.mount(cIos);
    await flushMicrotasks();

    (cIos.querySelector('#btn-connect-anki') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(cIos.textContent).not.toContain('AnkiConnectDroid');
    expect((cIos.querySelector('#firefox-mobile-notice') as HTMLElement).hidden).toBe(true);
    expect(vIos.controller.getState().error).not.toContain('AnkiConnectDroid');
    vIos.unmount();
  });

  it('hides #home-sync-section when both services are disconnected and shows it when either is connected', async () => {
    const hDisconnected = await createTestHarness({
      connections: DEFAULT_CONNECTION_STATE,
    });
    const c1 = document.createElement('div');
    const v1 = createHomeView(hDisconnected.ctx, hDisconnected.controllerOpts);
    v1.mount(c1);
    await flushMicrotasks();
    expect((c1.querySelector('#home-sync-section') as HTMLElement).hidden).toBe(true);
    v1.unmount();

    const hAnkiOnly = await createTestHarness({
      connections: { ankiConnectConnected: true },
    });
    const c2 = document.createElement('div');
    const v2 = createHomeView(hAnkiOnly.ctx, hAnkiOnly.controllerOpts);
    v2.mount(c2);
    await flushMicrotasks();
    expect((c2.querySelector('#home-sync-section') as HTMLElement).hidden).toBe(false);
    expect(c2.querySelector('#btn-sync')).not.toBeNull();
    v2.unmount();
  });

  it('filters and orders #export-buttons (tsv hidden by default) and toggles #spreadsheet-tags-notice / #toggle-include-non-duo', async () => {
    // Disconnected Google Sheets: default export order [apkg, csv, xlsx] (tsv hidden)
    const hDisconnected = await createTestHarness();
    const c1 = document.createElement('div');
    const v1 = createHomeView(hDisconnected.ctx, hDisconnected.controllerOpts);
    v1.mount(c1);
    await flushMicrotasks();

    const btns1 = Array.from(c1.querySelectorAll('#export-buttons button')) as HTMLButtonElement[];
    expect(btns1.map((b) => b.dataset.format)).toEqual(['apkg', 'csv', 'xlsx']);
    expect((c1.querySelector('#spreadsheet-tags-notice') as HTMLElement).hidden).toBe(false);
    expect((c1.querySelector('#spreadsheet-tags-notice') as HTMLElement).textContent).toBe(
      'Connect Google Spreadsheet to add custom Anki tags.',
    );
    expect((c1.querySelector('#toggle-include-non-duo') as HTMLInputElement).hidden).toBe(true);
    v1.unmount();

    // Connected Google Sheets + custom export order with tsv visible & csv hidden
    const hConnected = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok',
        googleTokenExpiresAt: 2_000_000,
      },
      settings: {
        includeNonDuolingoWords: true,
        exportOptions: [
          { format: 'tsv', visible: true },
          { format: 'xlsx', visible: true },
          { format: 'csv', visible: false },
          { format: 'apkg', visible: true },
        ],
      },
    });
    const c2 = document.createElement('div');
    const v2 = createHomeView(hConnected.ctx, hConnected.controllerOpts);
    v2.mount(c2);
    await flushMicrotasks();

    const btns2 = Array.from(c2.querySelectorAll('#export-buttons button')) as HTMLButtonElement[];
    expect(btns2.map((b) => b.dataset.format)).toEqual(['tsv', 'xlsx', 'apkg']);
    expect((c2.querySelector('#spreadsheet-tags-notice') as HTMLElement).hidden).toBe(true);

    const toggle = c2.querySelector('#toggle-include-non-duo') as HTMLInputElement;
    expect(toggle.hidden).toBe(false);
    expect(toggle.checked).toBe(true);

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    expect((await hConnected.storageRepo.getSettings()).includeNonDuolingoWords).toBe(false);
    v2.unmount();
  });

  it('connectGoogle() requires Google Client ID, performs OAuth + sheet setup, and updates connections & loading state', async () => {
    // Missing client ID
    const hMissing = await createTestHarness({
      settings: { googleClientId: '' },
      googleClientIdFallback: '',
    });
    const ctrlMissing = new HomeController(hMissing.ctx, hMissing.controllerOpts);
    await ctrlMissing.init();
    const okMissing = await ctrlMissing.connectGoogle();
    expect(okMissing).toBe(false);
    expect(ctrlMissing.getState().error).toContain('Settings');
    expect(hMissing.sendBackgroundMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'DUOVOCAB_GOOGLE_AUTH' }),
    );

    // Valid client ID
    const hValid = await createTestHarness({
      settings: { googleClientId: 'client-id-abc.apps.googleusercontent.com' },
    });
    const ctrlValid = new HomeController(hValid.ctx, hValid.controllerOpts);
    await ctrlValid.init();
    const okValid = await ctrlValid.connectGoogle();

    expect(okValid).toBe(true);
    expect(hValid.sendBackgroundMock).toHaveBeenCalledWith({
      type: 'DUOVOCAB_GOOGLE_AUTH',
      interactive: true,
      clientId: 'client-id-abc.apps.googleusercontent.com',
    });
    expect(hValid.sheetsRepo.ensureDuovocabSpreadsheet).toHaveBeenCalledWith(
      'google-token-123',
      'en->ko',
    );
    const savedConn = await hValid.storageRepo.getConnectionState();
    expect(savedConn.googleSheetsConnected).toBe(true);
    expect(savedConn.googleSpreadsheetId).toBe('sheet-id-1');
    expect(savedConn.googleSheetTabs).toEqual({ 'en->ko': 77 });
    expect(hValid.connectionChanges.at(-1)?.googleSheetsConnected).toBe(true);
    expect(hValid.loadingHistory.some((s) => s.loading === true)).toBe(true);
    expect(hValid.loadingHistory.at(-1)?.loading).toBe(false);
  });

  it('checkAnki() persists connection on success and surfaces guide error when unreachable', async () => {
    const hOk = await createTestHarness({ ankiVersion: 6 });
    const ctrlOk = new HomeController(hOk.ctx, hOk.controllerOpts);
    await ctrlOk.init();
    expect(await ctrlOk.checkAnki()).toBe(true);
    expect((await hOk.storageRepo.getConnectionState()).ankiConnectConnected).toBe(true);
    expect(hOk.connectionChanges.at(-1)?.ankiConnectConnected).toBe(true);

    const hFail = await createTestHarness({ ankiVersion: null });
    const ctrlFail = new HomeController(hFail.ctx, hFail.controllerOpts);
    await ctrlFail.init();
    expect(await ctrlFail.checkAnki()).toBe(false);
    expect(ctrlFail.getState().showAnkiGuide).toBe(true);
    expect(ctrlFail.getState().error).toContain('2055492159');
    expect(hFail.loadingHistory.at(-1)?.loading).toBe(false);
  });

  it('sync() refreshes expired Google token silently and clears token on GoogleAuthError(401)', async () => {
    // 1. Expired token -> silent refresh succeeds before syncService.sync
    const hExpired = await createTestHarness({
      settings: { googleClientId: 'cid-1' },
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'old-token',
        googleTokenExpiresAt: 1_030_000, // within 60s buffer of now=1_000_000
      },
      googleAuthResponse: {
        ok: true,
        accessToken: 'fresh-token',
        expiresAt: 5_000_000,
      },
      now: () => 1_000_000,
    });

    const ctrlExpired = new HomeController(hExpired.ctx, hExpired.controllerOpts);
    await ctrlExpired.init();
    const synced = await ctrlExpired.sync();

    expect(synced).toBe(true);
    expect(hExpired.sendBackgroundMock).toHaveBeenCalledWith({
      type: 'DUOVOCAB_GOOGLE_AUTH',
      interactive: false,
      clientId: 'cid-1',
    });
    expect(hExpired.syncService.sync).toHaveBeenCalledWith(
      expect.objectContaining({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        connections: expect.objectContaining({
          googleAccessToken: 'fresh-token',
        }),
      }),
    );

    // 2. GoogleAuthError(401) from syncService -> clears stale token and prompts reconnect
    const h401 = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'valid-looking-token',
        googleTokenExpiresAt: 5_000_000,
      },
      now: () => 1_000_000,
    });
    vi.mocked(h401.syncService.sync).mockRejectedValueOnce(
      new GoogleAuthError(401, 'Unauthorized'),
    );

    const ctrl401 = new HomeController(h401.ctx, h401.controllerOpts);
    await ctrl401.init();
    const ok401 = await ctrl401.sync();

    expect(ok401).toBe(false);
    const connAfter = await h401.storageRepo.getConnectionState();
    expect(connAfter.googleSheetsConnected).toBe(false);
    expect(connAfter.googleAccessToken).toBeUndefined();
    expect(ctrl401.getState().error).toContain('Unauthorized');
  });

  it('exportFormat() uses Duolingo-only entries with ["duo"] when Sheets is disconnected, and merges custom tags / romanization / includeNonDuolingoWords when Sheets is connected', async () => {
    const lexemes: readonly DuolingoLexeme[] = [
      {
        word: '사랑',
        translation: 'love',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
    ];

    // 1. Disconnected Sheets -> Duolingo-only CSV & APKG
    const hDuoOnly = await createTestHarness({
      lexemesResponse: { ok: true, source: 'api', lexemes },
      settings: {
        ...DEFAULT_APP_SETTINGS,
        ankiDeckTitle: 'MyKorean',
        simplifyRomanization: false,
        disableRomanization: false,
      },
    });
    const ctrlDuo = new HomeController(hDuoOnly.ctx, hDuoOnly.controllerOpts);
    await ctrlDuo.init();

    const csvRes = await ctrlDuo.exportFormat('csv');
    expect(csvRes?.filename).toBe('MyKorean.csv');
    const csvText = new TextDecoder().decode(csvRes!.data);
    expect(csvText).toContain('사랑,love,sarang,duo');
    expect(hDuoOnly.downloadedFiles).toHaveLength(1);

    const apkgRes = await ctrlDuo.exportFormat('apkg');
    expect(apkgRes?.filename).toBe('MyKorean.apkg');
    const zip = await JSZip.loadAsync(apkgRes!.data);
    expect(zip.file('collection.anki2')).not.toBeNull();

    // 2. Connected Sheets -> merged with custom tags, custom romanization, and includeNonDuolingoWords
    const sheetRows: SheetRowData[] = [
      {
        word: '사랑',
        translation: 'love',
        romanization: 'custom-sa-rang',
        tags: 'duo, favorites',
      },
      {
        word: '책',
        translation: 'book',
        romanization: 'chaek-custom',
        tags: 'manual-tag',
      },
    ];

    const hWithSheets = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok-ok',
        googleTokenExpiresAt: 5_000_000,
        googleSpreadsheetId: 'sheet-id-1',
      },
      lexemesResponse: { ok: true, source: 'api', lexemes },
      sheetRows,
      settings: {
        includeNonDuolingoWords: true,
        ankiDeckTitle: 'MergedDeck',
      },
      now: () => 1_000_000,
    });
    const ctrlSheets = new HomeController(hWithSheets.ctx, hWithSheets.controllerOpts);
    await ctrlSheets.init();

    const xlsxWithManual = await ctrlSheets.exportFormat('xlsx');
    const wb1 = XLSX.read(xlsxWithManual!.data, { type: 'array' });
    const rows1 = XLSX.utils.sheet_to_json<string[]>(wb1.Sheets[wb1.SheetNames[0]!]!, { header: 1 });
    expect(rows1).toEqual([
      ['Word', 'Translation', 'Romanization', 'Tags'],
      ['사랑', 'love', 'custom-sa-rang', 'duo, favorites'],
      ['책', 'book', 'chaek-custom', 'manual-tag'],
    ]);

    // Toggle includeNonDuolingoWords = false -> manual word '책' excluded from TSV export
    await ctrlSheets.toggleIncludeNonDuolingo(false);
    const tsvWithoutManual = await ctrlSheets.exportFormat('tsv');
    const tsvText = new TextDecoder().decode(tsvWithoutManual!.data);
    expect(tsvText).toContain('사랑\tlove\tcustom-sa-rang\tduo, favorites');
    expect(tsvText).not.toContain('책');
  });

  it('downloadBlob() supports default anchor download when URL.createObjectURL is present and escapes XSS course titles', async () => {
    const createObjectURL = vi.fn(() => 'blob:duovocab-test');
    const revokeObjectURL = vi.fn();
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    try {
      downloadBlob({
        filename: 'test.csv',
        mimeType: 'text/csv',
        data: new TextEncoder().encode('Word,Translation,Tags\n'),
      });
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:duovocab-test');
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }

    // XSS safety in Language Chooser
    const hXss = await createTestHarness({
      authResponse: {
        authenticated: true,
        userId: 'u1',
        courses: [
          {
            id: 'XSS_1',
            title: '<img src=x onerror=alert(1)>',
            fromLanguage: 'en',
            learningLanguage: 'ko',
          },
        ],
      },
    });
    const container = document.createElement('div');
    const view = createHomeView(hXss.ctx, hXss.controllerOpts);
    view.mount(container);
    await flushMicrotasks();

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.language-chip')?.textContent).toBe(
      '<img src=x onerror=alert(1)> (ko)',
    );
    view.unmount();
  });

  it('prevents pre-init() flash in HomeView and clears stale syncStatusMessage, warnings, and ankiStatusMessage on init() revisit', async () => {
    let resolveAuth!: (res: DuolingoAuthResponse) => void;
    const deferredAuth = new Promise<DuolingoAuthResponse>((resolve) => {
      resolveAuth = resolve;
    });

    const h = await createTestHarness({
      settings: { hideHomeConnections: true },
      syncResult: {
        addedCount: 1,
        updatedCount: 0,
        unchangedCount: 0,
        duolingoNewWordsCount: 1,
        sheetSynced: false,
        ankiSynced: true,
        warnings: ['Sample sync warning'],
      },
      connections: {
        ankiConnectConnected: true,
      },
    });
    h.sendBackgroundMock.mockImplementationOnce(async () => deferredAuth);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = createHomeView(h.ctx, h.controllerOpts);
    view.mount(container);

    // Before init() resolves, initialized is false and default sections must stay hidden (no flash)
    expect(view.controller.getState().initialized).toBe(false);
    expect((container.querySelector('#home-connections') as HTMLElement).hidden).toBe(true);
    expect((container.querySelector('#export-buttons') as HTMLElement).closest('section')?.hidden).toBe(
      true,
    );

    resolveAuth({
      authenticated: true,
      userId: 'user-1',
      courses: [KOREAN_COURSE],
    });
    await flushMicrotasks();

    expect(view.controller.getState().initialized).toBe(true);
    expect((container.querySelector('#home-connections') as HTMLElement).hidden).toBe(true);

    // Populate syncStatusMessage, warnings, and ankiStatusMessage, then revisit via init()
    await view.controller.sync();
    expect(view.controller.getState().syncStatusMessage).toContain('Anki: 1 added');
    expect(view.controller.getState().warnings).toEqual(['Sample sync warning']);

    vi.mocked(h.ankiRepo.checkConnection).mockResolvedValueOnce(null);
    await view.controller.checkAnki();
    expect(view.controller.getState().ankiStatusMessage).toContain('2055492159');

    await view.controller.init();
    expect(view.controller.getState().syncStatusMessage).toBeUndefined();
    expect(view.controller.getState().warnings).toEqual([]);
    expect(view.controller.getState().ankiStatusMessage).toBeUndefined();

    view.unmount();
  });

  it('checkAnki() avoids duplicating full setup guide into onLoadingChange when #anki-guide renders ankiStatusMessage', async () => {
    const hVisible = await createTestHarness({
      ankiVersion: null,
      settings: { hideHomeConnections: false },
    });
    const ctrlVisible = new HomeController(hVisible.ctx, hVisible.controllerOpts);
    await ctrlVisible.init();
    await ctrlVisible.checkAnki();

    expect(ctrlVisible.getState().ankiStatusMessage).toContain('2055492159');
    expect(hVisible.loadingHistory.at(-1)).toEqual({
      loading: false,
      error: '',
    });

    const hHidden = await createTestHarness({
      ankiVersion: null,
      settings: { hideHomeConnections: true },
    });
    const ctrlHidden = new HomeController(hHidden.ctx, hHidden.controllerOpts);
    await ctrlHidden.init();
    await ctrlHidden.checkAnki();

    expect(hHidden.loadingHistory.at(-1)?.loading).toBe(false);
    expect(hHidden.loadingHistory.at(-1)?.error).toContain('2055492159');
  });

  it('exportFormat() persists ensureDuovocabSpreadsheet metadata when googleSpreadsheetId was missing', async () => {
    const h = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok-ok',
        googleTokenExpiresAt: 5_000_000,
        googleSpreadsheetId: undefined,
        googleSpreadsheetUrl: undefined,
        googleSheetTabs: undefined,
      },
      now: () => 1_000_000,
    });
    const ctrl = new HomeController(h.ctx, h.controllerOpts);
    await ctrl.init();

    const res = await ctrl.exportFormat('csv');
    expect(res).not.toBeNull();
    expect(h.sheetsRepo.ensureDuovocabSpreadsheet).toHaveBeenCalledWith('tok-ok', 'en->ko');

    const savedConn = await h.storageRepo.getConnectionState();
    expect(savedConn.googleSpreadsheetId).toBe('sheet-id-1');
    expect(savedConn.googleSpreadsheetUrl).toBe('https://docs.google.com/spreadsheets/d/sheet-id-1');
    expect(savedConn.googleSheetTabs).toEqual({ 'en->ko': 77 });
    expect(h.connectionChanges.at(-1)?.googleSpreadsheetId).toBe('sheet-id-1');
  });
});
