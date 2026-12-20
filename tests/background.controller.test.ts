import { describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_SESSION_EXPIRED_MESSAGE,
  toFriendlyGoogleAuthError,
  type BackgroundJobResponse,
  type BackgroundJobsStatusResponse,
} from '../src/models/sync';
import { handleBackgroundRequest } from '../src/controllers/background.controller';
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
});
