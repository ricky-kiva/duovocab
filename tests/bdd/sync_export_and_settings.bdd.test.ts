import { describeFeature, loadFeature } from '@amiceli/vitest-cucumber';
import { expect, vi } from 'vitest';
import JSZip from 'jszip';
import initSqlJs from 'sql.js';
import * as XLSX from 'xlsx';
import { handleBackgroundRequest } from '../../src/controllers/background.controller';
import { DEFAULT_APP_SETTINGS, DEFAULT_CONNECTION_STATE } from '../../src/models/settings';
import type {
  BackgroundJobResponse,
  BackgroundJobsStatusResponse,
} from '../../src/models/sync';
import { computeEntryContentHash, type VocabEntry } from '../../src/models/vocab';
import type { AnkiRepository } from '../../src/repositories/anki.repo';
import type { DuolingoRepository } from '../../src/repositories/duolingo.repo';
import type { SheetsRepository } from '../../src/repositories/sheets.repo';
import {
  buildApkgExport,
  buildDelimitedExport,
  buildXlsxExport,
} from '../../src/services/export.service';
import { applyKoreanSimplification, formatVocabRomanization } from '../../src/services/romanize.service';
import { SyncService } from '../../src/services/sync.service';
import { initPopupShell } from '../../src/ui/popup';
import {
  createMemoryStorageRepo,
  createMockAnkiRepo,
  createMockSheetsRepo,
  POPUP_HTML_FIXTURE,
} from './helpers';

const feature = await loadFeature('tests/bdd/features/sync_export_and_settings.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('Incremental sync isolates languages into named decks and avoids duplicate synonym errors', ({ Given, When, And, Then }) => {
    const storageRepo = createMemoryStorageRepo();
    const sheets = createMockSheetsRepo();
    const anki = createMockAnkiRepo();
    const syncService = new SyncService({
      storageRepo,
      sheetsRepo: sheets.repo,
      ankiRepo: anki.repo,
    });

    Given('AnkiConnect is connected with empty decks', () => {
      anki.addedNotes.length = 0;
    });

    When('the user syncs Korean words including two synonyms sharing the same translation', async () => {
      await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '이에요', translation: 'is, am, are', fromLanguage: 'en', learningLanguage: 'ko' },
          { word: '예요', translation: 'is, am, are', fromLanguage: 'en', learningLanguage: 'ko' },
          { word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...DEFAULT_CONNECTION_STATE, ankiConnectConnected: true },
      });
    });

    And('the user syncs German words sharing a translation with Korean', async () => {
      await syncService.sync({
        courseKey: 'en->de',
        learningLanguage: 'de',
        duolingoLexemes: [
          { word: 'weiß', translation: 'white', fromLanguage: 'en', learningLanguage: 'de' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...DEFAULT_CONNECTION_STATE, ankiConnectConnected: true },
      });
    });

    Then('Korean cards are stored in "Korean [Duovocab]"', () => {
      const koNotes = anki.addedNotes.filter((n) => n.deckName === 'Korean [Duovocab]');
      expect(koNotes).toHaveLength(3);
    });

    And('German cards are stored in "German [Duovocab]"', () => {
      const deNotes = anki.addedNotes.filter((n) => n.deckName === 'German [Duovocab]');
      expect(deNotes).toHaveLength(1);
    });

    And('both Korean synonyms are added without duplicate errors', () => {
      const synonyms = anki.addedNotes.filter(
        (n) => n.deckName === 'Korean [Duovocab]' && n.fields.Front === 'is, am, are',
      );
      expect(synonyms).toHaveLength(2);
      expect(synonyms.every((n) => n.options?.allowDuplicate === true && n.options?.duplicateScope === 'deck')).toBe(true);
    });
  });

  Scenario('Sync recovers missing cards if the target Anki deck was wiped', ({ Given, And, When, Then }) => {
    let storageRepo = createMemoryStorageRepo();
    const anki = createMockAnkiRepo();
    let addedCount = 0;

    Given('Korean words were previously synced and cached', () => {
      const rom = formatVocabRomanization('물', DEFAULT_APP_SETTINGS, 'ko');
      const hash = computeEntryContentHash({
        word: '물',
        translation: 'water',
        romanization: rom,
        tags: ['duo'],
      });
      storageRepo = createMemoryStorageRepo({
        'duovocab_course_cache:en->ko': {
          courseKey: 'en->ko',
          knownDuolingoKeys: ['물'],
          syncedNoteHashes: { 물: hash },
          syncedNoteIds: { 물: 5001 },
        },
      });
    });

    And('the target Anki deck now contains zero notes', () => {
      (anki.repo.findNotes as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    });

    When('the user clicks Sync again', async () => {
      const syncService = new SyncService({
        storageRepo,
        sheetsRepo: createMockSheetsRepo().repo,
        ankiRepo: anki.repo,
      });
      const res = await syncService.sync({
        courseKey: 'en->ko',
        learningLanguage: 'ko',
        duolingoLexemes: [
          { word: '물', translation: 'water', fromLanguage: 'en', learningLanguage: 'ko' },
        ],
        settings: DEFAULT_APP_SETTINGS,
        connections: { ...DEFAULT_CONNECTION_STATE, ankiConnectConnected: true },
      });
      addedCount = res.addedCount;
    });

    Then('the missing cards are re-added to "Korean [Duovocab]"', () => {
      expect(addedCount).toBe(1);
      expect(anki.addedNotes[0]?.deckName).toBe('Korean [Duovocab]');
    });
  });

  Scenario('Background sync continues to completion and hydrates state on popup reopen', ({ Given, When, Then }) => {
    let resolveSync!: () => void;
    const syncSpy = vi.fn(
      () =>
        new Promise<{
          addedCount: number;
          updatedCount: number;
          unchangedCount: number;
          duolingoNewWordsCount: number;
          sheetSynced: boolean;
          ankiSynced: boolean;
          warnings: string[];
        }>((resolve) => {
          resolveSync = () =>
            resolve({
              addedCount: 2,
              updatedCount: 0,
              unchangedCount: 0,
              duolingoNewWordsCount: 2,
              sheetSynced: false,
              ankiSynced: true,
              warnings: [],
            });
        }),
    );
    const storageRepo = createMemoryStorageRepo({
      duovocab_connections: {
        googleSheetsConnected: false,
        ankiConnectConnected: true,
        ankiConnectUrl: 'http://127.0.0.1:8765',
      },
    });
    const deps = {
      storageRepo,
      duolingoRepo: {
        fetchLearnedLexemes: vi.fn(async () => ({ ok: true as const, lexemes: [] })),
      } as unknown as DuolingoRepository,
      sheetsRepo: {} as SheetsRepository,
      ankiRepo: {} as AnkiRepository,
      syncService: { sync: syncSpy } as unknown as SyncService,
    };
    let p1!: Promise<BackgroundJobResponse>;
    let p2!: Promise<BackgroundJobResponse>;
    let runningSnapshot!: BackgroundJobsStatusResponse;
    let doneSnapshot!: BackgroundJobsStatusResponse;

    Given('the user starts a sync job in the background', () => {
      p1 = handleBackgroundRequest(
        { type: 'DUOVOCAB_RUN_SYNC', courseKey: 'en->ko', fromLanguage: 'en', learningLanguage: 'ko' },
        deps,
      ) as Promise<BackgroundJobResponse>;
    });

    When('another sync request arrives while the first is running', async () => {
      p2 = handleBackgroundRequest(
        { type: 'DUOVOCAB_RUN_SYNC', courseKey: 'en->ko', fromLanguage: 'en', learningLanguage: 'ko' },
        deps,
      ) as Promise<BackgroundJobResponse>;
      runningSnapshot = (await handleBackgroundRequest(
        { type: 'DUOVOCAB_GET_ACTIVE_JOBS' },
        deps,
      )) as BackgroundJobsStatusResponse;
    });

    Then('only one sync executes and active status is reported as running', () => {
      expect(syncSpy).toHaveBeenCalledTimes(1);
      expect(runningSnapshot.jobs.sync?.status).toBe('running');
    });

    When('the sync finishes and the popup queries active jobs', async () => {
      resolveSync();
      await Promise.all([p1, p2]);
      doneSnapshot = (await handleBackgroundRequest(
        { type: 'DUOVOCAB_GET_ACTIVE_JOBS' },
        deps,
      )) as BackgroundJobsStatusResponse;
    });

    Then('the completed summary message is preserved', () => {
      expect(doneSnapshot.jobs.sync?.status).toBe('succeeded');
      expect(doneSnapshot.jobs.sync?.message).toBe('Anki: 2 added, 0 updated, 0 unchanged.');
    });
  });

  Scenario('Exports generate CSV, XLSX, TSV, and APKG with language deck titles and manual filter', ({ Given, When, Then, And }) => {
    let entries: VocabEntry[] = [];
    let csvName = '';
    let tsvName = '';
    let xlsxName = '';
    let xlsxSheet = '';
    let apkgBytes: Uint8Array = new Uint8Array();
    let filteredCsv = '';

    Given('Korean vocabulary includes both Duolingo and manual entries', () => {
      entries = [
        { id: '물', word: '물', translation: 'water', romanization: 'mul', romanizationCustomized: false, tags: ['duo'], source: 'duolingo', contentHash: '1' },
        { id: '차', word: '차', translation: 'tea', romanization: 'cha', romanizationCustomized: false, tags: ['drink'], source: 'manual', contentHash: '2' },
      ];
    });

    When('the user exports CSV, XLSX, TSV, and APKG with manual words included', async () => {
      const opts = { deckTitle: 'Duovocab', fromLanguage: 'en', learningLanguage: 'ko' };
      csvName = buildDelimitedExport(entries, ',', opts).filename;
      tsvName = buildDelimitedExport(entries, '\t', opts).filename;
      const xlsxRes = buildXlsxExport(entries, opts);
      xlsxName = xlsxRes.filename;
      xlsxSheet = XLSX.read(xlsxRes.data, { type: 'array' }).SheetNames[0] ?? '';
      apkgBytes = (await buildApkgExport(entries, opts)).data;
    });

    Then('filenames use "Korean [Duovocab]" and XLSX uses sheet "EN -> KO"', () => {
      expect(csvName).toBe('Korean [Duovocab].csv');
      expect(tsvName).toBe('Korean [Duovocab].tsv');
      expect(xlsxName).toBe('Korean [Duovocab].xlsx');
      expect(xlsxSheet).toBe('EN -> KO');
    });

    And('the APKG archive contains a deck named "Korean [Duovocab]"', async () => {
      const zip = await JSZip.loadAsync(apkgBytes);
      const dbBytes = await zip.file('collection.anki2')!.async('uint8array');
      const SQL = await initSqlJs();
      const db = new SQL.Database(dbBytes);
      try {
        const res = db.exec('SELECT decks FROM col');
        const decks = JSON.parse(String(res[0]!.values[0]![0])) as Record<string, { name: string }>;
        expect(Object.values(decks).some((d) => d.name === 'Korean [Duovocab]')).toBe(true);
      } finally {
        db.close();
      }
    });

    When('the user exports CSV with manual words excluded', () => {
      const filtered = entries.filter((e) => e.source === 'duolingo');
      const res = buildDelimitedExport(filtered, ',', { deckTitle: 'Duovocab', learningLanguage: 'ko' });
      filteredCsv = new TextDecoder('utf-8').decode(res.data);
    });

    Then('manual rows are omitted from the CSV output', () => {
      expect(filteredCsv).toContain('물');
      expect(filteredCsv).not.toContain('차');
    });
  });

  Scenario('Korean romanization simplification applies all 8 rules only on next Sanitize or Sync', ({ Given, When, Then }) => {
    const samples: Array<readonly [string, string, string]> = [
      ['어', 'eo', 'ô'],
      ['여', 'yeo', 'yô'],
      ['으', 'eu', 'ē'],
      ['애', 'ae', 'ê'],
      ['얘', 'yae', 'yê'],
      ['왜', 'wae', 'wê'],
      ['흰', 'huin', 'hēin'],
      ['강의', 'gangui', 'gange'],
    ];
    let outputs: string[] = [];

    Given('Korean simplification is enabled', () => {
      // Tested via applyKoreanSimplification directly
    });

    When('a sample word containing all 8 target vowels is romanized', () => {
      outputs = samples.map(([hangul, base]) => applyKoreanSimplification(base, hangul));
    });

    Then('every vowel follows the simplified Korean mapping table', () => {
      expect(outputs).toEqual(samples.map(([, , expected]) => expected));
    });
  });

  Scenario('Popup tabs support keyboard navigation with accessible ARIA states', ({ Given, When, Then }) => {
    let shell: Awaited<ReturnType<typeof initPopupShell>> | null = null;

    Given('Google Sheets is connected so all three tabs are visible', async () => {
      document.body.innerHTML = POPUP_HTML_FIXTURE;
      const storageRepo = createMemoryStorageRepo({
        duovocab_connections: {
          googleSheetsConnected: true,
          googleAccessToken: 'tok-ok',
          googleTokenExpiresAt: Date.now() + 3_600_000,
          googleSpreadsheetId: 'bdd-sheet-1',
          googleSpreadsheetUrl: 'https://docs.google.com/spreadsheets/d/bdd-sheet-1',
          ankiConnectConnected: false,
          ankiConnectUrl: 'http://127.0.0.1:8765',
        },
      });
      const sheets = createMockSheetsRepo();
      const anki = createMockAnkiRepo();
      shell = await initPopupShell(document, {
        storageRepo,
        sheetsRepo: sheets.repo,
        ankiRepo: anki.repo,
        duolingoRepo: {} as DuolingoRepository,
        syncService: new SyncService({ storageRepo, sheetsRepo: sheets.repo, ankiRepo: anki.repo }),
        sendBackgroundMessage: async <T,>() => ({ authenticated: false, reason: 'logged_out', message: '' }) as T,
      });
    });

    When('the user navigates tabs using ArrowRight, End, and Home keys', () => {
      const homeTab = document.querySelector('#tab-home') as HTMLButtonElement;
      const sheetsTab = document.querySelector('#tab-spreadsheet') as HTMLButtonElement;
      const settingsTab = document.querySelector('#tab-settings') as HTMLButtonElement;

      homeTab.focus();
      homeTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(shell!.getActiveTab()).toBe('spreadsheet');
      expect(sheetsTab.getAttribute('aria-selected')).toBe('true');

      sheetsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      expect(shell!.getActiveTab()).toBe('settings');
      expect(settingsTab.getAttribute('aria-selected')).toBe('true');

      settingsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      expect(shell!.getActiveTab()).toBe('home');
      expect(homeTab.getAttribute('aria-selected')).toBe('true');
    });

    Then('focus and aria-selected move cleanly between Home, Sheets, and Settings', () => {
      const homeTab = document.querySelector('#tab-home') as HTMLButtonElement;
      expect(document.activeElement).toBe(homeTab);
      shell?.destroy();
    });
  });
});
