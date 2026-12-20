import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_SESSION_EXPIRED_MESSAGE,
  toFriendlyGoogleAuthError,
  type BackgroundGoogleAuthResponse,
  type BackgroundJobResponse,
  type BackgroundJobsStatusResponse,
} from '../src/models/sync';
import {
  FIREFOX_OAUTH_REDIRECT_URI,
  extractExtensionSenderTabId,
  handleBackgroundRequest,
  type TabsOAuthApiLike,
  type TabsOAuthChangeInfo,
  type TabsOAuthTab,
} from '../src/controllers/background.controller';
import { StorageRepository, type StorageBackend } from '../src/repositories/storage.repo';
import type { AnkiRepository } from '../src/repositories/anki.repo';
import type { DuolingoRepository } from '../src/repositories/duolingo.repo';
import type { SheetsRepository } from '../src/repositories/sheets.repo';
import { SyncService } from '../src/services/sync.service';

function createMemoryStorageRepo(initial: Record<string, unknown> = {}): StorageRepository {
  const store = new Map<string, unknown>(Object.entries(initial));
  const backend: StorageBackend = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) {
          out[k] = store.get(k);
        }
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        store.delete(k);
      }
    },
  };
  return new StorageRepository(backend);
}

describe('background.controller', () => {
  it('replaces technical launchWebAuthFlow interaction error with user-friendly message', async () => {
    const technicalError =
      'User interaction required. Try setting `abortOnLoadForNonInteractive` and `timeoutMsForNonInteractive` if multiple navigations are required, or if code is used for redirects in the authorization page after it\'s loaded.';

    expect(toFriendlyGoogleAuthError(technicalError)).toBe(GOOGLE_SESSION_EXPIRED_MESSAGE);
    expect(GOOGLE_SESSION_EXPIRED_MESSAGE).not.toContain('abortOnLoadForNonInteractive');
    expect(GOOGLE_SESSION_EXPIRED_MESSAGE).not.toContain('timeoutMsForNonInteractive');

    const res = await handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: false, clientId: 'test-client-id' },
      {
        identityApi: {
          getRedirectURL: () => 'https://ext.chromiumapp.org/',
          launchWebAuthFlow: async () => {
            throw new Error(technicalError);
          },
        },
      },
    );

    expect(res).toEqual({
      ok: false,
      error: GOOGLE_SESSION_EXPIRED_MESSAGE,
    });
  });

  it('runs sync in background, deduplicates concurrent calls, and persists completion state for popup reopen', async () => {
    const storageRepo = createMemoryStorageRepo({
      duovocab_connections: {
        googleSheetsConnected: false,
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });

    let resolveSync!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveSync = resolve;
    });

    const syncSpy = vi.fn(async () => {
      await gate;
      return {
        addedCount: 3,
        updatedCount: 0,
        unchangedCount: 1,
        duolingoNewWordsCount: 3,
        sheetSynced: false,
        ankiSynced: true,
        warnings: [],
      };
    });

    const duolingoRepo = {
      fetchLearnedLexemes: vi.fn(async () => ({
        ok: true as const,
        lexemes: [{ word: '물', translation: 'water', fromLanguage: 'en', learningLanguage: 'ko' }],
      })),
    } as unknown as DuolingoRepository;

    const fakeSyncService = { sync: syncSpy } as unknown as SyncService;
    const deps = {
      storageRepo,
      duolingoRepo,
      sheetsRepo: {} as SheetsRepository,
      ankiRepo: {} as AnkiRepository,
      syncService: fakeSyncService,
    };

    const p1 = handleBackgroundRequest(
      {
        type: 'DUOVOCAB_RUN_SYNC',
        courseKey: 'en->ko',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      deps,
    ) as Promise<BackgroundJobResponse>;

    const p2 = handleBackgroundRequest(
      {
        type: 'DUOVOCAB_RUN_SYNC',
        courseKey: 'en->ko',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      deps,
    ) as Promise<BackgroundJobResponse>;

    const runningSnapshot = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_GET_ACTIVE_JOBS' },
      deps,
    )) as BackgroundJobsStatusResponse;
    expect(runningSnapshot.ok).toBe(true);
    expect(runningSnapshot.jobs.sync?.status).toBe('running');

    resolveSync();
    const [res1, res2] = await Promise.all([p1, p2]);

    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(res1.ok).toBe(true);
    expect(res2.ok).toBe(true);
    expect(res1.job.message).toBe('Anki: 3 added, 0 updated, 1 unchanged.');

    const doneSnapshot = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_GET_ACTIVE_JOBS' },
      deps,
    )) as BackgroundJobsStatusResponse;
    expect(doneSnapshot.jobs.sync?.status).toBe('succeeded');
    expect(doneSnapshot.jobs.sync?.message).toBe('Anki: 3 added, 0 updated, 1 unchanged.');
  });

  it('cancels an in-flight background sync via DUOVOCAB_CANCEL_JOB without error', async () => {
    const storageRepo = createMemoryStorageRepo();
    await storageRepo.saveConnectionState({
      googleSheetsConnected: true,
      googleAccessToken: 'tok',
      googleTokenExpiresAt: Date.now() + 3_600_000,
      ankiConnectConnected: false,
      ankiConnectUrl: 'http://127.0.0.1:8765',
    });

    let receivedSignal: AbortSignal | undefined;
    let resolveSync!: () => void;
    const fakeSyncService = {
      sync: vi.fn(async (params: { signal?: AbortSignal }) => {
        receivedSignal = params.signal;
        await new Promise<void>((resolve) => {
          resolveSync = resolve;
          params.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        if (params.signal?.aborted) {
          const err = new Error('Operation cancelled.');
          err.name = 'OperationCancelledError';
          throw err;
        }
        return {
          addedCount: 0,
          updatedCount: 0,
          unchangedCount: 0,
          duolingoNewWordsCount: 0,
          sheetSynced: true,
          ankiSynced: false,
          warnings: [],
        };
      }),
    } as unknown as SyncService;

    const deps = {
      storageRepo,
      duolingoRepo: {
        checkAuthAndCourses: vi.fn(),
        fetchLearnedLexemes: vi.fn(async () => ({
          ok: true as const,
          source: 'api' as const,
          lexemes: [],
        })),
      },
      sheetsRepo: {} as SheetsRepository,
      ankiRepo: {} as AnkiRepository,
      syncService: fakeSyncService,
    };

    const syncPromise = handleBackgroundRequest(
      {
        type: 'DUOVOCAB_RUN_SYNC',
        courseKey: 'en->ko',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      deps,
    ) as Promise<BackgroundJobResponse>;

    await vi.waitFor(() => {
      expect(fakeSyncService.sync).toHaveBeenCalledTimes(1);
    });
    expect(receivedSignal?.aborted).toBe(false);

    const cancelRes = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_CANCEL_JOB', kind: 'sync' },
      deps,
    )) as { ok: boolean; cancelled: boolean };
    expect(cancelRes.ok).toBe(true);
    expect(cancelRes.cancelled).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);

    resolveSync();
    const res = await syncPromise;
    expect(res.ok).toBe(false);
    expect(res.cancelled).toBe(true);
    expect(res.job.status).toBe('cancelled');
    expect(res.error).toBeUndefined();
  });

  it('aborts an in-flight DUOVOCAB_FETCH_DUOLINGO request via DUOVOCAB_CANCEL_JOB', async () => {
    let receivedSignal: AbortSignal | undefined;
    const duolingoRepo = {
      checkAuthAndCourses: vi.fn(),
      fetchLearnedLexemes: vi.fn(async (_from: string, _to: string, opts?: { signal?: AbortSignal }) => {
        receivedSignal = opts?.signal;
        return await new Promise<never>((_resolve, reject) => {
          opts?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('Operation cancelled.');
              err.name = 'OperationCancelledError';
              reject(err);
            },
            { once: true },
          );
        });
      }),
    };

    const fetchPromise = handleBackgroundRequest(
      {
        type: 'DUOVOCAB_FETCH_DUOLINGO',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      { duolingoRepo },
    );

    await vi.waitFor(() => {
      expect(duolingoRepo.fetchLearnedLexemes).toHaveBeenCalledTimes(1);
    });

    const cancelRes = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_CANCEL_JOB', kind: 'duolingo_fetch' },
      { duolingoRepo },
    )) as { ok: boolean; cancelled: boolean };
    expect(cancelRes.ok).toBe(true);
    expect(cancelRes.cancelled).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);

    const fetchRes = (await fetchPromise) as { ok: boolean; cancelled?: boolean };
    expect(fetchRes.ok).toBe(false);
    expect(fetchRes.cancelled).toBe(true);
  });

  it('runs connect_google and connect_anki inside background and persists connection state', async () => {
    const storageRepo = createMemoryStorageRepo();
    const sheetsRepo = {
      ensureDuovocabSpreadsheet: vi.fn(async () => ({
        spreadsheetId: 'sheet-99',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-99',
        sheetId: 7,
        sheetTitle: 'EN -> KO',
      })),
    } as unknown as SheetsRepository;
    const ankiRepo = {
      checkConnection: vi.fn(async () => 6),
    } as unknown as AnkiRepository;

    const deps = {
      storageRepo,
      sheetsRepo,
      ankiRepo,
      identityApi: {
        getRedirectURL: () => 'https://ext.chromiumapp.org/',
        launchWebAuthFlow: async () =>
          'https://ext.chromiumapp.org/#access_token=tok-123&expires_in=3600',
      },
    };

    const gRes = (await handleBackgroundRequest(
      {
        type: 'DUOVOCAB_CONNECT_GOOGLE',
        clientId: 'client-1',
        courseKey: 'en->ko',
      },
      deps,
    )) as BackgroundJobResponse;
    expect(gRes.ok).toBe(true);

    const aRes = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_CONNECT_ANKI' },
      deps,
    )) as BackgroundJobResponse;
    expect(aRes.ok).toBe(true);

    const conn = await storageRepo.getConnectionState();
    expect(conn.googleSheetsConnected).toBe(true);
    expect(conn.googleSpreadsheetId).toBe('sheet-99');
    expect(conn.ankiConnectConnected).toBe(true);
  });

  it('blocks Anki connect and strips Anki auto-sync on Firefox Mobile even with stale connection state', async () => {
    const mobileUa = 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0';
    const storageRepo = createMemoryStorageRepo({
      duovocab_connections: {
        googleSheetsConnected: false,
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const checkConnection = vi.fn(async () => 6);
    const syncSpy = vi.fn(async () => ({
      addedCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      duolingoNewWordsCount: 1,
      sheetSynced: true,
      ankiSynced: false,
      warnings: [],
    }));
    const duolingoRepo = {
      fetchLearnedLexemes: vi.fn(async () => ({
        ok: true as const,
        lexemes: [{ word: '물', translation: 'water', fromLanguage: 'en', learningLanguage: 'ko' }],
      })),
    } as unknown as DuolingoRepository;

    const deps = {
      userAgent: mobileUa,
      storageRepo,
      duolingoRepo,
      sheetsRepo: {} as SheetsRepository,
      ankiRepo: { checkConnection } as unknown as AnkiRepository,
      syncService: { sync: syncSpy } as unknown as SyncService,
    };

    const connectRes = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_CONNECT_ANKI' },
      deps,
    )) as BackgroundJobResponse;
    expect(connectRes.ok).toBe(false);
    expect(checkConnection).not.toHaveBeenCalled();
    expect((await storageRepo.getConnectionState()).ankiConnectConnected).toBe(false);

    // Restore stale flag to prove DUOVOCAB_RUN_SYNC independently refuses Anki-only sync
    await storageRepo.saveConnectionState({ ankiConnectConnected: true });
    const ankiOnlySync = (await handleBackgroundRequest(
      {
        type: 'DUOVOCAB_RUN_SYNC',
        courseKey: 'en->ko',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      deps,
    )) as BackgroundJobResponse;
    expect(ankiOnlySync.ok).toBe(false);
    expect(syncSpy).not.toHaveBeenCalled();

    // With Google Sheets connected, sync succeeds with ankiConnectConnected forced to false
    await storageRepo.saveConnectionState({
      googleSheetsConnected: true,
      googleAccessToken: 'tok-mobile',
      googleSpreadsheetId: 'sheet-mobile',
      ankiConnectConnected: true,
    });
    const sheetsSync = (await handleBackgroundRequest(
      {
        type: 'DUOVOCAB_RUN_SYNC',
        courseKey: 'en->ko',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      deps,
    )) as BackgroundJobResponse;
    expect(sheetsSync.ok).toBe(true);
    expect(syncSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        connections: expect.objectContaining({
          googleSheetsConnected: true,
          ankiConnectConnected: false,
        }),
      }),
    );
  });

  it('derives FIREFOX_OAUTH_REDIRECT_URI deterministically from manifest gecko.id', () => {
    const manifest = JSON.parse(readFileSync(resolve(process.cwd(), 'manifest.json'), 'utf8')) as {
      browser_specific_settings?: { gecko?: { id?: string } };
    };
    const geckoId = manifest.browser_specific_settings?.gecko?.id ?? '';
    const sha1 = createHash('sha1').update(geckoId).digest('hex');
    expect(FIREFOX_OAUTH_REDIRECT_URI).toBe(`https://${sha1}.extensions.allizom.org/`);
  });

  it('falls back to tab-based Google OAuth with CSRF state check when browser.identity is unavailable', async () => {
    function createMockTabsApi() {
      const updatedListeners = new Set<
        (tabId: number, changeInfo: TabsOAuthChangeInfo, tab: TabsOAuthTab) => void
      >();
      const removedListeners = new Set<(tabId: number) => void>();
      let lastUrl = '';
      const create = vi.fn(async (props: { url: string; active?: boolean }) => {
        lastUrl = props.url;
        return { id: 77, url: props.url };
      });
      const remove = vi.fn(async () => undefined);
      const api: TabsOAuthApiLike = {
        create,
        remove,
        addOnUpdatedListener: (fn) => updatedListeners.add(fn),
        removeOnUpdatedListener: (fn) => updatedListeners.delete(fn),
        addOnRemovedListener: (fn) => removedListeners.add(fn),
        removeOnRemovedListener: (fn) => removedListeners.delete(fn),
      };
      return {
        api,
        create,
        remove,
        updatedListeners,
        removedListeners,
        getLastUrl: () => lastUrl,
        emitUpdated: (tabId: number, url: string) => {
          for (const fn of [...updatedListeners]) {
            fn(tabId, { url, status: 'loading' }, { id: tabId, url });
          }
        },
        emitRemoved: (tabId: number) => {
          for (const fn of [...removedListeners]) {
            fn(tabId);
          }
        },
      };
    }

    // 1. Happy path: opens tab, rejects lookalike origin, accepts exact redirect + matching state, cleans up
    const okTabs = createMockTabsApi();
    const okPromise = handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: 'client-mobile' },
      { tabsOAuthApi: okTabs.api, now: () => 2_000_000 },
    ) as Promise<BackgroundGoogleAuthResponse>;

    await vi.waitFor(() => expect(okTabs.create).toHaveBeenCalledTimes(1));
    const authUrl = new URL(okTabs.getLastUrl());
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('redirect_uri')).toBe(FIREFOX_OAUTH_REDIRECT_URI);
    expect(authUrl.searchParams.get('response_type')).toBe('token');
    expect(authUrl.searchParams.get('prompt')).toBe('consent');
    const state = authUrl.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThanOrEqual(32);

    // Lookalike host must be ignored
    const lookalike = `${FIREFOX_OAUTH_REDIRECT_URI.slice(0, -1)}.evil.com/#access_token=evil&state=${state}`;
    okTabs.emitUpdated(77, lookalike);
    expect(okTabs.remove).not.toHaveBeenCalled();

    // Valid redirect with matching state succeeds and closes auth tab
    okTabs.emitUpdated(
      77,
      `${FIREFOX_OAUTH_REDIRECT_URI}#access_token=tok-mobile-ok&expires_in=1800&state=${state}`,
    );
    const okRes = await okPromise;
    expect(okRes).toEqual({
      ok: true,
      accessToken: 'tok-mobile-ok',
      expiresAt: 2_000_000 + 1800 * 1000,
    });
    expect(okTabs.remove).toHaveBeenCalledWith(77);
    expect(okTabs.updatedListeners.size).toBe(0);
    expect(okTabs.removedListeners.size).toBe(0);

    // 2. Mismatched CSRF state is rejected and cleans up
    const badStateTabs = createMockTabsApi();
    const badStatePromise = handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: 'client-mobile' },
      { tabsOAuthApi: badStateTabs.api },
    ) as Promise<BackgroundGoogleAuthResponse>;
    await vi.waitFor(() => expect(badStateTabs.create).toHaveBeenCalledTimes(1));
    badStateTabs.emitUpdated(
      77,
      `${FIREFOX_OAUTH_REDIRECT_URI}#access_token=tok-attacker&expires_in=3600&state=wrong-state`,
    );
    const badStateRes = await badStatePromise;
    expect(badStateRes.ok).toBe(false);
    if (!badStateRes.ok) {
      expect(badStateRes.error).toMatch(/state/i);
      expect(badStateRes.error).not.toContain('tok-attacker');
    }
    expect(badStateTabs.remove).toHaveBeenCalledWith(77);
    expect(badStateTabs.updatedListeners.size).toBe(0);

    // 3. Closing auth tab cancels cleanly
    const cancelTabs = createMockTabsApi();
    const cancelPromise = handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: 'client-mobile' },
      { tabsOAuthApi: cancelTabs.api },
    ) as Promise<BackgroundGoogleAuthResponse>;
    await vi.waitFor(() => expect(cancelTabs.create).toHaveBeenCalledTimes(1));
    cancelTabs.emitRemoved(77);
    const cancelRes = await cancelPromise;
    expect(cancelRes.ok).toBe(false);
    if (!cancelRes.ok) {
      expect(cancelRes.error).toMatch(/cancelled/i);
    }
    expect(cancelTabs.updatedListeners.size).toBe(0);
    expect(cancelTabs.removedListeners.size).toBe(0);

    // 4. Non-interactive refresh never opens a tab
    const silentTabs = createMockTabsApi();
    const silentRes = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: false, clientId: 'client-mobile' },
      { tabsOAuthApi: silentTabs.api },
    )) as BackgroundGoogleAuthResponse;
    expect(silentTabs.create).not.toHaveBeenCalled();
    expect(silentRes).toEqual({
      ok: false,
      error: GOOGLE_SESSION_EXPIRED_MESSAGE,
    });

    // 5. Timeout cleans up listeners and closes tab
    const timeoutTabs = createMockTabsApi();
    const timeoutRes = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: 'client-mobile' },
      { tabsOAuthApi: timeoutTabs.api, oauthTabTimeoutMs: 20 },
    )) as BackgroundGoogleAuthResponse;
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.error).toMatch(/timed out/i);
    }
    expect(timeoutTabs.remove).toHaveBeenCalledWith(77);
    expect(timeoutTabs.updatedListeners.size).toBe(0);
    expect(timeoutTabs.removedListeners.size).toBe(0);
  });

  it('closes the extension sender tab right after opening the Google OAuth tab (and skips non-extension senders)', async () => {
    expect(
      extractExtensionSenderTabId({
        tab: { id: 12, url: 'moz-extension://abc-123/popup.html' },
        url: 'moz-extension://abc-123/popup.html',
      }),
    ).toBe(12);
    expect(
      extractExtensionSenderTabId({
        tab: { id: 15, url: 'chrome-extension://xyz/popup.html' },
      }),
    ).toBe(15);
    expect(
      extractExtensionSenderTabId({
        tab: { id: 99, url: 'https://www.duolingo.com/learn' },
        url: 'https://www.duolingo.com/learn',
      }),
    ).toBeUndefined();
    expect(extractExtensionSenderTabId({ tab: {} })).toBeUndefined();
    expect(extractExtensionSenderTabId(undefined)).toBeUndefined();

    // Closes sender tab (12) immediately after opening auth tab (77), then closes 77 on redirect
    const updatedListeners = new Set<
      (tabId: number, changeInfo: TabsOAuthChangeInfo, tab: TabsOAuthTab) => void
    >();
    const removedListeners = new Set<(tabId: number) => void>();
    let authUrlStr = '';
    const remove = vi.fn(async () => undefined);
    const tabsApi: TabsOAuthApiLike = {
      create: vi.fn(async (props: { url: string; active?: boolean }) => {
        authUrlStr = props.url;
        return { id: 77, url: props.url };
      }),
      remove,
      addOnUpdatedListener: (fn) => updatedListeners.add(fn),
      removeOnUpdatedListener: (fn) => updatedListeners.delete(fn),
      addOnRemovedListener: (fn) => removedListeners.add(fn),
      removeOnRemovedListener: (fn) => removedListeners.delete(fn),
    };

    const onOAuthTabOpened = vi.fn();
    const flowPromise = handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: 'client-mobile' },
      { tabsOAuthApi: tabsApi, senderTabId: 12, onOAuthTabOpened, now: () => 3_000_000 },
    ) as Promise<BackgroundGoogleAuthResponse>;

    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(12));
    expect(onOAuthTabOpened).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalledWith(77);

    const state = new URL(authUrlStr).searchParams.get('state') ?? '';
    const redirectUrl = `${FIREFOX_OAUTH_REDIRECT_URI}#access_token=tok-after-close&expires_in=3600&state=${state}`;
    for (const fn of [...updatedListeners]) {
      fn(77, { url: redirectUrl, status: 'loading' }, { id: 77, url: redirectUrl });
    }
    const res = await flowPromise;
    expect(res).toEqual({
      ok: true,
      accessToken: 'tok-after-close',
      expiresAt: 3_000_000 + 3600 * 1000,
    });
    expect(remove).toHaveBeenCalledWith(77);

    // If tabs.create fails, sender tab (12) must stay open so the user sees the error
    const failRemove = vi.fn(async () => undefined);
    const failTabsApi: TabsOAuthApiLike = {
      create: vi.fn(async () => {
        throw new Error('Could not create tab');
      }),
      remove: failRemove,
      addOnUpdatedListener: () => undefined,
      removeOnUpdatedListener: () => undefined,
      addOnRemovedListener: () => undefined,
      removeOnRemovedListener: () => undefined,
    };
    const failRes = (await handleBackgroundRequest(
      { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: true, clientId: 'client-mobile' },
      { tabsOAuthApi: failTabsApi, senderTabId: 12 },
    )) as BackgroundGoogleAuthResponse;
    expect(failRes.ok).toBe(false);
    expect(failRemove).not.toHaveBeenCalled();
  });
});
