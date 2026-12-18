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
import type { ConnectionState } from '../src/models/settings';
import type { BackgroundGoogleAuthResponse, BackgroundRequest, OperationStatus } from '../src/models/sync';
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
      error: expect.stringMatching(/Client ID/i),
    });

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

    expect(duolingoRepo.fetchLearnedLexemes).toHaveBeenCalledWith('en', 'ko');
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
  it('initializes settings, connections, and redirectUrl safely', async () => {
    const { ctx } = createTestContext();
    const controller = new SettingsController(ctx, {
      getRedirectUrl: () => 'https://abc123.chromiumapp.org/',
      defaultGoogleClientId: '',
    });

    const state = await controller.init();
    expect(state.settings.ankiDeckTitle).toBe('Duovocab');
    expect(state.settings.simplifyRomanization).toBe(false);
    expect(state.settings.disableRomanization).toBe(false);
    expect(state.settings.exportOptions).toEqual([
      { format: 'apkg', visible: true },
      { format: 'csv', visible: true },
      { format: 'xlsx', visible: true },
      { format: 'tsv', visible: false },
    ]);
    expect(state.redirectUrl).toBe('https://abc123.chromiumapp.org/');
  });

  it('persists romanization, ankiDeckTitle (defaulting empty to Duovocab), hideHomeConnections, and googleClientId without rewriting Sheet/Anki', async () => {
    const { ctx, storageRepo, sheetsRepo, ankiRepo } = createTestContext();
    const controller = new SettingsController(ctx, {
      getRedirectUrl: () => 'https://ext.chromiumapp.org/',
    });
    await controller.init();

    await controller.updateSetting({
      simplifyRomanization: true,
      disableRomanization: true,
      ankiDeckTitle: '   My Korean Deck   ',
      hideHomeConnections: true,
      googleClientId: '  custom-client.apps.googleusercontent.com  ',
    });

    let stored = await storageRepo.getSettings();
    expect(stored.simplifyRomanization).toBe(true);
    expect(stored.disableRomanization).toBe(true);
    expect(stored.ankiDeckTitle).toBe('My Korean Deck');
    expect(stored.hideHomeConnections).toBe(true);
    expect(stored.googleClientId).toBe('custom-client.apps.googleusercontent.com');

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
    await controller.reorderExport('apkg', 'up'); // boundary no-op

    const stored = await storageRepo.getSettings();
    expect(stored.exportOptions).toEqual([
      { format: 'apkg', visible: true },
      { format: 'csv', visible: true },
      { format: 'tsv', visible: true },
      { format: 'xlsx', visible: true },
    ]);

    await controller.reorderExport('apkg', 'down');
    const afterDown = await storageRepo.getSettings();
    expect(afterDown.exportOptions.map((o) => o.format)).toEqual(['csv', 'apkg', 'tsv', 'xlsx']);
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

  it('connects Google and Anki from Settings when requested', async () => {
    const sendBackgroundMessage = vi.fn(
      async (): Promise<BackgroundGoogleAuthResponse> => ({
        ok: true,
        accessToken: 'fresh-token',
        expiresAt: 2_000_000,
      }),
    ) as <T>(req: BackgroundRequest) => Promise<T>;

    const { ctx, storageRepo, connectionChanges } = createTestContext({
      sendBackgroundMessage,
    });
    const controller = new SettingsController(ctx, {
      defaultGoogleClientId: 'env-client-id',
    });
    await controller.init();

    await controller.connectGoogle();
    expect(sendBackgroundMessage).toHaveBeenCalledWith({
      type: 'DUOVOCAB_GOOGLE_AUTH',
      interactive: true,
      clientId: 'env-client-id',
    });
    let conn = await storageRepo.getConnectionState();
    expect(conn.googleSheetsConnected).toBe(true);
    expect(conn.googleAccessToken).toBe('fresh-token');
    expect(connectionChanges.at(-1)?.googleSheetsConnected).toBe(true);

    await controller.connectAnki();
    conn = await storageRepo.getConnectionState();
    expect(conn.ankiConnectConnected).toBe(true);
    expect(connectionChanges.at(-1)?.ankiConnectConnected).toBe(true);
  });

  it('uses safe redirectUrl fallback when identity API is unavailable and handles connect errors', async () => {
    const ankiRepo = createStubAnkiRepo({
      checkConnection: vi.fn(async () => null),
    });
    const { ctx } = createTestContext({ ankiRepo });
    const controller = new SettingsController(ctx, { defaultGoogleClientId: '' });
    const state = await controller.init();

    expect(state.redirectUrl.length).toBeGreaterThan(0);

    const googleRes = await controller.connectGoogle();
    expect(googleRes.errorMessage).toMatch(/Client ID/i);

    const ankiRes = await controller.connectAnki();
    expect(ankiRes.errorMessage).toMatch(/AnkiConnect/i);
  });

  it('clears stale statusMessage on init(), updateSetting(), toggleExportVisibility(), and reorderExport()', async () => {
    const { ctx } = createTestContext();
    const controller = new SettingsController(ctx);
    await controller.init();

    await controller.connectAnki();
    expect(controller.getState().statusMessage).toMatch(/Connected to AnkiConnect/i);

    await controller.updateSetting({ simplifyRomanization: true });
    expect(controller.getState().statusMessage).toBeUndefined();

    await controller.connectAnki();
    expect(controller.getState().statusMessage).toMatch(/Connected to AnkiConnect/i);

    await controller.toggleExportVisibility('tsv');
    expect(controller.getState().statusMessage).toBeUndefined();

    await controller.connectAnki();
    expect(controller.getState().statusMessage).toMatch(/Connected to AnkiConnect/i);

    await controller.reorderExport('tsv', 'up');
    expect(controller.getState().statusMessage).toBeUndefined();

    await controller.connectAnki();
    expect(controller.getState().statusMessage).toMatch(/Connected to AnkiConnect/i);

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
  it('renders all required controls, notes, export options, and OAuth config safely without innerHTML XSS', async () => {
    const backend = createMemoryStorageBackend({
      duovocab_settings: {
        simplifyRomanization: false,
        disableRomanization: false,
        ankiDeckTitle: '<img src=x onerror=alert(1)>',
        exportOptions: [
          { format: 'apkg', visible: true },
          { format: 'csv', visible: true },
          { format: 'xlsx', visible: true },
          { format: 'tsv', visible: false },
        ],
        hideHomeConnections: false,
        includeNonDuolingoWords: true,
        googleClientId: 'client-abc',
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

    const view = createSettingsView(ctx, {
      getRedirectUrl: () => 'https://ext-redirect.chromiumapp.org/',
    });
    view.mount(container);
    await flushMicrotasks();

    expect(container.querySelector('#chk-simplify-romanization')).not.toBeNull();
    expect(container.querySelector('#chk-disable-romanization')).not.toBeNull();
    expect(container.textContent).toContain('Takes effect on next Sanitize or Sync');
    expect(container.textContent).toMatch(/Roman-script/i);

    const deckInput = container.querySelector('#input-anki-deck') as HTMLInputElement;
    expect(deckInput.value).toBe('<img src=x onerror=alert(1)>');
    expect(container.querySelectorAll('img')).toHaveLength(0);

    const exportList = container.querySelector('#export-options-list') as HTMLElement;
    expect(exportList).not.toBeNull();
    const tsvCheckbox = exportList.querySelector(
      'input[type="checkbox"][data-format="tsv"]',
    ) as HTMLInputElement;
    expect(tsvCheckbox.checked).toBe(false);

    const hideHomeChk = container.querySelector('#chk-hide-home-connections') as HTMLInputElement;
    const settingsConnections = container.querySelector('#settings-connections') as HTMLElement;
    expect(hideHomeChk.checked).toBe(false);
    expect(settingsConnections.hidden).toBe(true);

    const clientIdInput = container.querySelector('#input-google-client-id') as HTMLInputElement;
    expect(clientIdInput.value).toBe('client-abc');
    const redirectBox = container.querySelector('#google-redirect-url') as HTMLElement;
    expect(redirectBox.textContent).toBe('https://ext-redirect.chromiumapp.org/');

    const btnDisconnectGoogle = container.querySelector('#btn-disconnect-google') as HTMLButtonElement;
    const btnDisconnectAnki = container.querySelector('#btn-disconnect-anki') as HTMLButtonElement;
    expect(btnDisconnectGoogle.hidden).toBe(false);
    expect(btnDisconnectAnki.hidden).toBe(false);

    view.unmount();
    container.remove();
  });

  it('renders disconnected connection buttons in #settings-connections when hideHomeConnections is checked', async () => {
    const backend = createMemoryStorageBackend({
      duovocab_settings: {
        hideHomeConnections: false,
      },
      duovocab_connections: {
        googleSheetsConnected: false,
        ankiConnectConnected: false,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const { ctx } = createTestContext({ storageBackend: backend });
    const container = document.createElement('div');
    document.body.appendChild(container);

    const view = createSettingsView(ctx);
    view.mount(container);
    await flushMicrotasks();

    const hideHomeChk = container.querySelector('#chk-hide-home-connections') as HTMLInputElement;
    const settingsConnections = container.querySelector('#settings-connections') as HTMLElement;
    expect(settingsConnections.hidden).toBe(true);

    hideHomeChk.checked = true;
    hideHomeChk.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    expect(settingsConnections.hidden).toBe(false);
    expect(settingsConnections.textContent).toContain('Connect Google Sheets');
    expect(settingsConnections.textContent).toContain('Connect AnkiConnect');

    const moveTsvUp = container.querySelector(
      'button[data-action="move-up"][data-format="tsv"]',
    ) as HTMLButtonElement;
    moveTsvUp.click();
    await flushMicrotasks();

    const orderedFormats = Array.from(
      container.querySelectorAll('#export-options-list li.export-option-item'),
    ).map((li) => (li as HTMLElement).dataset.format);
    expect(orderedFormats).toEqual(['apkg', 'csv', 'tsv', 'xlsx']);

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
});
