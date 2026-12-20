// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ControllerContext } from '../src/controllers/types';
import {
  buildGoogleOAuthUrl,
  handleBackgroundRequest,
  parseGoogleOAuthHashResponse,
  registerBackgroundMessageListener,
  type BackgroundHandlerDeps,
} from '../src/controllers/background.controller';
import { SettingsController } from '../src/controllers/settings.controller';
import { createSettingsView } from '../src/ui/views/settings.view';
import { initPopupShell } from '../src/ui/popup';
import { DEFAULT_GOOGLE_CLIENT_ID, type ConnectionState } from '../src/models/settings';
import type { BackgroundRequest, OperationStatus } from '../src/models/sync';
import type { DuolingoCourse } from '../src/models/vocab';
import type { AnkiRepository } from '../src/repositories/anki.repo';
import type {
  DuolingoAuthResponse,
  DuolingoLexemesResponse,
  DuolingoRepository,
} from '../src/repositories/duolingo.repo';
import type { SheetsRepository } from '../src/repositories/sheets.repo';
import { StorageRepository, type StorageBackend } from '../src/repositories/storage.repo';
import { SyncService } from '../src/services/sync.service';

function createMemoryStorageBackend(
  initialData: Record<string, unknown> = {},
): StorageBackend & { readonly data: Record<string, unknown> } {
  const store: Record<string, unknown> = { ...initialData };
  return {
    data: store,
    async get(keys: string | string[]): Promise<Record<string, unknown>> {
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keyList) {
        if (Object.prototype.hasOwnProperty.call(store, key)) {
          result[key] = store[key];
        }
      }
      return result;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      for (const [key, value] of Object.entries(items)) {
        store[key] = value;
      }
    },
    async remove(keys: string | string[]): Promise<void> {
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const key of keyList) {
        delete store[key];
      }
    },
  };
}

function createStubDuolingoRepo(overrides: Partial<DuolingoRepository> = {}): DuolingoRepository {
  return {
    checkAuthAndCourses: vi.fn(async (): Promise<DuolingoAuthResponse> => ({
      authenticated: false,
      reason: 'logged_out',
      message: 'Not logged in',
    })),
    fetchLearnedLexemes: vi.fn(async (): Promise<DuolingoLexemesResponse> => ({
      ok: true,
      lexemes: [],
      source: 'api',
    })),
    ...overrides,
  };
}

function createStubSheetsRepo(): SheetsRepository {
  return {
    ensureDuovocabSpreadsheet: vi.fn(async () => ({
      spreadsheetId: 'sheet-1',
      spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
      sheetId: 0,
      sheetTitle: 'en->ko',
    })),
    ensureCourseSheetTab: vi.fn(async () => ({
      spreadsheetId: 'sheet-1',
      spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1',
      sheetId: 0,
      sheetTitle: 'en->ko',
    })),
    readAllRows: vi.fn(async () => ({
      includeRomanizationHeader: true,
      rows: [],
    })),
    writeSanitizedSheet: vi.fn(async () => undefined),
  };
}

function createStubAnkiRepo(overrides: Partial<AnkiRepository> = {}): AnkiRepository {
  return {
    checkConnection: vi.fn(async () => 6),
    getDeckNames: vi.fn(async () => ['Default']),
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
    ...overrides,
  };
}

function createTestContext(overrides: {
  storageBackend?: StorageBackend;
  duolingoRepo?: DuolingoRepository;
  sheetsRepo?: SheetsRepository;
  ankiRepo?: AnkiRepository;
  sendBackgroundMessage?: <T>(req: BackgroundRequest) => Promise<T>;
  onLoadingChange?: (status: OperationStatus) => void;
  onConnectionsChanged?: (connections: ConnectionState) => Promise<void> | void;
  getActiveCourse?: () => DuolingoCourse | null;
} = {}): {
  ctx: ControllerContext;
  storageRepo: StorageRepository;
  sheetsRepo: SheetsRepository;
  ankiRepo: AnkiRepository;
  loadingEvents: OperationStatus[];
  connectionChanges: ConnectionState[];
} {
  const storageRepo = new StorageRepository(overrides.storageBackend ?? createMemoryStorageBackend());
  const duolingoRepo = overrides.duolingoRepo ?? createStubDuolingoRepo();
  const sheetsRepo = overrides.sheetsRepo ?? createStubSheetsRepo();
  const ankiRepo = overrides.ankiRepo ?? createStubAnkiRepo();
  const syncService = new SyncService({ storageRepo, sheetsRepo, ankiRepo });
  const loadingEvents: OperationStatus[] = [];
  const connectionChanges: ConnectionState[] = [];

  const ctx: ControllerContext = {
    storageRepo,
    duolingoRepo,
    sheetsRepo,
    ankiRepo,
    syncService,
    sendBackgroundMessage:
      overrides.sendBackgroundMessage ??
      (vi.fn(async () => {
        throw new Error('sendBackgroundMessage not stubbed');
      }) as <T>(req: BackgroundRequest) => Promise<T>),
    onLoadingChange: (status) => {
      loadingEvents.push(status);
      overrides.onLoadingChange?.(status);
    },
    onConnectionsChanged: async (connections) => {
      connectionChanges.push(connections);
      await overrides.onConnectionsChanged?.(connections);
    },
    ...(overrides.getActiveCourse ? { getActiveCourse: overrides.getActiveCourse } : {}),
  };

  return { ctx, storageRepo, sheetsRepo, ankiRepo, loadingEvents, connectionChanges };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('background.controller', () => {
  const originalBrowser = (globalThis as Record<string, unknown>).browser;
  const originalChrome = (globalThis as Record<string, unknown>).chrome;

  afterEach(() => {
    if (originalBrowser === undefined) {
      delete (globalThis as Record<string, unknown>).browser;
    } else {
      (globalThis as Record<string, unknown>).browser = originalBrowser;
    }
    if (originalChrome === undefined) {
      delete (globalThis as Record<string, unknown>).chrome;
    } else {
      (globalThis as Record<string, unknown>).chrome = originalChrome;
    }
  });

  it('builds Google OAuth implicit grant URL with drive.file + spreadsheets scopes and never client_secret', () => {
    const interactiveUrl = buildGoogleOAuthUrl({
      clientId: 'client-123.apps.googleusercontent.com',
      redirectUri: 'https://ext-id.chromiumapp.org/',
      interactive: true,
    });
    const parsedInteractive = new URL(interactiveUrl);
    expect(parsedInteractive.origin + parsedInteractive.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(parsedInteractive.searchParams.get('response_type')).toBe('token');
    expect(parsedInteractive.searchParams.get('client_id')).toBe('client-123.apps.googleusercontent.com');
    expect(parsedInteractive.searchParams.get('redirect_uri')).toBe('https://ext-id.chromiumapp.org/');
    expect(parsedInteractive.searchParams.get('scope')).toBe(
      'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets',
    );
    expect(parsedInteractive.searchParams.get('prompt')).toBe('consent');
    expect(interactiveUrl.toLowerCase()).not.toContain('client_secret');

    const silentUrl = buildGoogleOAuthUrl({
      clientId: 'client-123.apps.googleusercontent.com',
      redirectUri: 'https://ext-id.chromiumapp.org/',
      interactive: false,
    });
    const parsedSilent = new URL(silentUrl);
    expect(parsedSilent.searchParams.get('prompt')).toBeNull();
  });

  it('parses access_token and expires_in from OAuth redirect hash fragment', () => {
    const result = parseGoogleOAuthHashResponse(
      'https://ext-id.chromiumapp.org/#access_token=ya29.abc123&token_type=Bearer&expires_in=1800',
      1_700_000_000_000,
    );
    expect(result).toEqual({
      ok: true,
      accessToken: 'ya29.abc123',
      expiresAt: 1_700_000_000_000 + 1800 * 1000,
    });
  });

  it('returns error from OAuth redirect hash error or missing token', () => {
    expect(
      parseGoogleOAuthHashResponse(
        'https://ext-id.chromiumapp.org/#error=access_denied&error_description=User%20cancelled',
      ),
    ).toEqual({
      ok: false,
      error: 'access_denied: User cancelled',
    });

    expect(parseGoogleOAuthHashResponse('https://ext-id.chromiumapp.org/#state=xyz')).toEqual({
      ok: false,
      error: 'Google OAuth response did not include an access_token.',
    });
  });

  it('handles DUOVOCAB_GOOGLE_AUTH via identity.launchWebAuthFlow', async () => {
    const launchWebAuthFlow = vi.fn(async () =>
      'https://ext-id.chromiumapp.org/#access_token=tok-xyz&expires_in=3600',
    );
    const deps: BackgroundHandlerDeps = {
      identityApi: {
        getRedirectURL: () => 'https://ext-id.chromiumapp.org/',
        launchWebAuthFlow,
      },
      now: () => 1_000_000,
    };

    const res = await handleBackgroundRequest(
      {
        type: 'DUOVOCAB_GOOGLE_AUTH',
        interactive: true,
        clientId: 'my-client-id',
      },
      deps,
    );

    expect(launchWebAuthFlow).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      ok: true,
      accessToken: 'tok-xyz',
      expiresAt: 1_000_000 + 3600 * 1000,
    });
  });

  it('returns structured error when DUOVOCAB_GOOGLE_AUTH fails or lacks clientId', async () => {
    const missingClient = await handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: '   ' },
      {
        identityApi: {
          getRedirectURL: () => 'https://ext-id.chromiumapp.org/',
          launchWebAuthFlow: vi.fn(),
        },
        defaultClientId: '',
      },
    );
    expect(missingClient).toEqual({
      ok: false,
      error: 'Google OAuth Client ID is not configured.',
    });

    const launchWithDefault = vi.fn(
      async (details: { url: string; interactive: boolean }) => {
        void details;
        return 'https://ext-id.chromiumapp.org/#access_token=tok-default&expires_in=3600';
      },
    );
    const defaultClientRes = await handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: '   ' },
      {
        identityApi: {
          getRedirectURL: () => 'https://ext-id.chromiumapp.org/',
          launchWebAuthFlow: launchWithDefault,
        },
        now: () => 1_000_000,
      },
    );
    expect(defaultClientRes).toEqual({
      ok: true,
      accessToken: 'tok-default',
      expiresAt: 1_000_000 + 3600 * 1000,
    });
    const usedUrl = new URL(launchWithDefault.mock.calls[0]?.[0]?.url ?? '');
    expect(usedUrl.searchParams.get('client_id')).toBe(DEFAULT_GOOGLE_CLIENT_ID);

    const flowRejected = await handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: 'client-1' },
      {
        identityApi: {
          getRedirectURL: () => 'https://ext-id.chromiumapp.org/',
          launchWebAuthFlow: vi.fn(async () => {
            throw new Error('User closed the auth window');
          }),
        },
      },
    );
    expect(flowRejected).toEqual({
      ok: false,
      error: 'User closed the auth window',
    });
  });

  it('handles DUOVOCAB_CHECK_DUOLINGO_AUTH via duolingoRepo.checkAuthAndCourses without opening tabs', async () => {
    const authPayload: DuolingoAuthResponse = {
      authenticated: true,
      userId: '42',
      username: 'learner',
      courses: [
        {
          id: 'DUOLINGO_KO_EN',
          title: 'Korean',
          fromLanguage: 'en',
          learningLanguage: 'ko',
        },
      ],
    };
    const duolingoRepo = createStubDuolingoRepo({
      checkAuthAndCourses: vi.fn(async () => authPayload),
    });

    const res = await handleBackgroundRequest(
      { type: 'DUOVOCAB_CHECK_DUOLINGO_AUTH' },
      { duolingoRepo },
    );

    expect(duolingoRepo.checkAuthAndCourses).toHaveBeenCalledTimes(1);
    expect(res).toEqual(authPayload);
  });

  it('handles DUOVOCAB_FETCH_DUOLINGO via duolingoRepo.fetchLearnedLexemes', async () => {
    const lexemesPayload: DuolingoLexemesResponse = {
      ok: true,
      source: 'api',
      lexemes: [
        {
          word: '사과',
          translation: 'apple',
          fromLanguage: 'en',
          learningLanguage: 'ko',
        },
      ],
    };
    const duolingoRepo = createStubDuolingoRepo({
      fetchLearnedLexemes: vi.fn(async () => lexemesPayload),
    });

    const res = await handleBackgroundRequest(
      {
        type: 'DUOVOCAB_FETCH_DUOLINGO',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      { duolingoRepo },
    );

    expect(duolingoRepo.fetchLearnedLexemes).toHaveBeenCalledWith(
      'en',
      'ko',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(res).toEqual(lexemesPayload);
  });

  it('registers browser.runtime.onMessage and chrome.runtime.onMessage listeners safely', async () => {
    let browserListener: ((msg: unknown) => Promise<unknown> | undefined) | undefined;
    (globalThis as Record<string, unknown>).browser = {
      runtime: {
        onMessage: {
          addListener: (fn: (msg: unknown) => Promise<unknown> | undefined) => {
            browserListener = fn;
          },
        },
      },
    };

    const duolingoRepo = createStubDuolingoRepo({
      checkAuthAndCourses: vi.fn(async (): Promise<DuolingoAuthResponse> => ({
        authenticated: false,
        reason: 'logged_out',
        message: 'Logged out',
      })),
    });

    registerBackgroundMessageListener({ duolingoRepo });
    expect(browserListener).toBeDefined();
    expect(browserListener!({ type: 'UNRELATED_MSG' })).toBeUndefined();
    const browserReply = await browserListener!({ type: 'DUOVOCAB_CHECK_DUOLINGO_AUTH' });
    expect(browserReply).toEqual({
      authenticated: false,
      reason: 'logged_out',
      message: 'Logged out',
    });

    delete (globalThis as Record<string, unknown>).browser;

    let chromeListener:
      | ((msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => boolean)
      | undefined;
    (globalThis as Record<string, unknown>).chrome = {
      runtime: {
        onMessage: {
          addListener: (
            fn: (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => boolean,
          ) => {
            chromeListener = fn;
          },
        },
      },
    };

    registerBackgroundMessageListener({ duolingoRepo });
    expect(chromeListener).toBeDefined();
    const sendResponse = vi.fn();
    expect(chromeListener!({ type: 'UNRELATED_MSG' }, {}, sendResponse)).toBe(false);
    expect(chromeListener!({ type: 'DUOVOCAB_CHECK_DUOLINGO_AUTH' }, {}, sendResponse)).toBe(true);
    await flushMicrotasks();
    expect(sendResponse).toHaveBeenCalledWith({
      authenticated: false,
      reason: 'logged_out',
      message: 'Logged out',
    });
  });
});

describe('SettingsController', () => {
  it('initializes settings and connections with CSV/XLSX/APKG/TSV export order', async () => {
    const { ctx } = createTestContext();
    const controller = new SettingsController(ctx);

    const state = await controller.init();
    expect(state.settings.ankiDeckTitle).toBe('Duovocab');
    expect(state.settings.simplifyRomanization).toBe(false);
    expect(state.settings.disableRomanization).toBe(false);
    expect(state.settings.exportOptions).toEqual([
      { format: 'csv', visible: true },
      { format: 'xlsx', visible: true },
      { format: 'apkg', visible: true },
      { format: 'tsv', visible: false },
    ]);
    expect('googleClientId' in state.settings).toBe(false);
    expect('hideHomeConnections' in state.settings).toBe(false);
  });

  it('persists romanization and ankiDeckTitle (defaulting empty to Duovocab) without rewriting Sheet/Anki', async () => {
    const { ctx, storageRepo, sheetsRepo, ankiRepo } = createTestContext();
    const controller = new SettingsController(ctx);
    await controller.init();

    await controller.updateSetting({
      simplifyRomanization: true,
      disableRomanization: true,
      ankiDeckTitle: '   My Korean Deck   ',
    });

    let stored = await storageRepo.getSettings();
    expect(stored.simplifyRomanization).toBe(true);
    expect(stored.disableRomanization).toBe(true);
    expect(stored.ankiDeckTitle).toBe('My Korean Deck');

    await controller.updateSetting({ ankiDeckTitle: '   ' });
    stored = await storageRepo.getSettings();
    expect(stored.ankiDeckTitle).toBe('Duovocab');

    expect(sheetsRepo.writeSanitizedSheet).not.toHaveBeenCalled();
    expect(ankiRepo.updateNoteFields).not.toHaveBeenCalled();
  });

  it('toggles export visibility and reorders export options while preserving all 4 formats', async () => {
    const { ctx, storageRepo } = createTestContext();
    const controller = new SettingsController(ctx);
    await controller.init();

    await controller.toggleExportVisibility('tsv');
    await controller.reorderExport('tsv', 'up');
    await controller.reorderExport('csv', 'up'); // boundary no-op

    const stored = await storageRepo.getSettings();
    expect(stored.exportOptions).toEqual([
      { format: 'csv', visible: true },
      { format: 'xlsx', visible: true },
      { format: 'tsv', visible: true },
      { format: 'apkg', visible: true },
    ]);

    await controller.reorderExport('csv', 'down');
    const afterDown = await storageRepo.getSettings();
    expect(afterDown.exportOptions.map((o) => o.format)).toEqual(['xlsx', 'csv', 'tsv', 'apkg']);
  });

  it('disconnects Google and Anki and notifies onConnectionsChanged', async () => {
    const backend = createMemoryStorageBackend({
      duovocab_connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok-1',
        googleTokenExpiresAt: Date.now() + 60_000,
        googleSpreadsheetId: 'sheet-1',
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const { ctx, storageRepo, connectionChanges } = createTestContext({ storageBackend: backend });
    const controller = new SettingsController(ctx);
    await controller.init();

    await controller.disconnectGoogle();
    let conn = await storageRepo.getConnectionState();
    expect(conn.googleSheetsConnected).toBe(false);
    expect(conn.googleAccessToken).toBeUndefined();
    expect(connectionChanges.at(-1)?.googleSheetsConnected).toBe(false);

    await controller.disconnectAnki();
    conn = await storageRepo.getConnectionState();
    expect(conn.ankiConnectConnected).toBe(false);
    expect(connectionChanges.at(-1)?.ankiConnectConnected).toBe(false);
  });

  it('clears stale statusMessage on init(), updateSetting(), toggleExportVisibility(), and reorderExport()', async () => {
    const backend = createMemoryStorageBackend({
      duovocab_connections: {
        googleSheetsConnected: false,
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const { ctx } = createTestContext({ storageBackend: backend });
    const controller = new SettingsController(ctx);
    await controller.init();

    await controller.disconnectAnki();
    expect(controller.getState().statusMessage).toMatch(/Disconnected from AnkiConnect/i);

    await controller.updateSetting({ simplifyRomanization: true });
    expect(controller.getState().statusMessage).toBeUndefined();

    await controller.disconnectAnki();
    expect(controller.getState().statusMessage).toMatch(/Disconnected from AnkiConnect/i);

    await controller.toggleExportVisibility('tsv');
    expect(controller.getState().statusMessage).toBeUndefined();

    await controller.disconnectAnki();
    expect(controller.getState().statusMessage).toMatch(/Disconnected from AnkiConnect/i);

    await controller.reorderExport('tsv', 'up');
    expect(controller.getState().statusMessage).toBeUndefined();

    await controller.disconnectAnki();
    expect(controller.getState().statusMessage).toMatch(/Disconnected from AnkiConnect/i);

    await controller.init();
    expect(controller.getState().statusMessage).toBeUndefined();
  });

  it('handles storageRepo.saveSettings failures gracefully in toggleExportVisibility and reorderExport without unhandled rejection', async () => {
    const { ctx, storageRepo, loadingEvents } = createTestContext();
    const controller = new SettingsController(ctx);
    await controller.init();

    vi.spyOn(storageRepo, 'saveSettings').mockRejectedValue(new Error('Storage quota exceeded'));

    const toggleState = await controller.toggleExportVisibility('tsv');
    expect(toggleState.errorMessage).toBe('Storage quota exceeded');
    expect(toggleState.statusMessage).toBeUndefined();
    expect(loadingEvents.at(-1)).toEqual({
      loading: false,
      error: 'Storage quota exceeded',
    });

    const reorderState = await controller.reorderExport('tsv', 'up');
    expect(reorderState.errorMessage).toBe('Storage quota exceeded');
    expect(reorderState.statusMessage).toBeUndefined();
    expect(loadingEvents.at(-1)).toEqual({
      loading: false,
      error: 'Storage quota exceeded',
    });
  });
});

describe('SettingsView', () => {
  it('renders separated accordion sections with concise copy, no OAuth or hideHomeConnections UI, and prevents XSS', async () => {
    const backend = createMemoryStorageBackend({
      duovocab_settings: {
        simplifyRomanization: false,
        disableRomanization: false,
        ankiDeckTitle: '<img src=x onerror=alert(1)>',
        exportOptions: [
          { format: 'csv', visible: true },
          { format: 'xlsx', visible: true },
          { format: 'apkg', visible: true },
          { format: 'tsv', visible: false },
        ],
        includeNonDuolingoWords: true,
      },
      duovocab_connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok',
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });

    const { ctx } = createTestContext({ storageBackend: backend });
    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSettingsView(ctx);
    view.mount(container);
    await flushMicrotasks();

    // Removed sections/controls must not exist
    expect(container.querySelector('#input-google-client-id')).toBeNull();
    expect(container.querySelector('#google-redirect-url')).toBeNull();
    expect(container.querySelector('#chk-hide-home-connections')).toBeNull();
    expect(container.querySelector('#settings-connections')).toBeNull();
    expect(container.textContent).not.toMatch(/Google OAuth Configuration/i);
    expect(container.textContent).not.toMatch(/Connections Display/i);
    expect(container.textContent).not.toContain('Simplify Korean romanization');

    // Six separate accordion sections
    const accordionSections = Array.from(
      container.querySelectorAll('section.panel-section.accordion[data-accordion-id]'),
    ) as HTMLElement[];
    expect(accordionSections.map((s) => s.dataset.accordionId)).toEqual([
      'settings.romanization',
      'settings.anki',
      'settings.export',
      'settings.accounts',
      'settings.feedback',
      'settings.attribution',
    ]);

    const romSection = container.querySelector('section[data-accordion-id="settings.romanization"]')!;
    const ankiSection = container.querySelector('section[data-accordion-id="settings.anki"]')!;
    const exportSection = container.querySelector('section[data-accordion-id="settings.export"]')!;
    const accountsSection = container.querySelector('section[data-accordion-id="settings.accounts"]')!;

    // Romanization copy & controls
    expect(romSection.querySelector('.accordion-title')?.textContent).toBe('Romanization');
    expect(romSection.querySelector('#chk-simplify-romanization')).not.toBeNull();
    expect(romSection.querySelector('#chk-disable-romanization')).not.toBeNull();
    expect(romSection.textContent).toContain('Simplify romanization');
    expect(romSection.textContent).toContain('Disable romanization');
    expect(romSection.textContent).toContain('Applies on next Sanitize or Sync.');

    // Anki section isolated from Exports
    expect(ankiSection.querySelector('.accordion-title')?.textContent).toBe('Anki');
    const deckInput = ankiSection.querySelector('#input-anki-deck') as HTMLInputElement;
    expect(deckInput.value).toBe('<img src=x onerror=alert(1)>');
    expect(ankiSection.querySelector('label[for="input-anki-deck"]')?.textContent).toContain('Deck title');
    expect(ankiSection.querySelector('#export-options-list')).toBeNull();
    expect(container.querySelectorAll('img')).toHaveLength(0);

    // Exports section isolated from Anki, concise format labels
    expect(exportSection.querySelector('.accordion-title')?.textContent).toBe('Exports');
    expect(exportSection.querySelector('#input-anki-deck')).toBeNull();
    const exportList = exportSection.querySelector('#export-options-list') as HTMLElement;
    expect(exportList).not.toBeNull();
    const labelTexts = Array.from(exportList.querySelectorAll('li.export-option-item label span')).map(
      (el) => el.textContent,
    );
    expect(labelTexts).toEqual(['CSV', 'XLSX', 'APKG', 'TSV']);
    const tsvCheckbox = exportList.querySelector(
      'input[type="checkbox"][data-format="tsv"]',
    ) as HTMLInputElement;
    expect(tsvCheckbox.checked).toBe(false);

    // Accounts section
    expect(accountsSection.querySelector('.accordion-title')?.textContent).toBe('Accounts');
    const btnDisconnectGoogle = accountsSection.querySelector('#btn-disconnect-google') as HTMLButtonElement;
    const btnDisconnectAnki = accountsSection.querySelector('#btn-disconnect-anki') as HTMLButtonElement;
    expect(btnDisconnectGoogle.hidden).toBe(false);
    expect(btnDisconnectAnki.hidden).toBe(false);
    expect(btnDisconnectGoogle.textContent).toBe('Disconnect Google Sheets');
    expect(btnDisconnectAnki.textContent).toBe('Disconnect Anki');
    expect(btnDisconnectGoogle.classList.contains('btn-title-case')).toBe(true);
    expect(btnDisconnectAnki.classList.contains('btn-title-case')).toBe(true);

    view.unmount();
    container.remove();
  });

  it('shows concise empty state in Accounts and persists each accordion state independently', async () => {
    const backend = createMemoryStorageBackend({
      duovocab_connections: {
        googleSheetsConnected: false,
        ankiConnectConnected: false,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const { ctx, storageRepo } = createTestContext({ storageBackend: backend });
    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSettingsView(ctx);
    view.mount(container);
    await flushMicrotasks();

    const accountsSection = container.querySelector('section[data-accordion-id="settings.accounts"]')!;
    expect(accountsSection.textContent).toContain('No accounts connected.');

    // Verify ARIA contract and default expanded state on all accordions
    const ankiSection = container.querySelector('section[data-accordion-id="settings.anki"]') as HTMLElement;
    const ankiTrigger = ankiSection.querySelector('h2.accordion-heading > button.accordion-trigger') as HTMLButtonElement;
    const ankiPanelId = ankiTrigger.getAttribute('aria-controls')!;
    const ankiPanel = ankiSection.querySelector(`#${ankiPanelId}`) as HTMLElement;
    expect(ankiPanel.classList.contains('accordion-panel')).toBe(true);
    expect(ankiTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(ankiPanel.hidden).toBe(false);
    expect(ankiSection.classList.contains('is-collapsed')).toBe(false);

    // Collapse Anki and Exports, leave Romanization and Accounts expanded
    ankiTrigger.click();
    const exportSection = container.querySelector('section[data-accordion-id="settings.export"]') as HTMLElement;
    const exportTrigger = exportSection.querySelector('button.accordion-trigger') as HTMLButtonElement;
    exportTrigger.click();
    await flushMicrotasks();

    expect(ankiTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(ankiPanel.hidden).toBe(true);
    expect(ankiSection.classList.contains('is-collapsed')).toBe(true);
    expect(exportTrigger.getAttribute('aria-expanded')).toBe('false');

    const stored = await storageRepo.getAccordionStates();
    expect(stored['settings.anki']).toBe(false);
    expect(stored['settings.export']).toBe(false);

    // Remount fresh view and verify persisted states restore independently
    view.unmount();
    const remountedView = createSettingsView(ctx);
    remountedView.mount(container);
    await flushMicrotasks();

    const getStateFor = (id: string): { expanded: string | null; hidden: boolean; collapsed: boolean } => {
      const sec = container.querySelector(`section[data-accordion-id="${id}"]`) as HTMLElement;
      const btn = sec.querySelector('button.accordion-trigger') as HTMLButtonElement;
      const panel = sec.querySelector('.accordion-panel') as HTMLElement;
      return {
        expanded: btn.getAttribute('aria-expanded'),
        hidden: panel.hidden,
        collapsed: sec.classList.contains('is-collapsed'),
      };
    };

    expect(getStateFor('settings.romanization')).toEqual({ expanded: 'true', hidden: false, collapsed: false });
    expect(getStateFor('settings.anki')).toEqual({ expanded: 'false', hidden: true, collapsed: true });
    expect(getStateFor('settings.export')).toEqual({ expanded: 'false', hidden: true, collapsed: true });
    expect(getStateFor('settings.accounts')).toEqual({ expanded: 'true', hidden: false, collapsed: false });

    remountedView.unmount();
    container.remove();
  });

  it('reorders export formats in the Exports section and does not let stale accordion hydration overwrite an early user toggle', async () => {
    const { ctx, storageRepo } = createTestContext();
    let resolveAccordionRead!: (value: Record<string, boolean>) => void;
    vi.spyOn(storageRepo, 'getAccordionStates').mockImplementation(
      () => new Promise<Record<string, boolean>>((resolve) => {
        resolveAccordionRead = resolve;
      }),
    );
    const setAccordionSpy = vi.spyOn(storageRepo, 'setAccordionState');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = createSettingsView(ctx);
    view.mount(container);

    // Toggle before initial getAccordionStates resolves
    const romSection = container.querySelector('section[data-accordion-id="settings.romanization"]') as HTMLElement;
    const romTrigger = romSection.querySelector('button.accordion-trigger') as HTMLButtonElement;
    romTrigger.click();
    expect(romTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(setAccordionSpy).toHaveBeenCalledWith('settings.romanization', false);

    // Resolve stale read claiming romanization was expanded
    resolveAccordionRead({ 'settings.romanization': true, 'settings.anki': false });
    await flushMicrotasks();

    // User's manual toggle wins for Romanization, while Anki applies from storage
    expect(romTrigger.getAttribute('aria-expanded')).toBe('false');
    const ankiTrigger = container.querySelector(
      'section[data-accordion-id="settings.anki"] button.accordion-trigger',
    ) as HTMLButtonElement;
    expect(ankiTrigger.getAttribute('aria-expanded')).toBe('false');

    // Reorder TSV up in Exports
    const moveTsvUp = container.querySelector(
      'button[data-action="move-up"][data-format="tsv"]',
    ) as HTMLButtonElement;
    moveTsvUp.click();
    await flushMicrotasks();

    const orderedFormats = Array.from(
      container.querySelectorAll('#export-options-list li.export-option-item'),
    ).map((li) => (li as HTMLElement).dataset.format);
    expect(orderedFormats).toEqual(['csv', 'xlsx', 'tsv', 'apkg']);

    view.unmount();
    container.remove();
  });

  it('hides Romanization section for Roman-script courses, shows it for non-Roman courses reactively, and renders SVG arrow buttons in Exports', async () => {
    let activeCourse: DuolingoCourse | null = {
      id: 'DUOLINGO_DE_EN',
      title: 'German',
      fromLanguage: 'en',
      learningLanguage: 'de',
    };
    const { ctx } = createTestContext({
      getActiveCourse: () => activeCourse,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = createSettingsView(ctx) as ReturnType<typeof createSettingsView> & {
      refreshForCourse(): void;
    };
    view.mount(container);
    await flushMicrotasks();

    const romSection = container.querySelector(
      'section[data-accordion-id="settings.romanization"]',
    ) as HTMLElement;
    expect(romSection.hidden).toBe(true);
    expect(romSection.classList.contains('is-hidden')).toBe(true);

    // Export order buttons use accessible inline SVG arrows with no "Up"/"Down" text
    const moveCsvUp = container.querySelector(
      '#export-options-list button[data-action="move-up"][data-format="csv"]',
    ) as HTMLButtonElement;
    const moveCsvDown = container.querySelector(
      '#export-options-list button[data-action="move-down"][data-format="csv"]',
    ) as HTMLButtonElement;
    expect(moveCsvUp.classList.contains('export-order-btn')).toBe(true);
    expect(moveCsvDown.classList.contains('export-order-btn')).toBe(true);
    expect(moveCsvUp.textContent?.trim()).toBe('');
    expect(moveCsvDown.textContent?.trim()).toBe('');
    expect(moveCsvUp.getAttribute('aria-label')).toBe('Move CSV up');
    expect(moveCsvUp.getAttribute('title')).toBe('Move CSV up');
    expect(moveCsvDown.getAttribute('aria-label')).toBe('Move CSV down');
    expect(moveCsvDown.getAttribute('title')).toBe('Move CSV down');
    expect(moveCsvUp.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(moveCsvDown.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    // Switch to non-Roman course (Korean) -> Romanization section appears immediately
    activeCourse = {
      id: 'DUOLINGO_KO_EN',
      title: 'Korean',
      fromLanguage: 'en',
      learningLanguage: 'ko',
    };
    view.refreshForCourse();
    expect(romSection.hidden).toBe(false);
    expect(romSection.classList.contains('is-hidden')).toBe(false);

    // Switch back to Roman course (Spanish) -> hides again
    activeCourse = {
      id: 'DUOLINGO_ES_EN',
      title: 'Spanish',
      fromLanguage: 'en',
      learningLanguage: 'es',
    };
    view.refreshForCourse();
    expect(romSection.hidden).toBe(true);

    // No active course -> visible fallback
    activeCourse = null;
    view.refreshForCourse();
    expect(romSection.hidden).toBe(false);

    view.unmount();
    container.remove();
  });

  it('hides #tab-spreadsheet immediately when disconnecting Google from Settings inside popup shell', async () => {
    document.body.innerHTML = `
      <div id="app">
        <div id="global-loading" hidden><span id="global-loading-label"></span></div>
        <button id="tab-home" type="button"></button>
        <button id="tab-spreadsheet" type="button" hidden></button>
        <button id="tab-settings" type="button"></button>
        <div id="global-error" hidden></div>
        <section id="tab-panel"></section>
      </div>
    `;

    const backend = createMemoryStorageBackend({
      duovocab_connections: {
        googleSheetsConnected: true,
        googleAccessToken: 'tok-live',
        ankiConnectConnected: false,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });

    const storageRepo = new StorageRepository(backend);
    const shell = await initPopupShell(document, {
      storageRepo,
      duolingoRepo: createStubDuolingoRepo(),
      sheetsRepo: createStubSheetsRepo(),
      ankiRepo: createStubAnkiRepo(),
      createSettingsView: (shellCtx) => createSettingsView(shellCtx),
    });

    const tabSpreadsheet = document.getElementById('tab-spreadsheet') as HTMLButtonElement;
    expect(tabSpreadsheet.hidden).toBe(false);

    shell.switchTab('settings');
    await flushMicrotasks();

    const btnDisconnectGoogle = document.getElementById('btn-disconnect-google') as HTMLButtonElement;
    expect(btnDisconnectGoogle.hidden).toBe(false);
    btnDisconnectGoogle.click();
    await flushMicrotasks();

    expect(tabSpreadsheet.hidden).toBe(true);
    shell.destroy();
    document.body.innerHTML = '';
  });

  it('cleans up DOM listeners on unmount() and preserves export-list focus during toggle and reorder', async () => {
    const { ctx, storageRepo } = createTestContext();
    const saveSpy = vi.spyOn(storageRepo, 'saveSettings');
    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSettingsView(ctx);
    view.mount(container);
    await flushMicrotasks();

    const tsvCheckbox = container.querySelector(
      '#export-options-list input[type="checkbox"][data-format="tsv"]',
    ) as HTMLInputElement;
    tsvCheckbox.focus();
    tsvCheckbox.checked = true;
    tsvCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();

    expect(
      container.querySelector('#export-options-list input[type="checkbox"][data-format="tsv"]'),
    ).toBe(tsvCheckbox);
    expect(document.activeElement).toBe(tsvCheckbox);

    const moveTsvUp = container.querySelector(
      '#export-options-list button[data-action="move-up"][data-format="tsv"]',
    ) as HTMLButtonElement;
    moveTsvUp.focus();
    moveTsvUp.click();
    await flushMicrotasks();

    expect(
      container.querySelector('#export-options-list button[data-action="move-up"][data-format="tsv"]'),
    ).toBe(moveTsvUp);
    expect(document.activeElement).toBe(moveTsvUp);

    const chkSimplify = container.querySelector('#chk-simplify-romanization') as HTMLInputElement;
    const callsBeforeUnmount = saveSpy.mock.calls.length;

    view.unmount();
    chkSimplify.checked = true;
    chkSimplify.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();

    expect(saveSpy.mock.calls.length).toBe(callsBeforeUnmount);
    container.remove();
  });

  it('renders Feedback & Support and Attribution sections with safe external links, inline icons, and independent accordion persistence', async () => {
    const { ctx, storageRepo } = createTestContext();
    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSettingsView(ctx);
    view.mount(container);
    await flushMicrotasks();

    const feedbackSection = container.querySelector(
      'section[data-accordion-id="settings.feedback"]',
    ) as HTMLElement;
    const attributionSection = container.querySelector(
      'section[data-accordion-id="settings.attribution"]',
    ) as HTMLElement;
    expect(feedbackSection).not.toBeNull();
    expect(attributionSection).not.toBeNull();

    expect(feedbackSection.querySelector('.accordion-title')?.textContent).toBe('Feedback & Support');
    const feedbackBtn = feedbackSection.querySelector('#btn-send-feedback') as HTMLAnchorElement;
    expect(feedbackBtn).not.toBeNull();
    expect(feedbackBtn.tagName).toBe('A');
    expect(feedbackBtn.textContent).toBe('Send Feedback');
    expect(feedbackBtn.getAttribute('href')).toBe('https://github.com/ricky-kiva/duovocab/issues/new');
    expect(feedbackBtn.getAttribute('target')).toBe('_blank');
    expect(feedbackBtn.getAttribute('rel')).toBe('noopener noreferrer');

    expect(attributionSection.querySelector('.accordion-title')?.textContent).toBe('Attribution');

    const expectedSocials = [
      { label: 'GitHub', href: 'https://github.com/ricky-kiva/' },
      { label: 'LinkedIn', href: 'https://www.linkedin.com/in/ricky-fadel/' },
      { label: 'Instagram', href: 'https://www.instagram.com/r.ckyslash/' },
    ];
    for (const social of expectedSocials) {
      const link = attributionSection.querySelector(
        `a.attribution-icon-link[aria-label="${social.label}"]`,
      ) as HTMLAnchorElement;
      expect(link).not.toBeNull();
      expect(link.getAttribute('href')).toBe(social.href);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }

    const coffeeLink = attributionSection.querySelector('a.attribution-coffee-link') as HTMLAnchorElement;
    expect(coffeeLink).not.toBeNull();
    expect(coffeeLink.getAttribute('href')).toBe('https://ko-fi.com/rickyslash');
    expect(coffeeLink.getAttribute('target')).toBe('_blank');
    expect(coffeeLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(coffeeLink.getAttribute('aria-label')?.toLowerCase()).toContain('coffee');
    expect(coffeeLink.textContent).toContain('Buy me a');
    expect(coffeeLink.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    const creditLine = attributionSection.querySelector('.attribution-credit') as HTMLElement;
    expect(creditLine).not.toBeNull();
    expect(creditLine.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(creditLine.textContent?.replace(/\s+/g, ' ').trim()).toBe('Made with by Rickyslash');
    const authorLink = creditLine.querySelector('a') as HTMLAnchorElement;
    expect(authorLink).not.toBeNull();
    expect(authorLink.textContent).toBe('Rickyslash');
    expect(authorLink.getAttribute('href')).toBe('https://rickyslash.my.id/');
    expect(authorLink.getAttribute('target')).toBe('_blank');
    expect(authorLink.getAttribute('rel')).toBe('noopener noreferrer');

    // Persist feedback collapse independently from attribution
    const feedbackTrigger = feedbackSection.querySelector('button.accordion-trigger') as HTMLButtonElement;
    feedbackTrigger.click();
    await flushMicrotasks();

    const stored = await storageRepo.getAccordionStates();
    expect(stored['settings.feedback']).toBe(false);
    expect(stored['settings.attribution']).toBeUndefined();

    view.unmount();
    const remounted = createSettingsView(ctx);
    remounted.mount(container);
    await flushMicrotasks();

    const nextFeedbackTrigger = container.querySelector(
      'section[data-accordion-id="settings.feedback"] button.accordion-trigger',
    ) as HTMLButtonElement;
    const nextAttributionTrigger = container.querySelector(
      'section[data-accordion-id="settings.attribution"] button.accordion-trigger',
    ) as HTMLButtonElement;
    expect(nextFeedbackTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(nextAttributionTrigger.getAttribute('aria-expanded')).toBe('true');

    remounted.unmount();
    container.remove();
  });
});
