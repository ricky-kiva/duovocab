import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  computeEntryContentHash,
  type DuolingoLexeme,
  type VocabEntry,
} from '../src/models/vocab';
import { formatVocabRomanization } from '../src/services/romanize.service';
import {
  bulkAssignTags,
  bulkRemoveTags,
  fillMissingRomanization,
  generateBaseCsvTemplate,
  generateBaseXlsxTemplate,
  parseAndValidateImportFile,
  parseImportedSpreadsheetFile,
  parseSpreadsheetRows,
  parseTagList,
  sanitizeEntries,
  toSheetRows,
} from '../src/services/spreadsheet.service';

function makeEntry(
  overrides: Partial<VocabEntry> & Pick<VocabEntry, 'word' | 'translation'>,
): VocabEntry {
  const romanization = overrides.romanization ?? '';
  const tags = overrides.tags ?? ['duo'];
  return {
    id: overrides.id ?? overrides.word.trim().normalize('NFC').toLowerCase(),
    word: overrides.word,
    translation: overrides.translation,
    romanization,
    romanizationCustomized: overrides.romanizationCustomized ?? false,
    tags,
    source: overrides.source ?? 'duolingo',
    contentHash:
      overrides.contentHash ??
      computeEntryContentHash({
        word: overrides.word,
        translation: overrides.translation,
        romanization,
        tags,
      }),
  };
}

function encodeUtf8(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

describe('spreadsheet.service', () => {
  describe('parseTagList & toSheetRows & parseSpreadsheetRows', () => {
    it('parses, trims, deduplicates, and normalizes duo tag', () => {
      expect(parseTagList(' travel , Duo , food , travel , , duo ')).toEqual([
        'travel',
        'duo',
        'food',
      ]);
    });

    it('derives source and places duo at index 0, and detects customized romanization vs standard/simplified', () => {
      const standardRom = formatVocabRomanization(
        '여우',
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );
      const simplifiedRom = formatVocabRomanization(
        '여우',
        { disableRomanization: false, simplifyRomanization: true },
        'ko',
      );

      const entries = parseSpreadsheetRows(
        [
          { word: '여우', translation: 'fox', romanization: standardRom, tags: 'animals, duo' },
          { word: '여우2', translation: 'fox2', romanization: simplifiedRom, tags: 'duo' },
          { word: '사과', translation: 'apple', romanization: 'custom-sa-gwa', tags: 'fruit' },
          { word: '물', translation: 'water', romanization: 'mul', tags: '' },
        ],
        {
          learningLanguage: 'ko',
          customRomanizedKeys: new Set(['물']),
        },
      );

      expect(entries[0]!.source).toBe('duolingo');
      expect(entries[0]!.tags).toEqual(['duo', 'animals']);
      expect(entries[0]!.romanizationCustomized).toBe(false);

      expect(entries[1]!.romanizationCustomized).toBe(true); // '여우2' simplified != '여우2' standard/simplified for 여우2
      expect(entries[2]!.source).toBe('manual');
      expect(entries[2]!.romanizationCustomized).toBe(true);

      expect(entries[3]!.source).toBe('manual');
      expect(entries[3]!.romanizationCustomized).toBe(true); // forced by customRomanizedKeys

      const roundTripped = toSheetRows([entries[0]!, entries[2]!]);
      expect(roundTripped).toEqual([
        { word: '여우', translation: 'fox', romanization: standardRom, tags: 'duo, animals' },
        { word: '사과', translation: 'apple', romanization: 'custom-sa-gwa', tags: 'fruit' },
      ]);
    });

    it('treats simplified romanization of the same word as non-customized', () => {
      const simplifiedRom = formatVocabRomanization(
        '여우',
        { disableRomanization: false, simplifyRomanization: true },
        'ko',
      );
      const entries = parseSpreadsheetRows(
        [{ word: '여우', translation: 'fox', romanization: simplifiedRom, tags: 'duo' }],
        { learningLanguage: 'ko' },
      );

      expect(entries[0]!.romanizationCustomized).toBe(false);
    });
  });

  describe('bulkAssignTags & bulkRemoveTags', () => {
    const sampleEntries: VocabEntry[] = [
      makeEntry({ word: '하나', translation: 'one', tags: ['duo'], source: 'duolingo' }),
      makeEntry({ word: '둘', translation: 'two', tags: ['duo', 'numbers'], source: 'duolingo' }),
      makeEntry({ word: '셋', translation: 'three', tags: ['manual_num', 'core'], source: 'manual' }),
      makeEntry({ word: '넷', translation: 'four', tags: ['other', 'core'], source: 'manual' }),
    ];

    it('assigns deduplicated tags across 2-based sheet row index range (row 1 is headers) and keeps duo at index 0', () => {
      const res = bulkAssignTags(
        sampleEntries,
        { kind: 'index', start: '2', end: '4' },
        'unit1, numbers, duo, unit1',
      );

      expect(res.error).toBeUndefined();
      expect(res.matchedCount).toBe(3);
      expect(res.entries[0]!.tags).toEqual(['duo', 'unit1', 'numbers']);
      expect(res.entries[1]!.tags).toEqual(['duo', 'numbers', 'unit1']);
      expect(res.entries[2]!.tags).toEqual(['duo', 'manual_num', 'core', 'unit1', 'numbers']);
      expect(res.entries[3]!.tags).toEqual(['other', 'core']);
    });

    it('supports both ascending and descending ranges for index, word, and translation', () => {
      const ascIdx = bulkAssignTags(sampleEntries, { kind: 'index', start: '2', end: '4' }, 'grp');
      const descIdx = bulkAssignTags(sampleEntries, { kind: 'index', start: '4', end: '2' }, 'grp');
      expect(descIdx.error).toBeUndefined();
      expect(descIdx.matchedCount).toBe(3);
      expect(descIdx.entries.map((e) => e.tags)).toEqual(ascIdx.entries.map((e) => e.tags));

      const ascWord = bulkAssignTags(sampleEntries, { kind: 'word', start: '둘', end: '넷' }, 'wgrp');
      const descWord = bulkAssignTags(sampleEntries, { kind: 'word', start: '넷', end: '둘' }, 'wgrp');
      expect(descWord.error).toBeUndefined();
      expect(descWord.matchedCount).toBe(3);
      expect(descWord.entries.map((e) => e.tags)).toEqual(ascWord.entries.map((e) => e.tags));

      const ascTrans = bulkAssignTags(sampleEntries, { kind: 'translation', start: 'one', end: 'three' }, 'tgrp');
      const descTrans = bulkAssignTags(sampleEntries, { kind: 'translation', start: 'three', end: 'one' }, 'tgrp');
      expect(descTrans.error).toBeUndefined();
      expect(descTrans.matchedCount).toBe(3);
      expect(descTrans.entries.map((e) => e.tags)).toEqual(ascTrans.entries.map((e) => e.tags));
    });

    it('assigns tags across inclusive word range', () => {
      const res = bulkAssignTags(
        sampleEntries,
        { kind: 'word', start: '둘', end: '셋' },
        'core',
      );

      expect(res.error).toBeUndefined();
      expect(res.matchedCount).toBe(2);
      expect(res.entries[0]!.tags).toEqual(['duo']);
      expect(res.entries[1]!.tags).toEqual(['duo', 'numbers', 'core']);
      expect(res.entries[2]!.tags).toEqual(['manual_num', 'core']);
      expect(res.entries[3]!.tags).toEqual(['other', 'core']);
    });

    it('assigns tags across inclusive translation range', () => {
      const res = bulkAssignTags(
        sampleEntries,
        { kind: 'translation', start: 'two', end: 'four' },
        'counting',
      );

      expect(res.error).toBeUndefined();
      expect(res.matchedCount).toBe(3);
      expect(res.entries[0]!.tags).toEqual(['duo']);
      expect(res.entries[1]!.tags).toEqual(['duo', 'numbers', 'counting']);
      expect(res.entries[2]!.tags).toEqual(['manual_num', 'core', 'counting']);
      expect(res.entries[3]!.tags).toEqual(['other', 'core', 'counting']);
    });

    it('returns error with matchedCount: 0 on invalid bounds (including row 1 header) or missing terms', () => {
      const headerRow = bulkAssignTags(
        sampleEntries,
        { kind: 'index', start: '1', end: '2' },
        'a',
      );
      expect(headerRow.matchedCount).toBe(0);
      expect(headerRow.error).toMatch(/2/);

      const outOfBounds = bulkAssignTags(
        sampleEntries,
        { kind: 'index', start: '2', end: '6' },
        'a',
      );
      expect(outOfBounds.matchedCount).toBe(0);
      expect(outOfBounds.error).toBeDefined();
      expect(outOfBounds.entries).toEqual(sampleEntries);

      const nonIntIdx = bulkAssignTags(
        sampleEntries,
        { kind: 'index', start: '2.5', end: '3' },
        'a',
      );
      expect(nonIntIdx.matchedCount).toBe(0);
      expect(nonIntIdx.error).toBeDefined();

      const missingTranslation = bulkAssignTags(
        sampleEntries,
        { kind: 'translation', start: 'one', end: 'ninety' },
        'a',
      );
      expect(missingTranslation.matchedCount).toBe(0);
      expect(missingTranslation.error).toBeDefined();

      const emptyTags = bulkAssignTags(
        sampleEntries,
        { kind: 'index', start: '2', end: '3' },
        '  ,  ',
      );
      expect(emptyTags.matchedCount).toBe(0);
      expect(emptyTags.error).toBeDefined();
    });

    it('bulkRemoveTags removes custom tags in ascending/descending ranges and protects duo tag', () => {
      const res = bulkRemoveTags(
        sampleEntries,
        { kind: 'index', start: '5', end: '3' },
        'core, DUO, numbers',
      );

      expect(res.error).toBeUndefined();
      expect(res.matchedCount).toBe(3);
      expect(res.removedTagCount).toBe(3); // numbers on둘, core on셋, core on넷
      expect(res.blockedProtectedTags).toEqual(['duo']);
      expect(res.warning).toMatch(/duo.*protected/i);
      expect(res.entries[0]!.tags).toEqual(['duo']);
      expect(res.entries[1]!.tags).toEqual(['duo']);
      expect(res.entries[2]!.tags).toEqual(['manual_num']);
      expect(res.entries[3]!.tags).toEqual(['other']);

      const duoOnly = bulkRemoveTags(
        sampleEntries,
        { kind: 'index', start: '2', end: '3' },
        'duo',
      );
      expect(duoOnly.error).toBeUndefined();
      expect(duoOnly.removedTagCount).toBe(0);
      expect(duoOnly.blockedProtectedTags).toEqual(['duo']);
      expect(duoOnly.warning).toMatch(/protected/i);
      expect(duoOnly.entries[0]!.tags).toEqual(['duo']);
      expect(duoOnly.entries[1]!.tags).toEqual(['duo', 'numbers']);
    });
  });

  describe('sanitizeEntries', () => {
    it('logged-out guard: skips duo pruning when duolingoLexemes is null and returns warning', () => {
      const existing: VocabEntry[] = [
        makeEntry({ word: '사과', translation: 'apple', tags: ['duo', 'fruit'], source: 'duolingo' }),
        makeEntry({ word: '바나나', translation: '', tags: ['manual'], source: 'manual' }),
        makeEntry({ word: '커피', translation: 'coffee', tags: [], source: 'manual' }),
      ];

      const res = sanitizeEntries(
        existing,
        null,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );

      expect(res.duolingoCheckSkipped).toBe(true);
      expect(res.warning).toBeTruthy();
      expect(res.removedIncompleteCount).toBe(1);
      expect(res.removedStaleDuoCount).toBe(0);
      expect(res.reinsertedDuoCount).toBe(0);
      expect(res.entries.map((e) => e.word)).toEqual(['사과', '커피']);
    });

    it('drops incomplete rows (missing word, missing translation, tags without word) and keeps tagless complete rows', () => {
      const existing: VocabEntry[] = [
        makeEntry({ word: '책', translation: '', tags: ['manual'], source: 'manual' }),
        makeEntry({ word: '', translation: 'pen', tags: ['manual'], source: 'manual' }),
        makeEntry({ word: '   ', translation: '', tags: ['orphan_tag'], source: 'manual' }),
        makeEntry({ word: '물', translation: 'water', tags: [], source: 'manual' }),
      ];

      const res = sanitizeEntries(
        existing,
        [],
        { disableRomanization: true, simplifyRomanization: false },
        'ko',
      );

      expect(res.duolingoCheckSkipped).toBe(false);
      expect(res.removedIncompleteCount).toBe(3);
      expect(res.entries).toHaveLength(1);
      expect(res.entries[0]!.word).toBe('물');
      expect(res.entries[0]!.tags).toEqual([]);
    });

    it('drops absent/mismatched duo rows, re-inserts missing/mismatched Duolingo lexemes with duo first, and sorts duo to top', () => {
      const existing: VocabEntry[] = [
        makeEntry({ word: '커피', translation: 'coffee', tags: ['drink'], source: 'manual' }),
        makeEntry({ word: '삭제됨', translation: 'deleted', tags: ['duo'], source: 'duolingo' }),
        makeEntry({ word: '사과', translation: 'wrong translation', tags: ['duo', 'fruit'], source: 'duolingo' }),
        makeEntry({ word: '한국어', translation: 'Korean', tags: ['core', 'duo'], source: 'duolingo' }),
      ];

      const lexemes: DuolingoLexeme[] = [
        { word: '한국어', translation: 'Korean', fromLanguage: 'en', learningLanguage: 'ko' },
        { word: '사과', translation: 'apple', fromLanguage: 'en', learningLanguage: 'ko' },
        { word: '우유', translation: 'milk', fromLanguage: 'en', learningLanguage: 'ko' },
      ];

      const res = sanitizeEntries(
        existing,
        lexemes,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );

      expect(res.duolingoCheckSkipped).toBe(false);
      expect(res.removedStaleDuoCount).toBe(2); // 삭제됨 (absent) + 사과 (mismatched translation)
      expect(res.reinsertedDuoCount).toBe(2); // 사과 + 우유

      // All duo entries sorted to top preserving relative order (existing 한국어 first, then re-inserted 사과, 우유), manual 커피 at bottom
      expect(res.entries.map((e) => e.word)).toEqual(['한국어', '사과', '우유', '커피']);
      expect(res.entries[0]!.tags).toEqual(['duo', 'core']);
      expect(res.entries[1]!.translation).toBe('apple');
      expect(res.entries[1]!.tags).toEqual(['duo']);
      expect(res.entries[2]!.tags).toEqual(['duo']);
      expect(res.entries[3]!.source).toBe('manual');
    });

    it('applies simplifyRomanization and disableRomanization while preserving romanizationCustomized unless disabled', () => {
      const existing: VocabEntry[] = [
        makeEntry({
          word: '여우',
          translation: 'fox',
          romanization: 'yeou',
          romanizationCustomized: false,
          tags: ['duo'],
          source: 'duolingo',
        }),
        makeEntry({
          word: '사과',
          translation: 'apple',
          romanization: 'my-custom-apple',
          romanizationCustomized: true,
          tags: ['duo'],
          source: 'duolingo',
        }),
      ];

      const lexemes: DuolingoLexeme[] = [
        { word: '여우', translation: 'fox', fromLanguage: 'en', learningLanguage: 'ko' },
        { word: '사과', translation: 'apple', fromLanguage: 'en', learningLanguage: 'ko' },
      ];

      const simplified = sanitizeEntries(
        existing,
        lexemes,
        { disableRomanization: false, simplifyRomanization: true },
        'ko',
      );
      expect(simplified.entries[0]!.romanization).toBe('yôu');
      expect(simplified.entries[0]!.romanizationCustomized).toBe(false);
      expect(simplified.entries[1]!.romanization).toBe('my-custom-apple');
      expect(simplified.entries[1]!.romanizationCustomized).toBe(true);

      const disabled = sanitizeEntries(
        simplified.entries,
        lexemes,
        { disableRomanization: true, simplifyRomanization: true },
        'ko',
      );
      expect(disabled.entries[0]!.romanization).toBe('');
      expect(disabled.entries[1]!.romanization).toBe('');
    });

    it('completes 5,000-entry O(N) sanitize well under 500ms', () => {
      const existing: VocabEntry[] = Array.from({ length: 5000 }, (_, i) =>
        makeEntry({
          word: `단어${i}`,
          translation: `word ${i}`,
          romanization: `daneo${i}`,
          tags: i % 2 === 0 ? ['duo', 'batch'] : ['manual_tag'],
          source: i % 2 === 0 ? 'duolingo' : 'manual',
        }),
      );
      const lexemes: DuolingoLexeme[] = Array.from({ length: 2500 }, (_, i) => ({
        word: `단어${i * 2}`,
        translation: `word ${i * 2}`,
        fromLanguage: 'en',
        learningLanguage: 'ko',
      }));

      const t0 = performance.now();
      const res = sanitizeEntries(
        existing,
        lexemes,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );
      const elapsedMs = performance.now() - t0;

      expect(res.entries).toHaveLength(5000);
      expect(elapsedMs).toBeLessThan(500);
    });

    it('promotes manual entries matching current Duolingo lexemes without creating duplicates', () => {
      const existing: VocabEntry[] = [
        makeEntry({
          word: '사과',
          translation: 'manual apple note',
          romanization: 'custom-sagwa',
          romanizationCustomized: true,
          tags: ['fruit', 'core'],
          source: 'manual',
        }),
        makeEntry({
          word: '커피',
          translation: 'coffee',
          romanization: '',
          tags: ['drink'],
          source: 'manual',
        }),
      ];

      const lexemes: DuolingoLexeme[] = [
        { word: '사과', translation: 'apple', fromLanguage: 'en', learningLanguage: 'ko' },
      ];

      const res = sanitizeEntries(
        existing,
        lexemes,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );

      expect(res.reinsertedDuoCount).toBe(0);
      expect(res.removedStaleDuoCount).toBe(0);
      expect(res.entries).toHaveLength(2);
      expect(res.entries.map((e) => e.word)).toEqual(['사과', '커피']);

      const promoted = res.entries[0]!;
      expect(promoted.source).toBe('duolingo');
      expect(promoted.translation).toBe('apple');
      expect(promoted.tags).toEqual(['duo', 'fruit', 'core']);
      expect(promoted.romanization).toBe('custom-sagwa');
      expect(promoted.romanizationCustomized).toBe(true);
    });

    it('deduplicates duplicate manual rows by normalized key while keeping the first occurrence', () => {
      const existing: VocabEntry[] = [
        makeEntry({
          word: '커피',
          translation: 'coffee',
          romanization: 'keopi',
          tags: ['drink'],
          source: 'manual',
        }),
        makeEntry({
          word: '  커피 ',
          translation: 'coffee duplicate',
          romanization: 'dup',
          tags: ['extra'],
          source: 'manual',
        }),
      ];

      const res = sanitizeEntries(
        existing,
        [],
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );

      expect(res.entries).toHaveLength(1);
      expect(res.entries[0]!.word).toBe('커피');
      expect(res.entries[0]!.translation).toBe('coffee');
      expect(res.entries[0]!.tags).toEqual(['drink']);
    });
  });

  describe('fillMissingRomanization', () => {
    it('populates romanization only for unromanized non-Roman manual words when enabled', () => {
      const entries: VocabEntry[] = [
        makeEntry({ word: '김치', translation: 'kimchi', romanization: '', tags: ['food'], source: 'manual' }),
        makeEntry({ word: '비빔밥', translation: 'bibimbap', romanization: 'existing', tags: [], source: 'manual' }),
        makeEntry({ word: 'bonjour', translation: 'hello', romanization: '', tags: [], source: 'manual' }),
        makeEntry({ word: '한국어', translation: 'Korean', romanization: '', tags: ['duo'], source: 'duolingo' }),
      ];

      const res = fillMissingRomanization(
        entries,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );

      expect(res.updatedCount).toBe(1);
      expect(res.entries[0]!.romanization).toBe('gimchi');
      expect(res.entries[1]!.romanization).toBe('existing');
      expect(res.entries[2]!.romanization).toBe('');
      expect(res.entries[3]!.romanization).toBe(''); // duolingo entry untouched

      const disabledRes = fillMissingRomanization(
        entries,
        { disableRomanization: true, simplifyRomanization: false },
        'ko',
      );
      expect(disabledRes.updatedCount).toBe(0);
      expect(disabledRes.entries).toEqual(entries);
    });
  });

  describe('parseImportedSpreadsheetFile', () => {
    const existing: VocabEntry[] = [
      makeEntry({ word: '한국어', translation: 'Korean', romanization: 'hangukeo', tags: ['duo'], source: 'duolingo' }),
      makeEntry({ word: '물', translation: 'water', romanization: 'mul', tags: ['drink'], source: 'manual' }),
    ];

    it('imports CSV with UTF-8 BOM, strips duo tag, marks source manual, and skips existing Duolingo/duplicate rows', () => {
      const csv = [
        '\uFEFFword,TRANSLATION,Romanization,tags',
        '한국어,Overwritten Korean,fake,"duo, hack"',
        '김치,"kimchi, spicy",, "duo, food"',
        '물,water again,mul,drink',
        '여우,fox,custom-yeou,"duo, animal"',
        ',missing word,,tag',
      ].join('\r\n');

      const res = parseImportedSpreadsheetFile(
        'vocab.csv',
        encodeUtf8(csv),
        existing,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );

      expect(res.importedCount).toBe(2);
      expect(res.skippedCount).toBe(3); // 한국어 (existing duo), 물 (existing manual), missing word (incomplete)

      const duoKorean = res.entries.find((e) => e.word === '한국어')!;
      expect(duoKorean.source).toBe('duolingo');
      expect(duoKorean.translation).toBe('Korean');

      const kimchi = res.entries.find((e) => e.word === '김치')!;
      expect(kimchi.source).toBe('manual');
      expect(kimchi.tags).toEqual(['food']);
      expect(kimchi.translation).toBe('kimchi, spicy');
      expect(kimchi.romanization).toBe('gimchi');
      expect(kimchi.romanizationCustomized).toBe(false);

      const quotedCsv = 'Word,Translation,Tags\n"카페","cafe, ""coffee""\nshop",drink\n';
      const quotedRes = parseImportedSpreadsheetFile(
        'quoted.csv',
        encodeUtf8(quotedCsv),
        [],
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );
      expect(quotedRes.importedCount).toBe(1);
      expect(quotedRes.entries[0]!.translation).toBe('cafe, "coffee"\nshop');

      const fox = res.entries.find((e) => e.word === '여우')!;
      expect(fox.source).toBe('manual');
      expect(fox.tags).toEqual(['animal']);
      expect(fox.romanization).toBe('custom-yeou');
      expect(fox.romanizationCustomized).toBe(true);
    });

    it('imports 3-column TSV and XLSX/XLS files cleanly', () => {
      const tsv = 'Word\tTranslation\tTags\n책\tbook\t"duo, study"\n';
      const tsvRes = parseImportedSpreadsheetFile(
        'notes.tsv',
        encodeUtf8(tsv),
        existing,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );
      expect(tsvRes.importedCount).toBe(1);
      const book = tsvRes.entries.find((e) => e.word === '책')!;
      expect(book.source).toBe('manual');
      expect(book.tags).toEqual(['study']);
      expect(book.romanization).toBe('chaek');

      const ws = XLSX.utils.aoa_to_sheet([
        ['Word', 'Translation', 'Romanization', 'Tags'],
        ['우유', 'milk', '', 'duo, drink'],
      ]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
      const xlsxArr = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
      const xlsxRes = parseImportedSpreadsheetFile(
        'import.xlsx',
        xlsxArr,
        existing,
        { disableRomanization: true, simplifyRomanization: false },
        'ko',
      );
      expect(xlsxRes.importedCount).toBe(1);
      const milk = xlsxRes.entries.find((e) => e.word === '우유')!;
      expect(milk.source).toBe('manual');
      expect(milk.tags).toEqual(['drink']);
      expect(milk.romanization).toBe('');

      const xlsArr = XLSX.write(wb, { type: 'array', bookType: 'biff8' }) as ArrayBuffer;
      const xlsRes = parseImportedSpreadsheetFile(
        'legacy.xls',
        xlsArr,
        existing,
        { disableRomanization: false, simplifyRomanization: false },
        'ko',
      );
      expect(xlsRes.importedCount).toBe(1);
    });

    it('throws descriptive error for unsupported file extensions', () => {
      expect(() =>
        parseImportedSpreadsheetFile(
          'vocab.json',
          encodeUtf8('[]'),
          existing,
          { disableRomanization: false, simplifyRomanization: false },
        ),
      ).toThrow(/unsupported/i);
    });
  });

  describe('parseAndValidateImportFile', () => {
    it('validates CSV/TSV column headers strictly against Roman vs non-Roman target languages', () => {
      const validKoCsv = parseAndValidateImportFile({
        fileName: 'ko.csv',
        data: encodeUtf8('Word,Translation,Romanization,Tags\n김치,kimchi,gimchi,food\n'),
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'ko',
      });
      expect(validKoCsv.ok).toBe(true);
      expect(validKoCsv.ignoredLanguageSelection).toBe(false);
      expect(validKoCsv.worksheets).toHaveLength(1);
      expect(validKoCsv.worksheets[0]!.sheetTitle).toBe('EN -> KO');
      expect(validKoCsv.worksheets[0]!.entries).toHaveLength(1);

      const missingRomKoCsv = parseAndValidateImportFile({
        fileName: 'ko-bad.csv',
        data: encodeUtf8('Word,Translation,Tags\n김치,kimchi,food\n'),
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'ko',
      });
      expect(missingRomKoCsv.ok).toBe(false);
      expect(missingRomKoCsv.worksheets).toHaveLength(0);
      expect(missingRomKoCsv.warning).toMatch(/Romanization/i);

      const validDeTsv = parseAndValidateImportFile({
        fileName: 'de.tsv',
        data: encodeUtf8('Word\tTranslation\tTags\nHund\tdog\tanimals\n'),
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'de',
      });
      expect(validDeTsv.ok).toBe(true);
      expect(validDeTsv.worksheets[0]!.sheetTitle).toBe('EN -> DE');
      expect(validDeTsv.worksheets[0]!.includeRomanizationColumn).toBe(false);

      const unexpectedRomDeTsv = parseAndValidateImportFile({
        fileName: 'de-bad.tsv',
        data: encodeUtf8('Word\tTranslation\tRomanization\tTags\nHund\tdog\thund\tanimals\n'),
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'de',
      });
      expect(unexpectedRomDeTsv.ok).toBe(false);
      expect(unexpectedRomDeTsv.warning).toMatch(/unexpected.*Romanization/i);
    });

    it('imports matching strict XLSX/XLS worksheets (single, multiple, partial with warning) and rejects when none match', () => {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ['Word', 'Translation', 'Romanization', 'Tags'],
          ['물', 'water', 'mul', 'drink'],
        ]),
        'EN -> KO',
      );
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ['Word', 'Translation', 'Tags'],
          ['Katze', 'cat', 'animals'],
        ]),
        'EN -> DE',
      );
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ['Word', 'Translation', 'Tags'],
          ['ignored', 'row', ''],
        ]),
        'Sheet1',
      );
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ['Word', 'Translation', 'Tags'],
          ['legacy', 'format', ''],
        ]),
        'en->es',
      );
      const multiBytes = new Uint8Array(
        XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer,
      );

      const partialRes = parseAndValidateImportFile({
        fileName: 'multi.xlsx',
        data: multiBytes,
        selectedFromLanguage: 'fr',
        selectedLearningLanguage: 'it',
      });
      expect(partialRes.ok).toBe(true);
      expect(partialRes.ignoredLanguageSelection).toBe(true);
      expect(partialRes.worksheets.map((w) => w.sheetTitle)).toEqual(['EN -> KO', 'EN -> DE']);
      expect(partialRes.skippedSheets.map((s) => s.sheetName)).toEqual(['Sheet1', 'en->es']);
      expect(partialRes.warning).toContain('Sheet1');
      expect(partialRes.warning).toContain('en->es');

      const singleWb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        singleWb,
        XLSX.utils.aoa_to_sheet([
          ['Word', 'Translation', 'Romanization', 'Tags'],
          ['ねこ', 'cat', 'neko', 'animals'],
        ]),
        'EN -> JA',
      );
      const singleRes = parseAndValidateImportFile({
        fileName: 'single.xlsx',
        data: new Uint8Array(XLSX.write(singleWb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer),
        selectedFromLanguage: 'en',
        selectedLearningLanguage: 'de',
      });
      expect(singleRes.ok).toBe(true);
      expect(singleRes.ignoredLanguageSelection).toBe(true);
      expect(singleRes.worksheets.map((w) => w.sheetTitle)).toEqual(['EN -> JA']);
      expect(singleRes.warning).toBeUndefined();

      const badWb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        badWb,
        XLSX.utils.aoa_to_sheet([
          ['Word', 'Translation', 'Tags'],
          ['hola', 'hello', ''],
        ]),
        'My Notes',
      );
      const badRes = parseAndValidateImportFile({
        fileName: 'bad.xlsx',
        data: new Uint8Array(XLSX.write(badWb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer),
      });
      expect(badRes.ok).toBe(false);
      expect(badRes.worksheets).toHaveLength(0);
      expect(badRes.warning).toMatch(/EN -> KO/);
    });
  });

  describe('generateBaseCsvTemplate & generateBaseXlsxTemplate', () => {
    it('emits UTF-8 BOM + 4-column CSV with sample row when romanization is enabled', () => {
      const bytes = generateBaseCsvTemplate({ disableRomanization: false });
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const text = new TextDecoder('utf-8').decode(bytes.slice(3));
      const lines = text.split('\r\n');
      expect(lines[0]).toBe('Word,Translation,Romanization,Tags');
      expect(lines.length).toBeGreaterThanOrEqual(2);
      expect(lines[1]!.split(',').length).toBe(4);
    });

    it('emits UTF-8 BOM + 3-column CSV when disableRomanization is true or course is Roman-script', () => {
      const bytes = generateBaseCsvTemplate({ disableRomanization: true });
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const text = new TextDecoder('utf-8').decode(bytes.slice(3));
      const lines = text.split('\r\n');
      expect(lines[0]).toBe('Word,Translation,Tags');
      expect(lines.length).toBeGreaterThanOrEqual(2);
      expect(lines[1]!.split(',').length).toBe(3);

      const deBytes = generateBaseCsvTemplate({ disableRomanization: false }, 'de');
      const deText = new TextDecoder('utf-8').decode(deBytes.slice(3));
      expect(deText.split('\r\n')[0]).toBe('Word,Translation,Tags');
    });

    it('generates XLSX template with valid EN -> KO / EN -> DE worksheet names and matching columns', () => {
      const koBytes = generateBaseXlsxTemplate('en', 'ko');
      const koWb = XLSX.read(koBytes, { type: 'array' });
      expect(koWb.SheetNames).toEqual(['EN -> KO']);
      const koRows = XLSX.utils.sheet_to_json<string[]>(koWb.Sheets['EN -> KO']!, { header: 1 });
      expect(koRows[0]).toEqual(['Word', 'Translation', 'Romanization', 'Tags']);

      const deBytes = generateBaseXlsxTemplate('en', 'de');
      const deWb = XLSX.read(deBytes, { type: 'array' });
      expect(deWb.SheetNames).toEqual(['EN -> DE']);
      const deRows = XLSX.utils.sheet_to_json<string[]>(deWb.Sheets['EN -> DE']!, { header: 1 });
      expect(deRows[0]).toEqual(['Word', 'Translation', 'Tags']);
    });
  });
});
