// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionState } from '../src/models/settings';
import type { BackgroundRequest } from '../src/models/sync';
import { formatCoursePairLabel, type DuolingoCourse } from '../src/models/vocab';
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

const GERMAN_COURSE: DuolingoCourse = {
  id: 'DUOLINGO_DE_EN',
  title: 'German',
  fromLanguage: 'en',
  learningLanguage: 'de',
  xp: 400,
};

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const FIREFOX_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0';
const FIREFOX_MOBILE_UA =
  'Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0';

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

function setUserAgent(userAgent: string): void {
  Object.defineProperty(navigator, 'userAgent', {
    value: userAgent,
    configurable: true,
  });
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
  readonly courses?: readonly DuolingoCourse[];
  readonly rowsByTab?: Readonly<Record<string, readonly SheetRowData[]>>;
  readonly initialConnections?: Partial<ConnectionState>;
  readonly ankiCheckError?: Error;
} = {}) {
  const storageRepo = createMemoryStorageRepo();
  const authResponse: DuolingoAuthResponse = options.authResponse ?? {
    authenticated: true,
    userId: 'user-1',
    username: 'learner',
    courses: options.courses ?? [KOREAN_COURSE, SPANISH_COURSE],
  };

  const duolingoRepo: DuolingoRepository = {
    checkAuthAndCourses: vi.fn(async () => authResponse),
    fetchLearnedLexemes: vi.fn(async (): Promise<DuolingoLexemesResponse> => ({
      ok: true,
      lexemes: [],
      source: 'api',
    })),
  };

  const standardizeSheetTitle = (courseKey: string): string => {
    const match = /^([a-z]{2,3})\s*(?:->|→)\s*([a-z]{2,3})$/i.exec(courseKey.trim());
    if (match?.[1] && match[2]) {
      return formatCoursePairLabel(match[1], match[2]);
    }
    return courseKey;
  };

  const sheetsRepo: SheetsRepository = {
    ensureDuovocabSpreadsheet: vi.fn(async (_token, courseKey) => {
      const sheetTitle = standardizeSheetTitle(courseKey);
      return {
        spreadsheetId: 'sheet-1',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
        sheetId: sheetTitle.includes('ES') ? 2 : sheetTitle.includes('DE') ? 3 : 1,
        sheetTitle,
      };
    }),
    ensureCourseSheetTab: vi.fn(async (_token, spreadsheetId, spreadsheetUrl, courseKey) => {
      const sheetTitle = standardizeSheetTitle(courseKey);
      return {
        spreadsheetId,
        spreadsheetUrl: spreadsheetUrl || 'https://docs.google.com/spreadsheets/d/sheet-1',
        sheetId: sheetTitle.includes('ES') ? 2 : sheetTitle.includes('DE') ? 3 : 1,
        sheetTitle,
      };
    }),
    readAllRows: vi.fn(async (_token, _spreadsheetId, sheetTitle) => ({
      includeRomanizationHeader: !sheetTitle.toLowerCase().endsWith('es') && !sheetTitle.toLowerCase().endsWith('de'),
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
    checkConnection: vi.fn(async () => {
      if (options.ankiCheckError) {
        throw options.ankiCheckError;
      }
      return 6;
    }),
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

function selectCourseFromCombobox(doc: Document, query: string, optionTextMatch: string): void {
  const input = doc.querySelector('[role="combobox"]') as HTMLInputElement | null;
  expect(input).not.toBeNull();
  input!.focus();
  input!.value = query;
  input!.dispatchEvent(new Event('input', { bubbles: true }));

  const options = Array.from(doc.querySelectorAll('[role="option"]')) as HTMLElement[];
  const target = options.find((el) => el.textContent?.includes(optionTextMatch));
  expect(target).toBeDefined();
  target!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
}

describe('Popup shell integration with real Home, Spreadsheet, and Settings views', () => {
  const originalUserAgent = navigator.userAgent;
  let activeShell: PopupShellHandle | null = null;

  afterEach(() => {
    activeShell?.destroy();
    activeShell = null;
    document.body.replaceChildren();
    document.documentElement.className = '';
    setUserAgent(originalUserAgent);
    vi.restoreAllMocks();
  });

  it('uses an icon-only #global-loading default and updates aria-label based on label presence', async () => {
    loadPopupHtmlIntoDocument(document);
    const globalLoading = document.getElementById('global-loading') as HTMLElement;
    const globalLoadingLabel = document.getElementById('global-loading-label') as HTMLElement;

    expect(globalLoading.getAttribute('aria-label')).toBe('Loading');
    expect(globalLoadingLabel.textContent).toBe('');
    expect(globalLoadingLabel.hidden).toBe(true);
    expect(globalLoading.classList.contains('is-icon-only')).toBe(true);

    const harness = createHarness();
    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    activeShell.context.onLoadingChange({ loading: true, label: '' });
    expect(globalLoading.hidden).toBe(false);
    expect(globalLoading.getAttribute('aria-label')).toBe('Loading');
    expect(globalLoading.classList.contains('is-icon-only')).toBe(true);
    expect(globalLoadingLabel.hidden).toBe(true);
    expect(globalLoadingLabel.textContent).toBe('');

    activeShell.context.onLoadingChange({ loading: true, label: '   ' });
    expect(globalLoading.hidden).toBe(false);
    expect(globalLoading.getAttribute('aria-label')).toBe('Loading');
    expect(globalLoading.classList.contains('is-icon-only')).toBe(true);
    expect(globalLoadingLabel.hidden).toBe(true);

    activeShell.context.onLoadingChange({ loading: true, label: 'Syncing vocabulary...' });
    expect(globalLoading.hidden).toBe(false);
    expect(globalLoading.getAttribute('aria-label')).toBe('Syncing vocabulary...');
    expect(globalLoading.classList.contains('is-icon-only')).toBe(false);
    expect(globalLoadingLabel.hidden).toBe(false);
    expect(globalLoadingLabel.textContent).toBe('Syncing vocabulary...');

    activeShell.context.onLoadingChange({ loading: false, error: '' });
    expect(globalLoading.hidden).toBe(true);
  });

  it('applies independent platform classes for Chrome, Firefox Desktop, and Firefox Mobile', async () => {
    const cases: ReadonlyArray<{
      readonly ua: string;
      readonly expected: readonly string[];
      readonly forbidden: readonly string[];
    }> = [
      {
        ua: CHROME_UA,
        expected: ['platform-chrome'],
        forbidden: ['platform-firefox', 'platform-firefox-mobile'],
      },
      {
        ua: FIREFOX_DESKTOP_UA,
        expected: ['platform-firefox'],
        forbidden: ['platform-chrome', 'platform-firefox-mobile'],
      },
      {
        ua: FIREFOX_MOBILE_UA,
        expected: ['platform-firefox', 'platform-firefox-mobile'],
        forbidden: ['platform-chrome'],
      },
    ];

    for (const entry of cases) {
      loadPopupHtmlIntoDocument(document);
      setUserAgent(entry.ua);
      const harness = createHarness();
      activeShell = await initPopupShell(document, {
        storageRepo: harness.storageRepo,
        duolingoRepo: harness.duolingoRepo,
        sheetsRepo: harness.sheetsRepo,
        ankiRepo: harness.ankiRepo,
        syncService: harness.syncService,
        sendBackgroundMessage: harness.sendBackgroundMessage,
      });

      const appEl = document.getElementById('app') as HTMLElement;
      for (const cls of entry.expected) {
        expect(document.documentElement.classList.contains(cls)).toBe(true);
        expect(appEl.classList.contains(cls)).toBe(true);
      }
      for (const cls of entry.forbidden) {
        expect(document.documentElement.classList.contains(cls)).toBe(false);
        expect(appEl.classList.contains(cls)).toBe(false);
      }

      activeShell.destroy();
      activeShell = null;
    }
  });

  it('mounts Home with Sheets tab text, flagged searchable combobox, 2-col connections, shorter Sheets notice, and 2-col export buttons with APKG (Anki) star', async () => {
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
    expect(tabSpreadsheet.textContent?.trim()).toBe('Sheets');

    await vi.waitFor(() => {
      const chooser = document.getElementById('language-chooser');
      expect(chooser).not.toBeNull();
      expect(chooser?.hidden).toBe(false);
    });

    // Searchable combobox displays inline SVG flags in options and beside clean selected input
    const comboInput = document.querySelector('[role="combobox"]') as HTMLInputElement | null;
    expect(comboInput).not.toBeNull();
    comboInput!.focus();
    const initialOptions = Array.from(document.querySelectorAll('[role="option"]'));
    const koOption = initialOptions.find((el) => el.textContent?.includes('Korean'));
    const esOption = initialOptions.find((el) => el.textContent?.includes('Spanish'));
    expect(koOption?.querySelector('svg.course-flag-icon')?.getAttribute('data-flag-code')).toBe('ko');
    expect(koOption?.textContent).not.toContain('🇰🇷');
    expect(esOption?.querySelector('svg.course-flag-icon')?.getAttribute('data-flag-code')).toBe('es');
    expect(esOption?.textContent).not.toContain('🇪🇸');

    selectCourseFromCombobox(document, 'span', 'Spanish');
    await vi.waitFor(() => {
      expect(activeShell?.context.getActiveCourse?.()?.id).toBe('DUOLINGO_ES_EN');
    });
    expect(
      document.querySelector('.combobox-selected-flag svg.course-flag-icon')?.getAttribute('data-flag-code'),
    ).toBe('es');
    expect(comboInput?.value).not.toContain('🇪🇸');
    expect(comboInput?.value).toContain('Spanish');

    // Logged-out banner hidden
    expect(document.getElementById('logged-out-banner')?.hidden).toBe(true);

    // 2-col connections grid without "CONNECT" text and with shorter bottom notice
    const connGrid = document.querySelector('.connection-buttons');
    expect(connGrid).not.toBeNull();
    const googleBtn = document.getElementById('btn-connect-google') as HTMLButtonElement;
    const ankiBtn = document.getElementById('btn-connect-anki') as HTMLButtonElement;
    expect(googleBtn).not.toBeNull();
    expect(ankiBtn).not.toBeNull();
    expect(googleBtn.textContent?.toUpperCase()).not.toContain('CONNECT');
    expect(ankiBtn.textContent?.toUpperCase()).not.toContain('CONNECT');
    expect(document.getElementById('home-connections')?.textContent).toContain(
      'Link Google Sheets to assign custom Anki tags',
    );

    // Anki Setup Guide stays hidden before clicking Connect Anki
    const ankiGuide = document.getElementById('anki-guide');
    expect(ankiGuide?.hidden ?? true).toBe(true);

    // 2-col export buttons in CSV, XLSX, APKG order (TSV hidden by default) with no "EXPORT" text
    const exportGrid = document.querySelector('.export-buttons');
    expect(exportGrid).not.toBeNull();
    const exportButtons = Array.from(exportGrid!.querySelectorAll('.export-btn')) as HTMLButtonElement[];
    expect(exportButtons.map((btn) => btn.dataset.format)).toEqual(['csv', 'xlsx', 'apkg']);
    for (const btn of exportButtons) {
      expect(btn.textContent?.toUpperCase()).not.toContain('EXPORT');
    }

    // APKG button uses star icon (not cube/box) and "APKG" + smaller ".export-btn-sublabel" "(Anki)"
    const apkgBtn = exportButtons.find((btn) => btn.dataset.format === 'apkg')!;
    expect(apkgBtn.getAttribute('aria-label')).toBe('Export APKG (Anki)');
    expect(apkgBtn.textContent).toContain('APKG');
    const apkgSublabel = apkgBtn.querySelector('.export-btn-sublabel');
    expect(apkgSublabel?.textContent?.trim()).toBe('(Anki)');
    const apkgSvg = apkgBtn.querySelector('svg');
    expect(apkgSvg).not.toBeNull();
    expect(apkgSvg?.innerHTML).not.toContain('M21 16V8');
  });

  it('shows Anki Setup Guide only after clicking Connect Anki and connection fails', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness({
      ankiCheckError: new Error('AnkiConnect unreachable'),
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
      const btn = document.getElementById('btn-connect-anki') as HTMLButtonElement | null;
      expect(btn).not.toBeNull();
      expect(btn?.disabled).toBe(false);
    });

    expect(document.getElementById('anki-guide')?.hidden ?? true).toBe(true);

    (document.getElementById('btn-connect-anki') as HTMLButtonElement).click();

    await vi.waitFor(() => {
      const guide = document.getElementById('anki-guide');
      expect(guide).not.toBeNull();
      expect(guide?.hidden).toBe(false);
      expect(guide?.textContent).toContain('Anki Setup Guide');
    });
  });

  it('renders #logged-out-banner with exact copy and safe Duolingo log in link', async () => {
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

    const banner = document.getElementById('logged-out-banner') as HTMLElement;
    expect(banner.textContent).toBe('Unable to connect to Duolingo. Check your internet or log in.');
    const link = banner.querySelector('a.inline-action-link') as HTMLAnchorElement | null;
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe('log in');
    expect(link?.getAttribute('href')).toBe('https://www.duolingo.com/');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(document.getElementById('language-chooser')?.hidden).toBe(true);
  });

  it('renders revised Settings without OAuth or hideHomeConnections, with Simplify romanization and separate Anki/Export sections', async () => {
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

    (document.getElementById('tab-settings') as HTMLButtonElement).click();
    expect(activeShell.getActiveTab()).toBe('settings');

    await vi.waitFor(() => {
      expect(document.getElementById('chk-simplify-romanization')).not.toBeNull();
      expect(document.getElementById('input-anki-deck')).not.toBeNull();
      expect(document.getElementById('export-options-list')).not.toBeNull();
    });

    // Removed legacy controls
    expect(document.getElementById('input-google-client-id')).toBeNull();
    expect(document.getElementById('google-redirect-url')).toBeNull();
    expect(document.getElementById('chk-hide-home-connections')).toBeNull();
    expect(document.getElementById('settings-connections')).toBeNull();

    // Concise romanization label
    const simplifyLabel = document.getElementById('chk-simplify-romanization')?.closest('label');
    expect(simplifyLabel?.textContent?.trim()).toBe('Simplify romanization');

    // Separate Anki and Export accordions
    const ankiAccordion = document.querySelector('[data-accordion-id="settings.anki"]');
    const exportAccordion = document.querySelector('[data-accordion-id="settings.export"]');
    expect(ankiAccordion).not.toBeNull();
    expect(exportAccordion).not.toBeNull();
    expect(ankiAccordion?.contains(document.getElementById('input-anki-deck'))).toBe(true);
    expect(ankiAccordion?.contains(document.getElementById('export-options-list'))).toBe(false);
    expect(exportAccordion?.contains(document.getElementById('export-options-list'))).toBe(true);

    // Default export order CSV, XLSX, APKG, TSV
    const formatOrder = Array.from(
      document.querySelectorAll('#export-options-list > li[data-format]'),
    ).map((li) => (li as HTMLElement).dataset.format);
    expect(formatOrder).toEqual(['csv', 'xlsx', 'apkg', 'tsv']);

    // Accounts disconnect buttons use Title Case labels and .btn-title-case
    const connectedState: ConnectionState = {
      googleSheetsConnected: true,
      googleAccessToken: 'valid-token',
      googleTokenExpiresAt: Date.now() + 3_600_000,
      googleSpreadsheetId: 'sheet-1',
      googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
      ankiConnectConnected: true,
      ankiConnectUrl: 'http://127.0.0.1:8765',
    };
    await harness.storageRepo.saveConnectionState(connectedState);
    await activeShell.context.onConnectionsChanged(connectedState);

    (document.getElementById('tab-home') as HTMLButtonElement).click();
    (document.getElementById('tab-settings') as HTMLButtonElement).click();

    await vi.waitFor(() => {
      const disconnectGoogle = document.getElementById('btn-disconnect-google') as HTMLButtonElement | null;
      const disconnectAnki = document.getElementById('btn-disconnect-anki') as HTMLButtonElement | null;
      expect(disconnectGoogle?.hidden).toBe(false);
      expect(disconnectAnki?.hidden).toBe(false);
      expect(disconnectGoogle?.textContent?.trim()).toBe('Disconnect Google Sheets');
      expect(disconnectAnki?.textContent?.trim()).toBe('Disconnect Anki');
      expect(disconnectGoogle?.classList.contains('btn-title-case')).toBe(true);
      expect(disconnectAnki?.classList.contains('btn-title-case')).toBe(true);
    });
  });

  it('persists independent accordion states across Home, Spreadsheet, and Settings tabs', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness({
      rowsByTab: {
        'en->ko': [{ word: '물', translation: 'water', romanization: 'mul', tags: 'duo' }],
      },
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

    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    await vi.waitFor(() => {
      expect(document.querySelector('[data-accordion-id="home.course"] .accordion-trigger')).not.toBeNull();
    });

    const homeCourseTrigger = document.querySelector(
      '[data-accordion-id="home.course"] .accordion-trigger',
    ) as HTMLButtonElement;
    homeCourseTrigger.click();

    await vi.waitFor(async () => {
      const states = await harness.storageRepo.getAccordionStates();
      expect(states['home.course']).toBe(false);
    });
    expect(homeCourseTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(
      document.querySelector('[data-accordion-id="home.course"]')?.classList.contains('is-collapsed'),
    ).toBe(true);

    // Settings accordion toggles independently
    (document.getElementById('tab-settings') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-accordion-id="settings.anki"] .accordion-trigger')).not.toBeNull();
    });
    const settingsAnkiTrigger = document.querySelector(
      '[data-accordion-id="settings.anki"] .accordion-trigger',
    ) as HTMLButtonElement;
    settingsAnkiTrigger.click();

    await vi.waitFor(async () => {
      const states = await harness.storageRepo.getAccordionStates();
      expect(states['home.course']).toBe(false);
      expect(states['settings.anki']).toBe(false);
    });
    expect(
      document
        .querySelector('[data-accordion-id="settings.export"] .accordion-trigger')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');

    // Spreadsheet accordion toggles independently
    (document.getElementById('tab-spreadsheet') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelectorAll('.spreadsheet-view .accordion[data-accordion-id]').length).toBeGreaterThan(0);
    });
    const firstSheetAccordion = document.querySelector(
      '.spreadsheet-view .accordion[data-accordion-id]',
    ) as HTMLElement;
    const firstSheetId = firstSheetAccordion.dataset.accordionId!;
    const firstSheetTrigger = firstSheetAccordion.querySelector('.accordion-trigger') as HTMLButtonElement;
    firstSheetTrigger.click();

    await vi.waitFor(async () => {
      const states = await harness.storageRepo.getAccordionStates();
      expect(states['home.course']).toBe(false);
      expect(states['settings.anki']).toBe(false);
      expect(states[firstSheetId]).toBe(false);
    });
  });

  it('reveals #tab-spreadsheet when Google Sheets connects, mounts Spreadsheet view, and hides/returns Home on disconnect', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness({
      rowsByTab: {
        'EN -> KO': [{ word: '물', translation: 'water', romanization: 'mul', tags: 'duo' }],
        'EN -> ES': [{ word: 'agua', translation: 'water', romanization: '', tags: 'duo' }],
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

    selectCourseFromCombobox(document, 'span', 'Spanish');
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

    // Side-by-side actions row, compact template links, inline file extensions, and space-between meta row
    const actionsRow = document.querySelector('.spreadsheet-actions-row');
    expect(actionsRow).not.toBeNull();
    expect(actionsRow?.contains(document.getElementById('btn-sanitize'))).toBe(true);

    const templateLinksRow = document.querySelector('.template-links-row');
    expect(templateLinksRow).not.toBeNull();
    expect(templateLinksRow?.textContent).toContain('.csv');
    expect(templateLinksRow?.textContent).toContain('.xlsx');
    expect(templateLinksRow?.querySelectorAll('.template-link').length).toBe(2);

    const filePickerRow = document.querySelector('.file-picker-row');
    expect(filePickerRow).not.toBeNull();
    expect(filePickerRow?.contains(document.getElementById('input-import-file'))).toBe(true);
    expect(filePickerRow?.querySelector('.file-picker-exts')?.textContent).toContain('.csv, .tsv, .xlsx, .xls');

    const metaRow = document.querySelector('.spreadsheet-meta-row');
    expect(metaRow).not.toBeNull();
    expect(metaRow?.contains(document.getElementById('spreadsheet-summary'))).toBe(true);
    expect(metaRow?.contains(document.getElementById('link-open-sheet'))).toBe(true);

    expect(harness.sheetsRepo.readAllRows).toHaveBeenCalledWith(
      'valid-token',
      'sheet-1',
      'EN -> ES',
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
  });

  it('supports arrow-key, Home, and End tab navigation, sets tabindex="0" on #tab-panel, and clears stale Home messages on revisit', async () => {
    loadPopupHtmlIntoDocument(document);
    const tabPanel = document.getElementById('tab-panel') as HTMLElement;
    expect(tabPanel.getAttribute('tabindex')).toBe('0');

    const harness = createHarness();
    vi.spyOn(harness.syncService, 'sync').mockResolvedValueOnce({
      addedCount: 1,
      updatedCount: 0,
      unchangedCount: 0,
      duolingoNewWordsCount: 1,
      sheetSynced: true,
      ankiSynced: false,
      warnings: ['Check custom tag formatting.'],
    });

    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    const tabHome = document.getElementById('tab-home') as HTMLButtonElement;
    const tabSpreadsheet = document.getElementById('tab-spreadsheet') as HTMLButtonElement;
    const tabSettings = document.getElementById('tab-settings') as HTMLButtonElement;

    await vi.waitFor(() => {
      expect(document.getElementById('language-chooser')?.hidden).toBe(false);
    });

    // Disconnected: ArrowRight skips hidden #tab-spreadsheet and focuses #tab-settings
    tabHome.focus();
    tabHome.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(activeShell.getActiveTab()).toBe('settings');
    expect(document.activeElement).toBe(tabSettings);
    expect(tabPanel.getAttribute('aria-labelledby')).toBe('tab-settings');

    // ArrowLeft returns to #tab-home
    tabSettings.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(activeShell.getActiveTab()).toBe('home');
    expect(document.activeElement).toBe(tabHome);

    // Connect Google Sheets -> ArrowRight includes #tab-spreadsheet
    const connectedState: ConnectionState = {
      googleSheetsConnected: true,
      googleAccessToken: 'tok-nav',
      googleTokenExpiresAt: Date.now() + 3_600_000,
      googleSpreadsheetId: 'sheet-1',
      googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
      ankiConnectConnected: false,
      ankiConnectUrl: 'http://127.0.0.1:8765',
    };
    await harness.storageRepo.saveConnectionState(connectedState);
    await activeShell.context.onConnectionsChanged(connectedState);
    expect(tabSpreadsheet.hidden).toBe(false);

    // Trigger sync on Home so syncStatusMessage and warnings appear
    (document.getElementById('btn-sync') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.getElementById('home-sync-section')?.textContent).toContain('Google Sheets updated');
      expect(document.getElementById('home-sync-section')?.textContent).toContain(
        'Check custom tag formatting.',
      );
    });

    // Keyboard navigation Home -> Spreadsheet -> Settings -> Home
    tabHome.focus();
    tabHome.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(activeShell.getActiveTab()).toBe('spreadsheet');
    expect(document.activeElement).toBe(tabSpreadsheet);

    tabSpreadsheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(activeShell.getActiveTab()).toBe('settings');
    expect(document.activeElement).toBe(tabSettings);

    tabSettings.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(activeShell.getActiveTab()).toBe('home');
    expect(document.activeElement).toBe(tabHome);

    await vi.waitFor(() => {
      const syncSection = document.getElementById('home-sync-section');
      expect(syncSection?.textContent).not.toContain('Google Sheets updated');
      expect(syncSection?.textContent).not.toContain('Check custom tag formatting.');
    });
  });

  it('propagates course changes reactively to Settings (Romanization visibility) and Sheets (Fill Romanization, Romanization column, EN -> KO label)', async () => {
    loadPopupHtmlIntoDocument(document);
    const harness = createHarness({
      courses: [KOREAN_COURSE, GERMAN_COURSE],
      rowsByTab: {
        'EN -> KO': [{ word: '물', translation: 'water', romanization: 'mul', tags: 'duo' }],
        'EN -> DE': [{ word: 'Wasser', translation: 'water', romanization: '', tags: 'duo' }],
      },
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

    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    await vi.waitFor(() => {
      expect(activeShell?.context.getActiveCourse?.()?.id).toBe('DUOLINGO_KO_EN');
    });

    // Settings tab shows Romanization for non-Roman course (ko) and hides for Roman course (de)
    (document.getElementById('tab-settings') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const romSection = document.querySelector('[data-accordion-id="settings.romanization"]') as HTMLElement | null;
      expect(romSection).not.toBeNull();
      expect(romSection?.hidden).toBe(false);
    });

    await activeShell.context.onCourseChanged?.(GERMAN_COURSE);
    await vi.waitFor(() => {
      const romSection = document.querySelector('[data-accordion-id="settings.romanization"]') as HTMLElement | null;
      expect(romSection?.hidden).toBe(true);
    });

    await activeShell.context.onCourseChanged?.(KOREAN_COURSE);
    await vi.waitFor(() => {
      const romSection = document.querySelector('[data-accordion-id="settings.romanization"]') as HTMLElement | null;
      expect(romSection?.hidden).toBe(false);
    });

    // Sheets tab displays EN -> KO label, Fill Romanization, and Romanization column for Korean; hides both for German
    (document.getElementById('tab-spreadsheet') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.getElementById('spreadsheet-summary')?.textContent).toContain('EN -> KO');
      const fillBtn = document.getElementById('btn-fill-romanization') as HTMLButtonElement | null;
      expect(fillBtn).not.toBeNull();
      expect(fillBtn?.hidden).toBe(false);
      expect(document.getElementById('spreadsheet-table')?.querySelector('thead')?.textContent).toContain(
        'Romanization',
      );
    });

    await activeShell.context.onCourseChanged?.(GERMAN_COURSE);
    await vi.waitFor(() => {
      expect(document.getElementById('spreadsheet-summary')?.textContent).toContain('EN -> DE');
      const fillBtn = document.getElementById('btn-fill-romanization') as HTMLButtonElement | null;
      expect(fillBtn?.hidden ?? true).toBe(true);
      expect(document.getElementById('spreadsheet-table')?.querySelector('thead')?.textContent).not.toContain(
        'Romanization',
      );
    });
  });

  it('shows red cancel badge next to #global-loading only when cancellable and invokes onCancel cleanly', async () => {
    loadPopupHtmlIntoDocument(document);
    const globalLoading = document.getElementById('global-loading') as HTMLElement;
    const cancelBtn = document.getElementById('global-loading-cancel') as HTMLButtonElement;
    const globalError = document.getElementById('global-error') as HTMLElement;

    expect(cancelBtn).not.toBeNull();
    expect(cancelBtn.hidden).toBe(true);
    expect(globalLoading.parentElement?.contains(cancelBtn)).toBe(true);

    const harness = createHarness();
    activeShell = await initPopupShell(document, {
      storageRepo: harness.storageRepo,
      duolingoRepo: harness.duolingoRepo,
      sheetsRepo: harness.sheetsRepo,
      ankiRepo: harness.ankiRepo,
      syncService: harness.syncService,
      sendBackgroundMessage: harness.sendBackgroundMessage,
    });

    // Non-cancellable loading keeps cancel badge hidden
    activeShell.context.onLoadingChange({ loading: true, label: 'Loading settings...' });
    expect(globalLoading.hidden).toBe(false);
    expect(cancelBtn.hidden).toBe(true);

    // Cancellable loading shows cancel badge next to loading pill
    const onCancel = vi.fn();
    activeShell.context.onLoadingChange({
      loading: true,
      label: 'Exporting CSV...',
      cancellable: true,
      onCancel,
    });
    expect(globalLoading.hidden).toBe(false);
    expect(cancelBtn.hidden).toBe(false);
    expect(cancelBtn.disabled).toBe(false);
    expect(cancelBtn.getAttribute('aria-label')).toContain('Cancel');

    // Clicking invokes onCancel once and disables button while aborting
    cancelBtn.click();
    cancelBtn.click();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(cancelBtn.disabled).toBe(true);

    // Silent abort leaves no global error banner and hides + resets button
    activeShell.context.onLoadingChange({ loading: false, error: '' });
    expect(globalLoading.hidden).toBe(true);
    expect(cancelBtn.hidden).toBe(true);
    expect(cancelBtn.disabled).toBe(false);
    expect(globalError.hidden).toBe(true);
    expect(globalError.textContent).toBe('');

    // Real errors still display in #global-error
    activeShell.context.onLoadingChange({
      loading: false,
      error: 'Failed to restore your active Duolingo course.',
    });
    expect(globalError.hidden).toBe(false);
    expect(globalError.textContent).toBe('Failed to restore your active Duolingo course.');
  });
});
