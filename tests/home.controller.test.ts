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
  DEFAULT_GOOGLE_CLIENT_ID,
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

const FRENCH_COURSE: DuolingoCourse = {
  id: 'DUOLINGO_FR_EN',
  title: 'French',
  fromLanguage: 'en',
  learningLanguage: 'fr',
  xp: 300,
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
  readonly accordionStates?: Readonly<Record<string, boolean>>;
  readonly courses?: readonly DuolingoCourse[];
  readonly authResponse?: DuolingoAuthResponse;
  readonly lexemesResponse?: DuolingoLexemesResponse;
  readonly googleAuthResponse?: BackgroundGoogleAuthResponse;
  readonly sheetRows?: readonly SheetRowData[];
  readonly ankiVersion?: number | null;
  readonly syncResult?: SyncResult;
  readonly userAgent?: string;
  readonly now?: () => number;
}

async function createTestHarness(opts: TestHarnessOptions = {}) {
  const storageRepo = createMemoryStorageRepo();
  if (opts.settings) {
    await storageRepo.saveSettings(opts.settings);
  }
  if (opts.connections) {
    await storageRepo.saveConnectionState(opts.connections);
  }
  if (opts.accordionStates) {
    for (const [id, expanded] of Object.entries(opts.accordionStates)) {
      await storageRepo.setAccordionState(id, expanded);
    }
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
    courses: opts.courses ?? [KOREAN_COURSE, SPANISH_COURSE],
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

  it('init() uses icon-only loading (empty label) and loads Course combobox without opening any duolingo.com tab', async () => {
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
      expect(h.loadingHistory[0]).toMatchObject({ loading: true, label: '' });
      expect(h.loadingHistory.some((s) => s.label === 'Checking Duolingo session...')).toBe(false);

      const chooser = container.querySelector('#language-chooser') as HTMLElement;
      const loggedOutBanner = container.querySelector('#logged-out-banner') as HTMLElement;
      expect(chooser.hidden).toBe(false);
      expect(chooser.dataset.accordionId).toBe('home.course');
      expect(loggedOutBanner.hidden).toBe(true);

      const input = chooser.querySelector('.combobox-input') as HTMLInputElement;
      expect(input.getAttribute('role')).toBe('combobox');
      expect(input.getAttribute('aria-autocomplete')).toBe('list');
      expect(input.getAttribute('aria-expanded')).toBe('false');
      expect(input.value).toBe('Spanish (es)');
      const selectedFlag = chooser.querySelector('.combobox-control svg.course-flag-icon');
      expect(selectedFlag).not.toBeNull();
      expect(selectedFlag?.getAttribute('data-flag-code')).toBe('es');
      expect(selectedFlag?.getAttribute('aria-hidden')).toBe('true');
      expect(h.courseChanges.at(-1)).toEqual(SPANISH_COURSE);

      view.unmount();
    } finally {
      delete (globalThis as unknown as { chrome?: unknown }).chrome;
    }
  });

  it('init() shows exact logged-out message with clickable "log in" link to duolingo.com when unauthenticated or message rejects', async () => {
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
    expect(loggedOutBanner.textContent).toBe(
      'Unable to connect to Duolingo. Check your internet or log in.',
    );

    const link = loggedOutBanner.querySelector('a.inline-action-link') as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.textContent).toBe('log in');
    expect(link.getAttribute('href')).toBe('https://www.duolingo.com/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(view.controller.getState().authenticated).toBe(false);
    expect(h.courseChanges.at(-1)).toBeNull();

    view.unmount();
  });

  it('Course combobox supports browsing all courses, case-insensitive filtering, empty state, keyboard nav, click-outside close, and persists selection', async () => {
    const h = await createTestHarness({
      courses: [KOREAN_COURSE, SPANISH_COURSE, FRENCH_COURSE],
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = createHomeView(h.ctx, h.controllerOpts);
    view.mount(container);
    await flushMicrotasks();

    const input = container.querySelector('.combobox-input') as HTMLInputElement;
    const toggleBtn = container.querySelector('.combobox-toggle') as HTMLButtonElement;
    const listbox = container.querySelector('.combobox-listbox') as HTMLUListElement;

    expect(listbox.getAttribute('role')).toBe('listbox');
    expect(listbox.hidden).toBe(true);
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);

    // Open via focus/click -> shows all 3 courses even though input displays active course
    input.focus();
    await flushMicrotasks();
    expect(listbox.hidden).toBe(false);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const allOptions = Array.from(listbox.querySelectorAll('.combobox-option')) as HTMLElement[];
    expect(allOptions).toHaveLength(3);
    expect(allOptions.map((o) => o.textContent)).toEqual([
      'Korean (ko)',
      'Spanish (es)',
      'French (fr)',
    ]);
    expect(allOptions.map((o) => o.querySelector('svg.course-flag-icon')?.getAttribute('data-flag-code'))).toEqual([
      'ko',
      'es',
      'fr',
    ]);
    // Verify South Korean Taegeukgi colors & no emoji / "KR" text fallback
    const koFlag = allOptions[0]?.querySelector('svg.course-flag-icon') as SVGSVGElement;
    expect(koFlag.innerHTML).toContain('#cd2e3a');
    expect(koFlag.innerHTML).toContain('#0047a0');
    expect(koFlag.querySelectorAll('rect[fill="#111111"]').length).toBeGreaterThanOrEqual(4);
    expect(allOptions[0]?.textContent).not.toContain('🇰🇷');
    expect(allOptions[0]?.textContent).not.toContain('KR');
    expect(allOptions[0]?.classList.contains('is-selected')).toBe(true);
    expect(allOptions[0]?.getAttribute('aria-selected')).toBe('true');

    // Type to filter case-insensitively by language code or title
    input.value = 'FR';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const filtered = Array.from(listbox.querySelectorAll('.combobox-option')) as HTMLElement[];
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.textContent).toBe('French (fr)');
    expect(filtered[0]?.querySelector('svg.course-flag-icon')?.getAttribute('data-flag-code')).toBe('fr');

    // Type to filter by full title cleanly without any emoji prefix
    input.value = 'korean';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const filteredByTitle = Array.from(listbox.querySelectorAll('.combobox-option')) as HTMLElement[];
    expect(filteredByTitle).toHaveLength(1);
    expect(filteredByTitle[0]?.textContent).toBe('Korean (ko)');

    // No matches shows .combobox-empty
    input.value = 'zzz-nope';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(listbox.querySelectorAll('.combobox-option')).toHaveLength(0);
    expect(listbox.querySelector('.combobox-empty')).not.toBeNull();

    // Filter back and select via ArrowDown + Enter
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const afterDown = Array.from(listbox.querySelectorAll('.combobox-option')) as HTMLElement[];
    expect(afterDown[1]?.classList.contains('is-active')).toBe(true);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(
      Array.from(listbox.querySelectorAll('.combobox-option'))[0]?.classList.contains('is-active'),
    ).toBe(true);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();

    expect(listbox.hidden).toBe(true);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.value).toBe('Spanish (es)');
    expect(container.querySelector('.combobox-control svg.course-flag-icon')?.getAttribute('data-flag-code')).toBe('es');
    const saved = await h.storageRepo.getSettings();
    expect(saved.selectedCourseId).toBe(SPANISH_COURSE.id);
    expect(saved.selectedFromLanguage).toBe('en');
    expect(saved.selectedLearningLanguage).toBe('es');
    expect(h.courseChanges.at(-1)).toEqual(SPANISH_COURSE);

    // Toggle button opens list, Escape closes and restores active course label
    toggleBtn.click();
    expect(listbox.hidden).toBe(false);
    input.value = 'kor';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(listbox.hidden).toBe(true);
    expect(input.value).toBe('Spanish (es)');

    // Click outside closes dropdown
    toggleBtn.click();
    expect(listbox.hidden).toBe(false);
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(listbox.hidden).toBe(true);

    // Click option selects French and updates control flag SVG
    toggleBtn.click();
    const frenchOption = Array.from(listbox.querySelectorAll('.combobox-option')).find(
      (o) => (o as HTMLElement).dataset.courseId === FRENCH_COURSE.id,
    ) as HTMLElement;
    frenchOption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushMicrotasks();
    expect(input.value).toBe('French (fr)');
    expect(container.querySelector('.combobox-control svg.course-flag-icon')?.getAttribute('data-flag-code')).toBe('fr');
    expect((await h.storageRepo.getSettings()).selectedCourseId).toBe(FRENCH_COURSE.id);

    view.unmount();
  });

  it('always shows #home-connections when any service is disconnected, uses icon+label buttons without "CONNECT" in 2-col grid, and puts shorter Sheets notice at bottom', async () => {
    // 1. Both disconnected
    const hBothOff = await createTestHarness();
    const c1 = document.createElement('div');
    const v1 = createHomeView(hBothOff.ctx, hBothOff.controllerOpts);
    v1.mount(c1);
    await flushMicrotasks();

    const conn1 = c1.querySelector('#home-connections') as HTMLElement;
    expect(conn1.hidden).toBe(false);
    expect(conn1.dataset.accordionId).toBe('home.connections');

    const grid = conn1.querySelector('.connection-buttons') as HTMLElement;
    expect(grid).not.toBeNull();
    const googleBtn = grid.querySelector('#btn-connect-google') as HTMLButtonElement;
    const ankiBtn = grid.querySelector('#btn-connect-anki') as HTMLButtonElement;
    expect(googleBtn).not.toBeNull();
    expect(ankiBtn).not.toBeNull();
    expect(googleBtn.textContent?.trim()).toBe('Google Sheets');
    expect(ankiBtn.textContent?.trim()).toBe('Anki');
    expect(googleBtn.textContent?.toUpperCase()).not.toContain('CONNECT');
    expect(ankiBtn.textContent?.toUpperCase()).not.toContain('CONNECT');
    expect(googleBtn.querySelector('svg')).not.toBeNull();
    expect(ankiBtn.querySelector('svg')).not.toBeNull();
    expect(googleBtn.getAttribute('aria-label')).toBe('Connect Google Sheets');
    expect(ankiBtn.getAttribute('aria-label')).toBe('Connect Anki');
    expect(googleBtn.getAttribute('title')).toBe('Connect Google Sheets');
    expect(ankiBtn.getAttribute('title')).toBe('Connect Anki');

    const notice = conn1.querySelector('#spreadsheet-tags-notice') as HTMLElement;
    expect(notice).not.toBeNull();
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toBe('Link Google Sheets to assign custom Anki tags');
    // Confirm notice is after .connection-buttons (at bottom of Connections panel)
    expect(Boolean(grid.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
    // Anki guide is NOT shown on initial load
    expect((c1.querySelector('#anki-guide') as HTMLElement).hidden).toBe(true);
    v1.unmount();

    // 2. Only Google Sheets connected -> only #btn-connect-anki shown, notice hidden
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
    expect((conn2.querySelector('#spreadsheet-tags-notice') as HTMLElement).hidden).toBe(true);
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

  it('Anki Setup Guide is hidden until failed click, uses independent accordion, and renders exact platform-specific steps', async () => {
    // 1. Desktop
    const hDesktop = await createTestHarness({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0',
      ankiVersion: null,
    });
    const cDesk = document.createElement('div');
    const vDesk = createHomeView(hDesktop.ctx, hDesktop.controllerOpts);
    vDesk.mount(cDesk);
    await flushMicrotasks();

    const guideDesk = cDesk.querySelector('#anki-guide') as HTMLElement;
    expect(guideDesk.hidden).toBe(true);
    expect(guideDesk.dataset.accordionId).toBe('home.ankiGuide');
    expect(guideDesk.querySelector('.accordion-title')?.textContent).toBe('Anki Setup Guide');

    (cDesk.querySelector('#btn-connect-anki') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(guideDesk.hidden).toBe(false);
    const deskSteps = Array.from(guideDesk.querySelectorAll('ol li')).map((li) => li.textContent);
    expect(deskSteps).toEqual([
      'Open Anki.',
      'Go to Tools → Add-ons → Get Add-ons.',
      'Enter code: 2055492159.',
      'Restart Anki.',
    ]);
    expect(guideDesk.querySelector('code')?.textContent).toBe('2055492159');
    expect(guideDesk.textContent).not.toContain('AnkiConnectDroid');

    // Reconnecting successfully hides guide again
    vi.mocked(hDesktop.ankiRepo.checkConnection).mockResolvedValueOnce(6);
    (cDesk.querySelector('#btn-connect-anki') as HTMLButtonElement).click();
    await flushMicrotasks();
    expect(guideDesk.hidden).toBe(true);
    expect(vDesk.controller.getState().showAnkiGuide).toBe(false);
    vDesk.unmount();

    // 2. Firefox Mobile (Android): AnkiConnectDroid button, setup guide, and auto-sync are removed
    const fxMobileHarness = await createTestHarness({
      userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0',
      ankiVersion: 6,
    });
    const cMobile = document.createElement('div');
    const vMobile = createHomeView(fxMobileHarness.ctx, fxMobileHarness.controllerOpts);
    vMobile.mount(cMobile);
    await flushMicrotasks();

    expect(cMobile.querySelector('#btn-connect-anki')).toBeNull();
    expect(cMobile.querySelector('#btn-connect-google')).not.toBeNull();
    expect((cMobile.querySelector('#anki-guide') as HTMLElement).hidden).toBe(true);
    expect(cMobile.querySelector('#anki-alt-note')).toBeNull();
    expect(cMobile.textContent).not.toContain('AnkiConnectDroid');
    expect(cMobile.textContent).not.toContain('AnkiconnectAndroid');

    // Manual APKG export remains available on Firefox Mobile
    const mobileApkgBtn = cMobile.querySelector(
      '#export-buttons button[data-format="apkg"]',
    ) as HTMLButtonElement | null;
    expect(mobileApkgBtn).not.toBeNull();
    mobileApkgBtn?.click();
    await vi.waitFor(() => {
      expect(fxMobileHarness.downloadedFiles.at(-1)?.filename).toMatch(/\.apkg$/);
    });

    // checkAnki() is a no-op on Firefox Mobile and never opens the guide or hits AnkiConnect
    vi.mocked(fxMobileHarness.ankiRepo.checkConnection).mockClear();
    expect(await vMobile.controller.checkAnki()).toBe(false);
    expect(fxMobileHarness.ankiRepo.checkConnection).not.toHaveBeenCalled();
    expect(vMobile.controller.getState().showAnkiGuide).toBe(false);
    expect((cMobile.querySelector('#anki-guide') as HTMLElement).hidden).toBe(true);

    // Connecting Google Sheets alone hides the Connections section on Firefox Mobile
    await fxMobileHarness.storageRepo.saveConnectionState({
      googleSheetsConnected: true,
      googleAccessToken: 'tok-mobile',
      googleSpreadsheetId: 'sheet-mobile',
      googleSheetTabs: { 'en->ko': 1 },
    });
    await vMobile.controller.init();
    expect((cMobile.querySelector('#home-connections') as HTMLElement).hidden).toBe(true);
    expect((cMobile.querySelector('#home-sync-section') as HTMLElement).hidden).toBe(false);
    vMobile.unmount();

    // Even with stale ankiConnectConnected: true, Firefox Mobile hides Sync (without Sheets) and skips Anki auto-sync
    const fxStaleHarness = await createTestHarness({
      userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0',
      ankiVersion: 6,
      connections: {
        googleSheetsConnected: false,
        ankiConnectConnected: true,
      },
    });
    const cStale = document.createElement('div');
    const vStale = createHomeView(fxStaleHarness.ctx, fxStaleHarness.controllerOpts);
    vStale.mount(cStale);
    await flushMicrotasks();

    expect(cStale.querySelector('#btn-connect-anki')).toBeNull();
    expect((cStale.querySelector('#home-sync-section') as HTMLElement).hidden).toBe(true);
    const staleSyncOk = await vStale.controller.sync();
    expect(staleSyncOk).toBe(false);
    expect(fxStaleHarness.ankiRepo.addNotes).not.toHaveBeenCalled();
    vStale.unmount();

    // When both Sheets and stale Anki flag exist on Firefox Mobile, sync runs Sheets only
    const fxBothHarness = await createTestHarness({
      userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0',
      ankiVersion: 6,
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok-both',
        googleSpreadsheetId: 'sheet-both',
        googleSheetTabs: { 'en->ko': 1 },
        ankiConnectConnected: true,
      },
    });
    const syncSpy = vi.spyOn(fxBothHarness.ctx.syncService, 'sync');
    const cBoth = document.createElement('div');
    const vBoth = createHomeView(fxBothHarness.ctx, fxBothHarness.controllerOpts);
    vBoth.mount(cBoth);
    await flushMicrotasks();

    expect(await vBoth.controller.sync()).toBe(true);
    expect(syncSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        connections: expect.objectContaining({
          googleSheetsConnected: true,
          ankiConnectConnected: false,
        }),
      }),
    );
    vBoth.unmount();

    // 3. iOS: keeps AnkiConnectDroid completely hidden
    const iosHarness = await createTestHarness({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 FxiOS/120.0 Mobile/15E148 Safari/605.1.15',
      ankiVersion: null,
    });
    const cIos = document.createElement('div');
    const vIos = createHomeView(iosHarness.ctx, iosHarness.controllerOpts);
    vIos.mount(cIos);
    await flushMicrotasks();

    (cIos.querySelector('#btn-connect-anki') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(cIos.textContent).not.toContain('AnkiConnectDroid');
    expect(vIos.controller.getState().error).not.toContain('AnkiConnectDroid');
    const iosApkgBtn = cIos.querySelector('#anki-guide button.inline-action-btn') as HTMLButtonElement;
    expect(iosApkgBtn).not.toBeNull();
    iosApkgBtn.click();
    await vi.waitFor(() => {
      expect(iosHarness.downloadedFiles.at(-1)?.filename).toMatch(/\.apkg$/);
    });
    vIos.unmount();
  });

  it('hides #home-sync-section when both services are disconnected and shows it as accordion when either is connected', async () => {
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
    const syncSection = c2.querySelector('#home-sync-section') as HTMLElement;
    expect(syncSection.hidden).toBe(false);
    expect(syncSection.dataset.accordionId).toBe('home.sync');
    expect(c2.querySelector('#btn-sync')).not.toBeNull();
    v2.unmount();
  });

  it('renders #export-buttons in csv/xlsx/apkg default order (tsv hidden), icon+label without "EXPORT", class .export-buttons/.export-btn, and preserves toggle', async () => {
    // Disconnected Google Sheets: default export order [csv, xlsx, apkg] (tsv hidden)
    const hDisconnected = await createTestHarness();
    const c1 = document.createElement('div');
    const v1 = createHomeView(hDisconnected.ctx, hDisconnected.controllerOpts);
    v1.mount(c1);
    await flushMicrotasks();

    const exportSection = c1.querySelector('[data-accordion-id="home.export"]') as HTMLElement;
    expect(exportSection).not.toBeNull();
    expect(exportSection.hidden).toBe(false);

    const exportContainer = c1.querySelector('#export-buttons') as HTMLElement;
    expect(exportContainer.classList.contains('export-buttons')).toBe(true);

    const btns1 = Array.from(exportContainer.querySelectorAll('button')) as HTMLButtonElement[];
    expect(btns1.map((b) => b.dataset.format)).toEqual(['csv', 'xlsx', 'apkg']);
    expect(btns1.map((b) => b.textContent?.trim())).toEqual(['CSV', 'XLSX', 'APKG (Anki)']);
    for (const btn of btns1) {
      expect(btn.classList.contains('export-btn')).toBe(true);
      expect(btn.querySelector('svg')).not.toBeNull();
      expect(btn.textContent?.toUpperCase()).not.toContain('EXPORT');
      expect(btn.getAttribute('aria-label')).toMatch(/^Export (CSV|XLSX|APKG \(Anki\)|TSV)$/);
      expect(btn.getAttribute('title')).toBe(btn.getAttribute('aria-label'));
    }

    const apkgBtn = btns1[2]!;
    expect(apkgBtn.getAttribute('aria-label')).toBe('Export APKG (Anki)');
    expect(apkgBtn.querySelector('.export-btn-sublabel')?.textContent).toBe(' (Anki)');
    const ankiStarPath =
      'M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z';
    expect(apkgBtn.querySelector('svg path')?.getAttribute('d')).toBe(ankiStarPath);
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
    expect(btns2.map((b) => b.textContent?.trim())).toEqual(['TSV', 'XLSX', 'APKG (Anki)']);

    const toggle = c2.querySelector('#toggle-include-non-duo') as HTMLInputElement;
    expect(toggle.hidden).toBe(false);
    expect(toggle.checked).toBe(true);

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    expect((await hConnected.storageRepo.getSettings()).includeNonDuolingoWords).toBe(false);
    v2.unmount();
  });

  it('persists accordion states independently across remounts and defaults to expanded', async () => {
    const h = await createTestHarness({
      connections: { ankiConnectConnected: true },
    });
    const c1 = document.createElement('div');
    const v1 = createHomeView(h.ctx, h.controllerOpts);
    v1.mount(c1);
    await flushMicrotasks();

    const courseSection = c1.querySelector('[data-accordion-id="home.course"]') as HTMLElement;
    const courseTrigger = courseSection.querySelector('.accordion-trigger') as HTMLButtonElement;
    const panelInC1 = c1.querySelector(`#${courseTrigger.getAttribute('aria-controls')}`) as HTMLElement;

    const exportSection = c1.querySelector('[data-accordion-id="home.export"]') as HTMLElement;
    const exportTrigger = exportSection.querySelector('.accordion-trigger') as HTMLButtonElement;
    const exportPanel = c1.querySelector(`#${exportTrigger.getAttribute('aria-controls')}`) as HTMLElement;

    expect(courseTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(panelInC1.hidden).toBe(false);
    expect(courseSection.classList.contains('is-collapsed')).toBe(false);
    expect(exportTrigger.getAttribute('aria-expanded')).toBe('true');

    // Collapse ONLY home.course
    courseTrigger.click();
    await flushMicrotasks();

    expect(courseTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(panelInC1.hidden).toBe(true);
    expect(courseSection.classList.contains('is-collapsed')).toBe(true);
    expect(exportTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(exportPanel.hidden).toBe(false);

    const savedStates = await h.storageRepo.getAccordionStates();
    expect(savedStates['home.course']).toBe(false);
    expect(savedStates['home.export']).toBeUndefined();
    v1.unmount();

    // Remount -> home.course stays collapsed, others remain expanded
    const c2 = document.createElement('div');
    const v2 = createHomeView(h.ctx, h.controllerOpts);
    v2.mount(c2);
    await flushMicrotasks();

    const course2 = c2.querySelector('[data-accordion-id="home.course"]') as HTMLElement;
    const courseTrigger2 = course2.querySelector('.accordion-trigger') as HTMLButtonElement;
    const coursePanel2 = c2.querySelector(`#${courseTrigger2.getAttribute('aria-controls')}`) as HTMLElement;
    const exportTrigger2 = c2.querySelector('[data-accordion-id="home.export"] .accordion-trigger') as HTMLButtonElement;
    expect(courseTrigger2.getAttribute('aria-expanded')).toBe('false');
    expect(coursePanel2.hidden).toBe(true);
    expect(course2.classList.contains('is-collapsed')).toBe(true);
    expect(exportTrigger2.getAttribute('aria-expanded')).toBe('true');
    v2.unmount();
  });

  it('connectGoogle() uses DEFAULT_GOOGLE_CLIENT_ID directly, performs OAuth + sheet setup, and updates connections & loading state', async () => {
    const hValid = await createTestHarness();
    const ctrlValid = new HomeController(hValid.ctx, hValid.controllerOpts);
    await ctrlValid.init();
    const okValid = await ctrlValid.connectGoogle();

    expect(okValid).toBe(true);
    expect(hValid.sendBackgroundMock).toHaveBeenCalledWith({
      type: 'DUOVOCAB_GOOGLE_AUTH',
      interactive: true,
      clientId: DEFAULT_GOOGLE_CLIENT_ID,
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

  it('checkAnki() persists connection on success and surfaces guide error when unreachable without duplicating into onLoadingChange', async () => {
    const hOk = await createTestHarness({ ankiVersion: 6 });
    const ctrlOk = new HomeController(hOk.ctx, hOk.controllerOpts);
    await ctrlOk.init();
    expect(await ctrlOk.checkAnki()).toBe(true);
    expect((await hOk.storageRepo.getConnectionState()).ankiConnectConnected).toBe(true);
    expect(ctrlOk.getState().showAnkiGuide).toBe(false);
    expect(hOk.connectionChanges.at(-1)?.ankiConnectConnected).toBe(true);

    const hFail = await createTestHarness({ ankiVersion: null });
    const ctrlFail = new HomeController(hFail.ctx, hFail.controllerOpts);
    await ctrlFail.init();
    expect(ctrlFail.getState().showAnkiGuide).toBe(false);
    expect(await ctrlFail.checkAnki()).toBe(false);
    expect(ctrlFail.getState().showAnkiGuide).toBe(true);
    expect(ctrlFail.getState().ankiStatusMessage).toContain('2055492159');
    expect(ctrlFail.getState().error).toContain('2055492159');
    expect(hFail.loadingHistory.at(-1)).toEqual({
      loading: false,
      error: '',
    });
  });

  it('sync() refreshes expired Google token silently using DEFAULT_GOOGLE_CLIENT_ID and clears token on GoogleAuthError(401)', async () => {
    const hExpired = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'old-token',
        googleTokenExpiresAt: 1_030_000,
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
      clientId: DEFAULT_GOOGLE_CLIENT_ID,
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
    expect(csvRes?.filename).toBe('Korean [MyKorean].csv');
    const csvText = new TextDecoder().decode(csvRes!.data);
    expect(csvText).toContain('사랑,love,sarang,duo');
    expect(hDuoOnly.downloadedFiles).toHaveLength(1);

    const apkgRes = await ctrlDuo.exportFormat('apkg');
    expect(apkgRes?.filename).toBe('Korean [MyKorean].apkg');
    const zip = await JSZip.loadAsync(apkgRes!.data);
    expect(zip.file('collection.anki2')).not.toBeNull();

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
    expect(xlsxWithManual?.filename).toBe('Korean [MergedDeck].xlsx');
    const wb1 = XLSX.read(xlsxWithManual!.data, { type: 'array' });
    expect(wb1.SheetNames[0]).toBe('EN -> KO');
    const rows1 = XLSX.utils.sheet_to_json<string[]>(wb1.Sheets[wb1.SheetNames[0]!]!, { header: 1 });
    expect(rows1).toEqual([
      ['Word', 'Translation', 'Romanization', 'Tags'],
      ['사랑', 'love', 'custom-sa-rang', 'duo, favorites'],
      ['책', 'book', 'chaek-custom', 'manual-tag'],
    ]);

    await ctrlSheets.toggleIncludeNonDuolingo(false);
    const tsvWithoutManual = await ctrlSheets.exportFormat('tsv');
    const tsvText = new TextDecoder().decode(tsvWithoutManual!.data);
    expect(tsvText).toContain('사랑\tlove\tcustom-sa-rang\tduo, favorites');
    expect(tsvText).not.toContain('책');
  });

  it('downloadBlob() supports default anchor download and combobox escapes XSS course titles', async () => {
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
    document.body.appendChild(container);
    const view = createHomeView(hXss.ctx, hXss.controllerOpts);
    view.mount(container);
    await flushMicrotasks();

    const input = container.querySelector('.combobox-input') as HTMLInputElement;
    input.focus();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.combobox-option')?.textContent).toBe(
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
    expect((container.querySelector('#home-connections') as HTMLElement).hidden).toBe(false);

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

  it('closes course combobox on focusout outside combobox but stays open when moving focus inside', async () => {
    const h = await createTestHarness();
    const container = document.createElement('div');
    const outsideBtn = document.createElement('button');
    outsideBtn.type = 'button';
    document.body.append(container, outsideBtn);

    const view = createHomeView(h.ctx, h.controllerOpts);
    view.mount(container);
    await flushMicrotasks();

    const combobox = container.querySelector('.combobox') as HTMLElement;
    const input = container.querySelector('#course-combobox-input') as HTMLInputElement;
    const toggle = container.querySelector('.combobox-toggle') as HTMLButtonElement;
    const listbox = container.querySelector('#course-combobox-listbox') as HTMLElement;

    input.focus();
    expect(listbox.hidden).toBe(false);
    expect(input.getAttribute('aria-expanded')).toBe('true');

    // Moving focus to the toggle inside .combobox keeps dropdown open
    combobox.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: toggle }));
    expect(listbox.hidden).toBe(false);

    // Tabbing outside .combobox closes dropdown
    combobox.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: outsideBtn }));
    expect(listbox.hidden).toBe(true);
    expect(input.getAttribute('aria-expanded')).toBe('false');

    // Listener is cleaned up on unmount
    outsideBtn.focus();
    input.focus();
    expect(listbox.hidden).toBe(false);
    view.unmount();
    container.remove();
    outsideBtn.remove();
  });

  it('exportFormat() omits Romanization column and names deck/sheet per language for Roman-script courses', async () => {
    const germanCourse: DuolingoCourse = {
      id: 'DUOLINGO_DE_EN',
      title: 'German',
      fromLanguage: 'en',
      learningLanguage: 'de',
    };
    const h = await createTestHarness({
      courses: [KOREAN_COURSE, germanCourse],
      settings: {
        ...DEFAULT_APP_SETTINGS,
        selectedCourseId: germanCourse.id,
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'de',
        ankiDeckTitle: 'Duovocab',
        disableRomanization: false,
      },
      lexemesResponse: {
        ok: true,
        source: 'api',
        lexemes: [
          { word: 'Hund', translation: 'dog', fromLanguage: 'en', learningLanguage: 'de' },
        ],
      },
    });
    const ctrl = new HomeController(h.ctx, h.controllerOpts);
    await ctrl.init();

    const csvRes = await ctrl.exportFormat('csv');
    expect(csvRes?.filename).toBe('German [Duovocab].csv');
    const csvText = new TextDecoder().decode(csvRes!.data);
    expect(csvText.split('\n')[0]?.trim()).toBe('Word,Translation,Tags');
    expect(csvText).not.toContain('Romanization');

    const xlsxRes = await ctrl.exportFormat('xlsx');
    expect(xlsxRes?.filename).toBe('German [Duovocab].xlsx');
    const wb = XLSX.read(xlsxRes!.data, { type: 'array' });
    expect(wb.SheetNames).toEqual(['EN -> DE']);
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['EN -> DE']!, { header: 1 });
    expect(rows).toEqual([
      ['Word', 'Translation', 'Tags'],
      ['Hund', 'dog', 'duo'],
    ]);
  });

  it('init() preserves accordion states toggled while Duolingo auth check is still pending', async () => {
    let resolveAuth!: (value: DuolingoAuthResponse) => void;
    const authPromise = new Promise<DuolingoAuthResponse>((resolve) => {
      resolveAuth = resolve;
    });

    const h = await createTestHarness({
      accordionStates: { 'home.export': true },
    });
    h.sendBackgroundMock.mockImplementationOnce(async () => authPromise);

    const ctrl = new HomeController(h.ctx, h.controllerOpts);
    const initPromise = ctrl.init();
    await flushMicrotasks();

    await ctrl.setAccordionState('home.export', false);
    expect(ctrl.getState().accordionStates['home.export']).toBe(false);

    resolveAuth({
      authenticated: true,
      userId: 'user-1',
      courses: [KOREAN_COURSE],
    });
    await initPromise;

    expect(ctrl.getState().accordionStates['home.export']).toBe(false);
  });
  it('renders fallback globe SVG for unknown course language codes and maps subtags to SVG flags', async () => {
    const h = await createTestHarness({
      courses: [
        { id: 'UNKNOWN_1', title: 'Klingon', fromLanguage: 'en', learningLanguage: 'tlh' },
        { id: 'ZH_TW', title: 'Chinese (Traditional)', fromLanguage: 'en', learningLanguage: 'zh-TW' },
      ],
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = createHomeView(h.ctx, h.controllerOpts);
    view.mount(container);
    await flushMicrotasks();

    const input = container.querySelector('.combobox-input') as HTMLInputElement;
    expect(input.value).toBe('Klingon (tlh)');
    expect(
      container.querySelector('.combobox-control svg.course-flag-icon')?.getAttribute('data-flag-code'),
    ).toBe('globe');

    input.focus();
    const options = Array.from(container.querySelectorAll('.combobox-option'));
    expect(options.map((o) => o.textContent)).toEqual([
      'Klingon (tlh)',
      'Chinese (Traditional) (zh-TW)',
    ]);
    expect(
      options.map((o) => o.querySelector('svg.course-flag-icon')?.getAttribute('data-flag-code')),
    ).toEqual(['globe', 'zh']);
    view.unmount();
    container.remove();
  });

  it('calls closeWindow and shows fallback notice below Google Sheets button on Firefox Android when OAuth tab opens', async () => {
    const listeners = new Set<(msg: unknown) => void>();
    const prevBrowser = (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).browser = {
      runtime: {
        onMessage: {
          addListener: (fn: (msg: unknown) => void) => listeners.add(fn),
          removeListener: (fn: (msg: unknown) => void) => listeners.delete(fn),
        },
      },
    };
    try {
      const h = await createTestHarness({
        userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0',
      });
      const closeWindow = vi.fn();
      const container = document.createElement('div');
      const view = createHomeView(h.ctx, { ...h.controllerOpts, closeWindow });
      view.mount(container);
      await flushMicrotasks();

      const notice = container.querySelector('#google-oauth-close-notice') as HTMLElement | null;
      expect(notice).not.toBeNull();
      expect(notice?.hidden).toBe(true);

      // Directly below connection buttons row, before spreadsheet tags notice
      const connRow = container.querySelector('.connection-buttons')!;
      const tagsNotice = container.querySelector('#spreadsheet-tags-notice')!;
      expect(connRow.nextElementSibling).toBe(notice);
      expect(notice?.nextElementSibling).toBe(tagsNotice);

      // Emit DUOVOCAB_OAUTH_TAB_OPENED
      for (const fn of [...listeners]) {
        fn({ type: 'DUOVOCAB_OAUTH_TAB_OPENED' });
      }
      expect(closeWindow).toHaveBeenCalledTimes(1);
      expect(notice?.hidden).toBe(false);
      expect(notice?.textContent).toBe(
        'Close this page and login in the already-open Google sign-in tab.',
      );

      // Unmount cleans up runtime.onMessage listener
      view.unmount();
      expect(listeners.size).toBe(0);

      // Desktop ignores DUOVOCAB_OAUTH_TAB_OPENED
      const hDesk = await createTestHarness({
        userAgent: 'Mozilla/5.0 Chrome/130.0.0.0',
      });
      const closeDesk = vi.fn();
      const cDesk = document.createElement('div');
      const vDesk = createHomeView(hDesk.ctx, { ...hDesk.controllerOpts, closeWindow: closeDesk });
      vDesk.mount(cDesk);
      await flushMicrotasks();
      for (const fn of [...listeners]) {
        fn({ type: 'DUOVOCAB_OAUTH_TAB_OPENED' });
      }
      expect(closeDesk).not.toHaveBeenCalled();
      expect((cDesk.querySelector('#google-oauth-close-notice') as HTMLElement).hidden).toBe(true);
      vDesk.unmount();
    } finally {
      if (prevBrowser === undefined) {
        delete (globalThis as Record<string, unknown>).browser;
      } else {
        (globalThis as Record<string, unknown>).browser = prevBrowser;
      }
    }
  });

  it('silently cancels in-flight exportFormat without downloading or showing warnings/errors', async () => {
    let resolveFetch!: (value: DuolingoLexemesResponse) => void;
    const h = await createTestHarness();
    h.sendBackgroundMock.mockImplementation(async (req: BackgroundRequest) => {
      h.backgroundRequests.push(req);
      if (req.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
        return {
          authenticated: true,
          userId: 'user-1',
          username: 'learner',
          courses: [KOREAN_COURSE],
        };
      }
      if (req.type === 'DUOVOCAB_FETCH_DUOLINGO') {
        return new Promise<DuolingoLexemesResponse>((resolve) => {
          resolveFetch = resolve;
        });
      }
      return { ok: true, cancelled: true };
    });

    const controller = new HomeController(h.ctx, h.controllerOpts);
    await controller.init();

    const exportPromise = controller.exportFormat('csv');
    await vi.waitFor(() => {
      expect(h.backgroundRequests.some((r) => r.type === 'DUOVOCAB_FETCH_DUOLINGO')).toBe(true);
    });

    const activeLoading = h.loadingHistory[h.loadingHistory.length - 1];
    expect(activeLoading?.loading).toBe(true);
    expect(activeLoading?.cancellable).toBe(true);
    expect(typeof activeLoading?.onCancel).toBe('function');

    activeLoading?.onCancel?.();
    resolveFetch({
      ok: true,
      source: 'api',
      lexemes: [{ word: '사랑', translation: 'love', fromLanguage: 'en', learningLanguage: 'ko' }],
    });

    const result = await exportPromise;
    expect(result).toBeNull();
    expect(h.downloadedFiles).toHaveLength(0);
    expect(controller.getState().loading).toBe(false);
    expect(controller.getState().error).toBeUndefined();
    expect(controller.getState().warnings).toEqual([]);
    expect(h.backgroundRequests.some((r) => r.type === 'DUOVOCAB_CANCEL_JOB')).toBe(true);
  });

  it('silently cancels background sync and surfaces real error if restore fails', async () => {
    let resolveSync!: (value: unknown) => void;
    const h = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok',
        googleTokenExpiresAt: 2_000_000,
        googleSpreadsheetId: 'sheet-id-1',
        googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-id-1',
        ankiConnectConnected: false,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const bgCtx = { ...h.ctx, runBackgroundJobs: true };
    h.sendBackgroundMock.mockImplementation(async (req: BackgroundRequest) => {
      h.backgroundRequests.push(req);
      if (req.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
        return {
          authenticated: true,
          userId: 'user-1',
          username: 'learner',
          courses: [KOREAN_COURSE],
        };
      }
      if (req.type === 'DUOVOCAB_GET_ACTIVE_JOBS') {
        return { ok: true, jobs: {} };
      }
      if (req.type === 'DUOVOCAB_RUN_SYNC') {
        return new Promise((resolve) => {
          resolveSync = resolve;
        });
      }
      if (req.type === 'DUOVOCAB_CANCEL_JOB') {
        return { ok: true, cancelled: true };
      }
      return { ok: true };
    });

    const controller = new HomeController(bgCtx, h.controllerOpts);
    await controller.init();

    // Case 1: Clean cancel -> silent abort, no error or warnings
    const syncPromise1 = controller.sync();
    await vi.waitFor(() => {
      expect(h.backgroundRequests.some((r) => r.type === 'DUOVOCAB_RUN_SYNC')).toBe(true);
    });
    const loading1 = h.loadingHistory[h.loadingHistory.length - 1];
    expect(loading1?.cancellable).toBe(true);
    loading1?.onCancel?.();

    resolveSync({
      ok: false,
      cancelled: true,
      job: { kind: 'sync', status: 'cancelled', startedAt: 1, finishedAt: 2 },
    });
    expect(await syncPromise1).toBe(false);
    expect(controller.getState().loading).toBe(false);
    expect(controller.getState().error).toBeUndefined();
    expect(controller.getState().warnings).toEqual([]);
    expect(
      h.backgroundRequests.some((r) => r.type === 'DUOVOCAB_CANCEL_JOB' && r.kind === 'sync'),
    ).toBe(true);

    // Case 2: Cancel triggers a real error (e.g., course restore failure) -> error IS shown
    const syncPromise2 = controller.sync();
    await vi.waitFor(() => {
      expect(h.backgroundRequests.filter((r) => r.type === 'DUOVOCAB_RUN_SYNC')).toHaveLength(2);
    });
    h.loadingHistory[h.loadingHistory.length - 1]?.onCancel?.();
    resolveSync({
      ok: false,
      error: 'Failed to restore your active Duolingo course back to en->es.',
      job: {
        kind: 'sync',
        status: 'failed',
        startedAt: 3,
        finishedAt: 4,
        error: 'Failed to restore your active Duolingo course back to en->es.',
      },
    });
    expect(await syncPromise2).toBe(false);
    expect(controller.getState().error).toBe(
      'Failed to restore your active Duolingo course back to en->es.',
    );
  });

  it('hydrates cancellable loading state for an already-running background sync', async () => {
    const h = await createTestHarness({
      connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok',
        googleTokenExpiresAt: 2_000_000,
        googleSpreadsheetId: 'sheet-id-1',
        googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-id-1',
        ankiConnectConnected: false,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const bgCtx = { ...h.ctx, runBackgroundJobs: true };
    h.sendBackgroundMock.mockImplementation(async (req: BackgroundRequest) => {
      h.backgroundRequests.push(req);
      if (req.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
        return {
          authenticated: true,
          userId: 'user-1',
          username: 'learner',
          courses: [KOREAN_COURSE],
        };
      }
      if (req.type === 'DUOVOCAB_GET_ACTIVE_JOBS') {
        return {
          ok: true,
          jobs: {
            sync: { kind: 'sync', status: 'running', startedAt: 100 },
          },
        };
      }
      if (req.type === 'DUOVOCAB_CANCEL_JOB') {
        return { ok: true, cancelled: true };
      }
      return { ok: true };
    });

    const controller = new HomeController(bgCtx, h.controllerOpts);
    await controller.init();

    const loading = h.loadingHistory[h.loadingHistory.length - 1];
    expect(loading?.loading).toBe(true);
    expect(loading?.cancellable).toBe(true);
    expect(typeof loading?.onCancel).toBe('function');

    await loading?.onCancel?.();
    await vi.waitFor(() => {
      expect(controller.getState().loading).toBe(false);
    });
    expect(controller.getState().error).toBeUndefined();
    expect(
      h.backgroundRequests.some((r) => r.type === 'DUOVOCAB_CANCEL_JOB' && r.kind === 'sync'),
    ).toBe(true);
  });
});
