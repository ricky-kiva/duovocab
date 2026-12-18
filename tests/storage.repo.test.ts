import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_CONNECTION_STATE,
  DEFAULT_EXPORT_OPTIONS,
  detectPlatform,
} from '../src/models/settings';
import type { CourseSyncCache } from '../src/models/sync';
import {
  computeEntryContentHash,
  deduplicateLexemes,
  normalizeWordKey,
  type DuolingoLexeme,
} from '../src/models/vocab';
import { StorageRepository, type StorageBackend } from '../src/repositories/storage.repo';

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

describe('vocab domain helpers', () => {
  describe('normalizeWordKey', () => {
    it('trims whitespace and lowercases ASCII characters', () => {
      expect(normalizeWordKey('  Hello World  ')).toBe('hello world');
    });

    it('normalizes NFD combining sequences to NFC', () => {
      const nfdFrench = 'Cafe\u0301';
      const nfcFrench = 'caf\u00e9';
      expect(normalizeWordKey(nfdFrench)).toBe(nfcFrench);

      const nfdKorean = '\u1112\u1161\u11ab';
      const nfcKorean = '\ud55c';
      expect(normalizeWordKey(nfdKorean)).toBe(nfcKorean);
    });
  });

  describe('deduplicateLexemes', () => {
    it('deduplicates lexemes by normalized word key and merges distinct translations in first-seen order', () => {
      const input: DuolingoLexeme[] = [
        {
          lexemeId: '1',
          word: '  사과 ',
          translation: 'apple',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
        {
          lexemeId: '2',
          word: '우유',
          translation: 'milk',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
        {
          lexemeId: '3',
          word: '사과',
          translation: 'apology',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
        {
          lexemeId: '4',
          word: '사과',
          translation: 'apple',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
      ];

      const result = deduplicateLexemes(input);
      expect(result).toEqual([
        {
          lexemeId: '1',
          word: '사과',
          translation: 'apple, apology',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
        {
          lexemeId: '2',
          word: '우유',
          translation: 'milk',
          learningLanguage: 'ko',
          fromLanguage: 'en',
        },
      ]);
    });

    it('ignores empty translations and skips entries with empty words', () => {
      const input: DuolingoLexeme[] = [
        { word: '   ', translation: 'blank', learningLanguage: 'es', fromLanguage: 'en' },
        { word: 'Hola', translation: '', learningLanguage: 'es', fromLanguage: 'en' },
        { word: 'hola', translation: 'hello', learningLanguage: 'es', fromLanguage: 'en' },
      ];

      const result = deduplicateLexemes(input);
      expect(result).toEqual([
        { word: 'Hola', translation: 'hello', learningLanguage: 'es', fromLanguage: 'en' },
      ]);
    });

    it('treats NFD and NFC forms of the same word as identical keys', () => {
      const input: DuolingoLexeme[] = [
        { word: 'cafe\u0301', translation: 'coffee', learningLanguage: 'fr', fromLanguage: 'en' },
        { word: 'CAF\u00c9', translation: 'cafe', learningLanguage: 'fr', fromLanguage: 'en' },
      ];

      const result = deduplicateLexemes(input);
      expect(result).toHaveLength(1);
      expect(result[0]?.translation).toBe('coffee, cafe');
    });
  });

  describe('computeEntryContentHash', () => {
    it('returns a deterministic 16-char hex hash for identical inputs', () => {
      const entry = {
        word: '한국어',
        translation: 'Korean language',
        romanization: 'hangugeo',
        tags: ['duo', 'topik'],
      };

      const hash1 = computeEntryContentHash(entry);
      const hash2 = computeEntryContentHash({ ...entry, tags: ['duo', 'topik'] });

      expect(hash1).toMatch(/^[0-9a-f]{16}$/);
      expect(hash1).toBe(hash2);
    });

    it('changes hash when word, translation, romanization, or tags change', () => {
      const base = {
        word: '한',
        translation: 'one',
        romanization: 'han',
        tags: ['duo', 'number'],
      };

      const baseHash = computeEntryContentHash(base);
      expect(computeEntryContentHash({ ...base, word: '할' })).not.toBe(baseHash);
      expect(computeEntryContentHash({ ...base, translation: 'two' })).not.toBe(baseHash);
      expect(computeEntryContentHash({ ...base, romanization: 'hal' })).not.toBe(baseHash);
      expect(computeEntryContentHash({ ...base, tags: ['number', 'duo'] })).not.toBe(baseHash);
    });
  });
});

describe('detectPlatform', () => {
  it('identifies Chrome Desktop', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    expect(detectPlatform(ua)).toEqual({
      isFirefox: false,
      isFirefoxMobile: false,
      isIos: false,
    });
  });

  it('identifies Firefox Desktop', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0';
    expect(detectPlatform(ua)).toEqual({
      isFirefox: true,
      isFirefoxMobile: false,
      isIos: false,
    });
  });

  it('identifies Firefox Mobile on Android', () => {
    const ua = 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0';
    expect(detectPlatform(ua)).toEqual({
      isFirefox: true,
      isFirefoxMobile: true,
      isIos: false,
    });
  });

  it('identifies iOS Safari and Firefox on iOS', () => {
    const safariIos =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    expect(detectPlatform(safariIos)).toEqual({
      isFirefox: false,
      isFirefoxMobile: false,
      isIos: true,
    });

    const firefoxIos =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/130.0 Mobile/15E148 Safari/605.1.15';
    expect(detectPlatform(firefoxIos)).toEqual({
      isFirefox: true,
      isFirefoxMobile: true,
      isIos: true,
    });
  });
});

describe('StorageRepository', () => {
  describe('settings management', () => {
    it('returns default settings when storage is empty', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());
      const settings = await repo.getSettings();
      expect(settings).toEqual(DEFAULT_APP_SETTINGS);
    });

    it('merges partial settings updates without overwriting unrelated fields', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());

      await repo.saveSettings({
        simplifyRomanization: true,
        ankiDeckTitle: 'Korean Core',
        googleClientId: 'client-123.apps.googleusercontent.com',
      });

      const updated = await repo.saveSettings({
        hideHomeConnections: true,
      });

      expect(updated).toEqual({
        ...DEFAULT_APP_SETTINGS,
        simplifyRomanization: true,
        ankiDeckTitle: 'Korean Core',
        hideHomeConnections: true,
        googleClientId: 'client-123.apps.googleusercontent.com',
      });
    });

    it('recovers safely from corrupted settings and partial exportOptions', async () => {
      const backend = createMemoryStorageBackend({
        duovocab_settings: {
          simplifyRomanization: 'not-a-boolean',
          disableRomanization: 1,
          ankiDeckTitle: '   ',
          hideHomeConnections: null,
          includeNonDuolingoWords: 'yes',
          selectedCourseId: 42,
          exportOptions: [
            { format: 'tsv', visible: true },
            { format: 'unknown_fmt', visible: true },
            { format: 'tsv', visible: false }, // duplicate should be ignored
            { format: 'csv', visible: 'bad' }, // invalid visible -> default true
          ],
        },
      });
      const repo = new StorageRepository(backend);

      const settings = await repo.getSettings();

      expect(settings.simplifyRomanization).toBe(false);
      expect(settings.disableRomanization).toBe(false);
      expect(settings.ankiDeckTitle).toBe('Duovocab');
      expect(settings.hideHomeConnections).toBe(false);
      expect(settings.includeNonDuolingoWords).toBe(true);
      expect(settings.selectedCourseId).toBeUndefined();
      expect(settings.exportOptions).toEqual([
        { format: 'tsv', visible: true },
        { format: 'csv', visible: true },
        { format: 'apkg', visible: true },
        { format: 'xlsx', visible: true },
      ]);
    });

    it('falls back to default settings when stored payload is a primitive or array', async () => {
      const backend = createMemoryStorageBackend({
        duovocab_settings: ['corrupt'],
      });
      const repo = new StorageRepository(backend);

      const settings = await repo.getSettings();
      expect(settings).toEqual(DEFAULT_APP_SETTINGS);
      expect(settings.exportOptions).not.toBe(DEFAULT_EXPORT_OPTIONS);
    });
  });

  describe('connection state management', () => {
    it('returns default connection state when storage is empty', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());
      const state = await repo.getConnectionState();
      expect(state).toEqual(DEFAULT_CONNECTION_STATE);
    });

    it('persists Google and Anki connection fields including googleSheetTabs', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());

      const saved = await repo.saveConnectionState({
        googleSheetsConnected: true,
        googleAccessToken: 'tok_abc',
        googleTokenExpiresAt: 1_800_000_000_000,
        googleSpreadsheetId: 'sheet_123',
        googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_123',
        googleSheetTabs: { 'en->ko': 0, 'en->ja': 12345 },
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      });

      expect(saved.googleSheetsConnected).toBe(true);
      expect(saved.googleSheetTabs).toEqual({ 'en->ko': 0, 'en->ja': 12345 });
      expect(saved.ankiConnectConnected).toBe(true);
    });

    it('clearGoogleConnection clears all Google state while preserving Anki state', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());

      await repo.saveConnectionState({
        googleSheetsConnected: true,
        googleAccessToken: 'tok_abc',
        googleTokenExpiresAt: 1_800_000_000_000,
        googleSpreadsheetId: 'sheet_123',
        googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_123',
        googleSheetTabs: { 'en->ko': 0 },
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:9999',
      });

      const cleared = await repo.clearGoogleConnection();

      expect(cleared).toEqual({
        googleSheetsConnected: false,
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:9999',
      });
    });

    it('clearGoogleTokenOnly clears token and connected flag while preserving spreadsheet metadata', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());

      await repo.saveConnectionState({
        googleSheetsConnected: true,
        googleAccessToken: 'tok_expired',
        googleTokenExpiresAt: 1_700_000_000_000,
        googleSpreadsheetId: 'sheet_123',
        googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_123',
        googleSheetTabs: { 'en->ko': 0, 'en->es': 99 },
        ankiConnectConnected: true,
      });

      const afterTokenClear = await repo.clearGoogleTokenOnly();

      expect(afterTokenClear).toEqual({
        googleSheetsConnected: false,
        googleSpreadsheetId: 'sheet_123',
        googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_123',
        googleSheetTabs: { 'en->ko': 0, 'en->es': 99 },
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      });
    });

    it('clearAnkiConnection clears only Anki connected flag while preserving Google state', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());

      await repo.saveConnectionState({
        googleSheetsConnected: true,
        googleAccessToken: 'tok_ok',
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      });

      const cleared = await repo.clearAnkiConnection();

      expect(cleared.ankiConnectConnected).toBe(false);
      expect(cleared.ankiConnectUrl).toBe('http://127.0.0.1:8765');
      expect(cleared.googleSheetsConnected).toBe(true);
      expect(cleared.googleAccessToken).toBe('tok_ok');
    });

    it('recovers from corrupted connection state entries', async () => {
      const backend = createMemoryStorageBackend({
        duovocab_connections: {
          googleSheetsConnected: 'invalid',
          googleTokenExpiresAt: Number.NaN,
          googleSheetTabs: { 'en->ko': 42, bad: 'nope', inf: Number.POSITIVE_INFINITY },
          ankiConnectUrl: '',
        },
      });
      const repo = new StorageRepository(backend);

      const state = await repo.getConnectionState();
      expect(state).toEqual({
        googleSheetsConnected: false,
        googleSheetTabs: { 'en->ko': 42 },
        ankiConnectConnected: false,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      });
    });
  });

  describe('course sync cache management', () => {
    it('returns an empty CourseSyncCache when none is stored', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());
      const cache = await repo.getCourseSyncCache('en->ko');

      expect(cache).toEqual({
        courseKey: 'en->ko',
        knownDuolingoKeys: [],
        customRomanizedKeys: [],
        syncedNoteHashes: {},
        syncedNoteIds: {},
      });
    });

    it('saves, retrieves, and clears course sync cache independently per courseKey', async () => {
      const repo = new StorageRepository(createMemoryStorageBackend());

      const koCache: CourseSyncCache = {
        courseKey: 'en->ko',
        knownDuolingoKeys: ['사과', '우유'],
        customRomanizedKeys: ['사과'],
        syncedNoteHashes: { 사과: '0123456789abcdef' },
        syncedNoteIds: { 사과: 1001 },
        lastSyncedAt: 1_750_000_000_000,
      };
      const jaCache: CourseSyncCache = {
        courseKey: 'en->ja',
        knownDuolingoKeys: ['りんご'],
        customRomanizedKeys: [],
        syncedNoteHashes: {},
        syncedNoteIds: {},
      };

      await repo.saveCourseSyncCache(koCache);
      await repo.saveCourseSyncCache(jaCache);

      expect(await repo.getCourseSyncCache('en->ko')).toEqual(koCache);
      expect(await repo.getCourseSyncCache('en->ja')).toEqual(jaCache);

      await repo.clearCourseSyncCache('en->ko');

      expect(await repo.getCourseSyncCache('en->ko')).toEqual({
        courseKey: 'en->ko',
        knownDuolingoKeys: [],
        customRomanizedKeys: [],
        syncedNoteHashes: {},
        syncedNoteIds: {},
      });
      expect(await repo.getCourseSyncCache('en->ja')).toEqual(jaCache);
    });

    it('recovers from corrupted or partial CourseSyncCache payloads', async () => {
      const backend = createMemoryStorageBackend({
        'duovocab_course_cache:en->ko': {
          courseKey: '',
          knownDuolingoKeys: ['사과', 123, null],
          customRomanizedKeys: 'bad',
          syncedNoteHashes: { 사과: 'abcd', bad: 99 },
          syncedNoteIds: { 사과: 55, bad: 'NaN', inf: Number.POSITIVE_INFINITY },
          lastSyncedAt: 'invalid',
        },
      });
      const repo = new StorageRepository(backend);

      const cache = await repo.getCourseSyncCache('en->ko');
      expect(cache).toEqual({
        courseKey: 'en->ko',
        knownDuolingoKeys: ['사과'],
        customRomanizedKeys: [],
        syncedNoteHashes: { 사과: 'abcd' },
        syncedNoteIds: { 사과: 55 },
      });
    });
  });

  describe('browser.storage.local fallback', () => {
    it('throws a clear error when constructed without backend and browser storage is unavailable', async () => {
      const repo = new StorageRepository();
      await expect(repo.getSettings()).rejects.toThrow(/storage\.local API is unavailable/i);
    });

    it('uses global browser.storage.local when available', async () => {
      const memory = createMemoryStorageBackend();
      const globalObj = globalThis as unknown as {
        browser?: { storage?: { local?: StorageBackend } };
      };
      const prevBrowser = globalObj.browser;
      globalObj.browser = { storage: { local: memory } };

      try {
        const repo = new StorageRepository();
        await repo.saveSettings({ simplifyRomanization: true });
        const loaded = await repo.getSettings();
        expect(loaded.simplifyRomanization).toBe(true);
      } finally {
        if (prevBrowser === undefined) {
          delete globalObj.browser;
        } else {
          globalObj.browser = prevBrowser;
        }
      }
    });
  });
});
