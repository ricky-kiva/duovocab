import { describeFeature, loadFeature } from '@amiceli/vitest-cucumber';
import { expect, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { DEFAULT_APP_SETTINGS } from '../../src/models/settings';
import type { VocabEntry } from '../../src/models/vocab';
import type { DuolingoRepository } from '../../src/repositories/duolingo.repo';
import {
  bulkAssignTags,
  bulkRemoveTags,
  generateBaseCsvTemplate,
  generateBaseXlsxTemplate,
  parseAndValidateImportFile,
  sanitizeEntries,
} from '../../src/services/spreadsheet.service';
import { SyncService } from '../../src/services/sync.service';
import { initPopupShell } from '../../src/ui/popup';
import { createSpreadsheetView, type SpreadsheetView } from '../../src/ui/views/spreadsheet.view';
import {
  createMemoryStorageRepo,
  createMockAnkiRepo,
  createMockSheetsRepo,
  POPUP_HTML_FIXTURE,
} from './helpers';

const feature = await loadFeature('tests/bdd/features/sheets_and_tagging.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('Sheets tab exposes OPEN action and protects the single read-only duo tag', ({ Given, When, Then, And }) => {
    let container: HTMLDivElement;
    let view: SpreadsheetView;
    const sheets = createMockSheetsRepo([
      { word: '사과', translation: 'apple', romanization: 'sagwa', tags: 'duo, fruit' },
    ]);

    Given('the user has connected Google Sheets with Korean vocabulary', async () => {
      container = document.createElement('div');
      document.body.appendChild(container);
    });

    When('the user opens the Sheets tab', async () => {
      const storageRepo = createMemoryStorageRepo({
        duovocab_settings: {
          ...DEFAULT_APP_SETTINGS,
          selectedFromLanguage: 'en',
          selectedLearningLanguage: 'ko',
        },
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
      const anki = createMockAnkiRepo();
      view = createSpreadsheetView({
        storageRepo,
        sheetsRepo: sheets.repo,
        ankiRepo: anki.repo,
        duolingoRepo: {} as DuolingoRepository,
        syncService: new SyncService({ storageRepo, sheetsRepo: sheets.repo, ankiRepo: anki.repo }),
        sendBackgroundMessage: async <T,>() => ({ ok: false, authenticated: false, error: 'offline' }) as T,
        onLoadingChange: () => undefined,
        onConnectionsChanged: () => undefined,
      }) as SpreadsheetView;
      view.mount(container);
      await view.whenReady();
    });

    Then('the Actions row ends with a white OPEN button', () => {
      const row = container.querySelector('.spreadsheet-actions-row') as HTMLElement;
      const openBtn = container.querySelector('#btn-open-sheet') as HTMLButtonElement;
      expect(row.lastElementChild).toBe(openBtn);
      expect(openBtn.classList.contains('btn-secondary')).toBe(true);
      expect(openBtn.textContent).toBe('Open');
    });

    And('the row displays exactly one read-only yellow duo tag chip', () => {
      const chips = container.querySelectorAll('.tag-chip-duo');
      expect(chips).toHaveLength(1);
      expect(chips[0]?.classList.contains('badge-gold')).toBe(true);
      expect(chips[0]?.classList.contains('tag-chip--readonly')).toBe(true);
      expect(chips[0]?.getAttribute('aria-readonly')).toBe('true');
    });

    And('editing row tags cannot remove the duo tag', async () => {
      await view.controller.updateRow(0, { tags: ['custom'] });
      expect(view.controller.getState().entries[0]?.tags).toEqual(['duo', 'custom']);
      view.unmount();
      container.remove();
    });
  });

  Scenario('Bulk tagging handles ascending and descending ranges and protects duo on removal', ({ Given, When, Then }) => {
    let entries: VocabEntry[] = [];
    let removeWarning = '';

    Given('the course sheet contains 4 entries starting at row 2', () => {
      entries = ['사과', '물', '책', '커피'].map((word, idx) => ({
        id: word,
        word,
        translation: `t-${idx}`,
        romanization: '',
        romanizationCustomized: false,
        tags: idx === 0 ? ['duo'] : [],
        source: idx === 0 ? 'duolingo' : 'manual',
        contentHash: `h-${idx}`,
      }));
    });

    When('the user assigns tags "unit1, core" using descending row range 4 to 2', () => {
      const assigned = bulkAssignTags(
        entries,
        { kind: 'index', start: '4', end: '2' },
        'unit1, core',
      );
      entries = [...assigned.entries];
    });

    Then('entries on rows 2 through 4 receive "unit1" and "core"', () => {
      expect(entries[0]?.tags).toEqual(['duo', 'unit1', 'core']);
      expect(entries[1]?.tags).toEqual(['unit1', 'core']);
      expect(entries[2]?.tags).toEqual(['unit1', 'core']);
      expect(entries[3]?.tags).toEqual([]);
    });

    When('the user attempts to remove "duo, unit1" from row range 2 to 4', () => {
      const removed = bulkRemoveTags(
        entries,
        { kind: 'index', start: '2', end: '4' },
        'duo, unit1',
      );
      entries = [...removed.entries];
      removeWarning = removed.warning ?? '';
    });

    Then('"unit1" is removed while "duo" remains protected with a warning', () => {
      expect(entries[0]?.tags).toEqual(['duo', 'core']);
      expect(entries[1]?.tags).toEqual(['core']);
      expect(entries[2]?.tags).toEqual(['core']);
      expect(removeWarning.toLowerCase()).toContain('duo');
    });
  });

  Scenario('Sanitize cleans incomplete rows safely and preserves user sheets', ({ Given, When, Then, And }) => {
    let entries: VocabEntry[] = [];
    let loggedInResult!: ReturnType<typeof sanitizeEntries>;
    let loggedOutResult!: ReturnType<typeof sanitizeEntries>;

    Given('the sheet contains incomplete rows, a stale duo row, and a valid manual word', () => {
      entries = [
        { id: 'manual1', word: '차', translation: 'tea', romanization: 'cha', romanizationCustomized: false, tags: [], source: 'manual', contentHash: '1' },
        { id: 'stale', word: '낡은', translation: 'stale', romanization: '', romanizationCustomized: false, tags: ['duo'], source: 'duolingo', contentHash: '2' },
        { id: 'incomplete', word: '빈', translation: '', romanization: '', romanizationCustomized: false, tags: [], source: 'manual', contentHash: '3' },
      ];
    });

    When('the user runs Sanitize while logged into Duolingo', () => {
      loggedInResult = sanitizeEntries(
        entries,
        [{ word: '물', translation: 'water', fromLanguage: 'en', learningLanguage: 'ko' }],
        DEFAULT_APP_SETTINGS,
        'ko',
      );
    });

    Then('incomplete rows and stale duo rows are removed', () => {
      const words = loggedInResult.entries.map((e) => e.word);
      expect(words).not.toContain('빈');
      expect(words).not.toContain('낡은');
    });

    And('valid manual words without tags are preserved', () => {
      expect(loggedInResult.entries.map((e) => e.word)).toContain('차');
    });

    And('duo-tagged rows stay at the top with "duo" first', () => {
      expect(loggedInResult.entries[0]?.word).toBe('물');
      expect(loggedInResult.entries[0]?.tags[0]).toBe('duo');
    });

    When('the user runs Sanitize while logged out of Duolingo', () => {
      loggedOutResult = sanitizeEntries(entries, null, DEFAULT_APP_SETTINGS, 'ko');
    });

    Then('duo-tagged rows are not pruned and a warning is returned', () => {
      expect(loggedOutResult.entries.map((e) => e.word)).toContain('낡은');
      expect(loggedOutResult.warning).toBeDefined();
    });
  });

  Scenario('Romanization controls react automatically when switching between non-Roman and Roman courses', ({ Given, When, Then }) => {
    let shell: Awaited<ReturnType<typeof initPopupShell>> | null = null;
    let activeCourse = {
      id: 'DUOLINGO_KO_EN',
      title: 'Korean',
      fromLanguage: 'en',
      learningLanguage: 'ko',
    };

    Given('the active course is Korean', async () => {
      document.body.innerHTML = POPUP_HTML_FIXTURE;
      const storageRepo = createMemoryStorageRepo({
        duovocab_settings: {
          ...DEFAULT_APP_SETTINGS,
          selectedCourseId: 'DUOLINGO_KO_EN',
          selectedFromLanguage: 'en',
          selectedLearningLanguage: 'ko',
        },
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
        getActiveCourse: () => activeCourse,
        sendBackgroundMessage: async <T,>() => ({ authenticated: false, reason: 'logged_out', message: '' }) as T,
      });
    });

    When('the user views the Settings and Sheets tabs', async () => {
      shell!.switchTab('settings');
      await vi.waitFor(() => {
        expect(document.querySelector('[data-accordion-id="settings.romanization"]')).not.toBeNull();
      });
    });

    Then('the Romanization section and Fill Romanization button are visible', async () => {
      const romSection = document.querySelector('[data-accordion-id="settings.romanization"]') as HTMLElement;
      expect(romSection.hidden).toBe(false);
      shell!.switchTab('spreadsheet');
      await vi.waitFor(() => {
        const btn = document.querySelector('#btn-fill-romanization') as HTMLButtonElement | null;
        expect(btn).not.toBeNull();
        expect(btn?.hidden).toBe(false);
      });
    });

    When('the user switches the active course to German', async () => {
      activeCourse = {
        id: 'DUOLINGO_DE_EN',
        title: 'German',
        fromLanguage: 'en',
        learningLanguage: 'de',
      };
      await shell!.context.storageRepo.saveSettings({
        selectedCourseId: 'DUOLINGO_DE_EN',
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'de',
      });
      await shell!.context.onCourseChanged?.(activeCourse);
    });

    Then('the Romanization section, Fill Romanization button, and Romanization column are hidden', async () => {
      await vi.waitFor(() => {
        const btn = document.querySelector('#btn-fill-romanization') as HTMLButtonElement;
        expect(btn.hidden).toBe(true);
        const headers = Array.from(document.querySelectorAll('#spreadsheet-table thead th')).map(
          (th) => th.textContent,
        );
        expect(headers).not.toContain('Romanization');
      });
      shell!.switchTab('settings');
      await vi.waitFor(() => {
        const romSection = document.querySelector('[data-accordion-id="settings.romanization"]') as HTMLElement;
        expect(romSection.hidden).toBe(true);
      });
      shell!.destroy();
    });
  });

  Scenario('Import validates CSV headers, strictly inspects Excel sheets, and provides templates', ({ Given, When, Then }) => {
    let csvTemplateText = '';
    let xlsxTemplateBytes: Uint8Array = new Uint8Array();
    let badCsvResult!: ReturnType<typeof parseAndValidateImportFile>;
    let partialXlsxResult!: ReturnType<typeof parseAndValidateImportFile>;

    Given('the user downloads both CSV and XLSX templates for Korean', () => {
      const csvBytes = generateBaseCsvTemplate(DEFAULT_APP_SETTINGS, 'ko');
      csvTemplateText = new TextDecoder('utf-8').decode(csvBytes);
      xlsxTemplateBytes = generateBaseXlsxTemplate('en', 'ko', DEFAULT_APP_SETTINGS);
      expect(csvTemplateText).toContain('Romanization');
    });

    Then('the XLSX template contains a worksheet named "EN -> KO"', () => {
      const wb = XLSX.read(xlsxTemplateBytes, { type: 'array' });
      expect(wb.SheetNames).toEqual(['EN -> KO']);
    });

    When('the user imports a CSV with mismatched headers for German', () => {
      const badCsv = 'Word,Translation,Romanization,Tags\nApfel,apple,apfel,duo\n';
      badCsvResult = parseAndValidateImportFile({
        fileName: 'bad.csv',
        data: new TextEncoder().encode(badCsv).buffer as ArrayBuffer,
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'de',
        settings: DEFAULT_APP_SETTINGS,
      });
    });

    Then('zero entries are imported and a warning is returned', () => {
      expect(badCsvResult.ok).toBe(false);
      expect(badCsvResult.worksheets).toHaveLength(0);
      expect(badCsvResult.warning ?? badCsvResult.error).toBeTruthy();
    });

    When('the user imports an XLSX with valid "EN -> KO" and invalid "Notes" worksheets', () => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ['Word', 'Translation', 'Romanization', 'Tags'],
          ['물', 'water', 'mul', 'basics'],
        ]),
        'EN -> KO',
      );
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([['Random', 'Stuff']]),
        'Notes',
      );
      const written = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
      partialXlsxResult = parseAndValidateImportFile({
        fileName: 'mixed.xlsx',
        data: written,
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'de',
        settings: DEFAULT_APP_SETTINGS,
      });
    });

    Then('only the "EN -> KO" worksheet is imported and "Notes" is reported as skipped', () => {
      expect(partialXlsxResult.worksheets).toHaveLength(1);
      expect(partialXlsxResult.worksheets[0]?.sheetTitle).toBe('EN -> KO');
      expect(partialXlsxResult.skippedSheets.map((s) => s.sheetName)).toContain('Notes');
      expect(partialXlsxResult.warning).toContain('Notes');
    });
  });
});
