import JSZip from 'jszip';
import initSqlJs from 'sql.js';
import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { computeEntryContentHash, type VocabEntry } from '../src/models/vocab';
import {
  ANKI_CARD_CSS,
  ANKI_MODEL_NAME,
  buildAnkiCardContent,
  escapeHtml,
  formatAnkiBack,
} from '../src/services/anki-card.service';
import {
  buildApkgExport,
  buildDelimitedExport,
  buildXlsxExport,
  resolveWasmUrl,
} from '../src/services/export.service';

function makeEntry(overrides: Partial<VocabEntry> & Pick<VocabEntry, 'word' | 'translation'>): VocabEntry {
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

describe('anki-card.service', () => {
  it('exposes Basic (and reversed card) model name and clean CSS', () => {
    expect(ANKI_MODEL_NAME).toBe('Basic (and reversed card)');
    expect(ANKI_CARD_CSS).toContain('.duovocab-word');
  });

  it('escapes HTML special characters and neutralizes XSS vectors', () => {
    expect(escapeHtml(`<script>alert("xss")</script> & 'img'`)).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;img&#39;',
    );
  });

  it('formats Back with <summary style="font-size: 0.8em;"> when romanization is present and omits it when empty', () => {
    expect(formatAnkiBack('한국어', 'hangukeo')).toBe(
      '<div class="duovocab-word">한국어</div>\n<summary style="font-size: 0.8em;">hangukeo</summary>',
    );
    expect(formatAnkiBack('hola', '')).toBe('<div class="duovocab-word">hola</div>');
    expect(formatAnkiBack('hola', '   ')).toBe('<div class="duovocab-word">hola</div>');
  });

  it('builds AnkiCardContent with escaped Front, Back, and tags', () => {
    const entry = makeEntry({
      word: '<img src=x onerror="alert(1)">',
      translation: 'bad & <script>evil()</script>',
      romanization: `'quoted' & "double"`,
      tags: ['duo', 'security'],
    });

    const card = buildAnkiCardContent(entry);
    expect(card.modelName).toBe('Basic (and reversed card)');
    expect(card.front).toBe('bad &amp; &lt;script&gt;evil()&lt;/script&gt;');
    expect(card.back).toBe(
      '<div class="duovocab-word">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</div>\n<summary style="font-size: 0.8em;">&#39;quoted&#39; &amp; &quot;double&quot;</summary>',
    );
    expect(card.tags).toEqual(['duo', 'security']);
    expect(card.css).toBe(ANKI_CARD_CSS);
  });
});

describe('export.service', () => {
  const sampleEntries: VocabEntry[] = [
    makeEntry({
      word: '한국어',
      translation: 'Korean, "language"',
      romanization: 'hangukeo',
      tags: ['duo', 'core'],
    }),
    makeEntry({
      word: '사과',
      translation: 'apple\napology',
      romanization: 'sagwa',
      tags: ['duo'],
    }),
  ];

  describe('buildDelimitedExport', () => {
    it('generates UTF-8 BOM RFC 4180 CSV with Romanization column', () => {
      const res = buildDelimitedExport(sampleEntries, ',', { deckTitle: 'Korean Vocab' });
      expect(res.filename).toBe('Korean Vocab.csv');
      expect(res.mimeType).toBe('text/csv;charset=utf-8');
      expect(res.data[0]).toBe(0xef);
      expect(res.data[1]).toBe(0xbb);
      expect(res.data[2]).toBe(0xbf);

      const text = new TextDecoder('utf-8').decode(res.data.slice(3));
      expect(text).toBe(
        [
          'Word,Translation,Romanization,Tags',
          '한국어,"Korean, ""language""",hangukeo,"duo, core"',
          '사과,"apple\napology",sagwa,duo',
        ].join('\r\n'),
      );
    });

    it('generates UTF-8 BOM TSV and quotes tab/newline/quote characters', () => {
      const tsvEntries: VocabEntry[] = [
        makeEntry({
          word: 'hello\tworld',
          translation: 'greeting',
          romanization: '',
          tags: ['duo'],
        }),
      ];
      const res = buildDelimitedExport(tsvEntries, '\t', { deckTitle: 'My Deck' });
      expect(res.filename).toBe('My Deck.tsv');
      expect(res.mimeType).toBe('text/tab-separated-values;charset=utf-8');
      expect(Array.from(res.data.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);

      const text = new TextDecoder('utf-8').decode(res.data.slice(3));
      expect(text).toBe('Word\tTranslation\tTags\r\n"hello\tworld"\tgreeting\tduo');
    });

    it('omits Romanization column when includeRomanization is false or all entries lack romanization', () => {
      const omittedByOpt = buildDelimitedExport(sampleEntries, ',', {
        includeRomanization: false,
      });
      const text1 = new TextDecoder('utf-8').decode(omittedByOpt.data.slice(3));
      expect(text1.split('\r\n')[0]).toBe('Word,Translation,Tags');

      const noRomEntries = [
        makeEntry({ word: 'hola', translation: 'hello', romanization: '', tags: ['duo'] }),
      ];
      const omittedByData = buildDelimitedExport(noRomEntries, ',');
      const text2 = new TextDecoder('utf-8').decode(omittedByData.data.slice(3));
      expect(text2.split('\r\n')[0]).toBe('Word,Translation,Tags');
    });
  });

  describe('buildXlsxExport', () => {
    it('exports a valid XLSX workbook round-trippable via SheetJS', () => {
      const res = buildXlsxExport(sampleEntries, { deckTitle: 'Duovocab KO' });
      expect(res.filename).toBe('Duovocab KO.xlsx');
      expect(res.mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );

      const wb = XLSX.read(res.data, { type: 'array' });
      expect(wb.SheetNames).toEqual(['Duovocab KO']);
      const sheet = wb.Sheets['Duovocab KO'];
      expect(sheet).toBeDefined();
      const rows = XLSX.utils.sheet_to_json<string[]>(sheet!, { header: 1 });
      expect(rows).toEqual([
        ['Word', 'Translation', 'Romanization', 'Tags'],
        ['한국어', 'Korean, "language"', 'hangukeo', 'duo, core'],
        ['사과', 'apple\napology', 'sagwa', 'duo'],
      ]);
    });

    it('omits Romanization column in XLSX when disabled or empty', () => {
      const res = buildXlsxExport(sampleEntries, { includeRomanization: false });
      const wb = XLSX.read(res.data, { type: 'array' });
      const firstSheet = wb.Sheets[wb.SheetNames[0]!]!;
      const rows = XLSX.utils.sheet_to_json<string[]>(firstSheet, { header: 1 });
      expect(rows[0]).toEqual(['Word', 'Translation', 'Tags']);
    });

    it('uses standardized EN -> KO worksheet name and Korean [Duovocab] filename when course languages are provided', () => {
      const res = buildXlsxExport(sampleEntries, {
        deckTitle: 'Duovocab',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      });
      expect(res.filename).toBe('Korean [Duovocab].xlsx');
      const wb = XLSX.read(res.data, { type: 'array' });
      expect(wb.SheetNames).toEqual(['EN -> KO']);
    });

    it('omits Romanization column for Roman-script learningLanguage even if entries contain romanization', () => {
      const latinEntries = [
        makeEntry({ word: 'Apfel', translation: 'apple', romanization: 'should-omit', tags: ['duo'] }),
      ];
      const csv = buildDelimitedExport(latinEntries, ',', {
        deckTitle: 'Duovocab',
        learningLanguage: 'de',
      });
      expect(csv.filename).toBe('German [Duovocab].csv');
      const csvText = new TextDecoder('utf-8').decode(csv.data.slice(3));
      expect(csvText.split('\r\n')[0]).toBe('Word,Translation,Tags');

      const xlsx = buildXlsxExport(latinEntries, {
        deckTitle: 'Duovocab',
        fromLanguage: 'en',
        learningLanguage: 'de',
      });
      const wb = XLSX.read(xlsx.data, { type: 'array' });
      expect(wb.SheetNames).toEqual(['EN -> DE']);
      const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['EN -> DE']!, { header: 1 });
      expect(rows[0]).toEqual(['Word', 'Translation', 'Tags']);
    });
  });

  describe('buildApkgExport', () => {
    it('creates a valid APKG zip with collection.anki2 SQLite tables, reversed model, and 2 cards per note', async () => {
      const res = await buildApkgExport(sampleEntries, { deckTitle: 'Korean Core' });
      expect(res.filename).toBe('Korean Core.apkg');
      expect(res.mimeType).toBe('application/apkg');

      const zip = await JSZip.loadAsync(res.data);
      const mediaJson = await zip.file('media')?.async('string');
      expect(mediaJson).toBe('{}');

      const dbBytes = await zip.file('collection.anki2')?.async('uint8array');
      expect(dbBytes).toBeDefined();

      const SQL = await initSqlJs();
      const db = new SQL.Database(dbBytes);
      try {
        const colRes = db.exec('SELECT ver, models, decks, dconf, conf, tags FROM col');
        expect(colRes).toHaveLength(1);
        const colRow = colRes[0]!.values[0]!;
        expect(colRow[0]).toBe(11);

        const models = JSON.parse(String(colRow[1])) as Record<
          string,
          { name: string; tmpls: Array<{ ord: number; name: string }>; css: string }
        >;
        const model = Object.values(models)[0]!;
        expect(model.name).toBe('Basic (and reversed card)');
        expect(model.tmpls).toHaveLength(2);
        expect(model.css).toBe(ANKI_CARD_CSS);

        const decks = JSON.parse(String(colRow[2])) as Record<string, { id: number; name: string }>;
        const targetDeck = Object.values(decks).find((d) => d.name === 'Korean Core');
        expect(targetDeck).toBeDefined();

        const notesRes = db.exec('SELECT id, guid, flds, sfld, csum, tags FROM notes ORDER BY id');
        expect(notesRes[0]!.values).toHaveLength(2);
        const firstNote = notesRes[0]!.values[0]!;
        expect(firstNote[2]).toBe(
          'Korean, &quot;language&quot;\x1f<div class="duovocab-word">한국어</div>\n<summary style="font-size: 0.8em;">hangukeo</summary>',
        );
        expect(firstNote[3]).toBe('Korean, &quot;language&quot;');
        expect(typeof firstNote[4]).toBe('number');
        expect(firstNote[4]).toBeGreaterThanOrEqual(0);
        expect(firstNote[5]).toBe(' duo core ');

        const cardsRes = db.exec('SELECT nid, did, ord FROM cards ORDER BY nid, ord');
        expect(cardsRes[0]!.values).toHaveLength(4);
        expect(cardsRes[0]!.values.map((r) => r[2])).toEqual([0, 1, 0, 1]);
        expect(cardsRes[0]!.values.every((r) => r[1] === targetDeck!.id)).toBe(true);
      } finally {
        db.close();
      }
    });

    it('omits <summary> romanization in APKG when includeRomanization is false', async () => {
      const res = await buildApkgExport(sampleEntries, { includeRomanization: false });
      const zip = await JSZip.loadAsync(res.data);
      const dbBytes = await zip.file('collection.anki2')!.async('uint8array');
      const SQL = await initSqlJs();
      const db = new SQL.Database(dbBytes);
      try {
        const notesRes = db.exec('SELECT flds FROM notes');
        for (const row of notesRes[0]!.values) {
          expect(String(row[0])).not.toContain('<summary');
        }
      } finally {
        db.close();
      }
    });

    it('avoids duplicating Default deck in col.decks when deckTitle is Default', async () => {
      const res = await buildApkgExport(sampleEntries, { deckTitle: 'Default' });
      const zip = await JSZip.loadAsync(res.data);
      const dbBytes = await zip.file('collection.anki2')!.async('uint8array');
      const SQL = await initSqlJs();
      const db = new SQL.Database(dbBytes);
      try {
        const colRes = db.exec('SELECT decks FROM col');
        const decks = JSON.parse(String(colRes[0]!.values[0]![0])) as Record<
          string,
          { id: number; name: string }
        >;
        const defaultDecks = Object.values(decks).filter((d) => d.name === 'Default');
        expect(defaultDecks).toHaveLength(1);
      } finally {
        db.close();
      }
    });

    it('uses per-language Korean [Duovocab] deck name and filename in APKG when learningLanguage is provided', async () => {
      const res = await buildApkgExport(sampleEntries, {
        deckTitle: 'Duovocab',
        learningLanguage: 'ko',
      });
      expect(res.filename).toBe('Korean [Duovocab].apkg');

      const zip = await JSZip.loadAsync(res.data);
      const dbBytes = await zip.file('collection.anki2')!.async('uint8array');
      const SQL = await initSqlJs();
      const db = new SQL.Database(dbBytes);
      try {
        const colRes = db.exec('SELECT decks FROM col');
        const decks = JSON.parse(String(colRes[0]!.values[0]![0])) as Record<
          string,
          { id: number; name: string }
        >;
        expect(Object.values(decks).some((d) => d.name === 'Korean [Duovocab]')).toBe(true);
      } finally {
        db.close();
      }
    });

    it('resolveWasmUrl prefers browser.runtime.getURL over chrome.runtime.getURL', () => {
      const globalObj = globalThis as unknown as {
        browser?: { runtime?: { getURL?: (p: string) => string } };
        chrome?: { runtime?: { getURL?: (p: string) => string } };
      };
      const prevBrowser = globalObj.browser;
      const prevChrome = globalObj.chrome;

      const browserGetUrl = vi.fn((p: string) => `moz-extension://id/${p}`);
      const chromeGetUrl = vi.fn((p: string) => `chrome-extension://id/${p}`);
      globalObj.browser = { runtime: { getURL: browserGetUrl } };
      globalObj.chrome = { runtime: { getURL: chromeGetUrl } };

      try {
        expect(resolveWasmUrl()).toBe('moz-extension://id/assets/sql-wasm.wasm');
        expect(browserGetUrl).toHaveBeenCalledWith('assets/sql-wasm.wasm');
        expect(chromeGetUrl).not.toHaveBeenCalled();

        delete globalObj.browser;
        expect(resolveWasmUrl()).toBe('chrome-extension://id/assets/sql-wasm.wasm');
        expect(chromeGetUrl).toHaveBeenCalledWith('assets/sql-wasm.wasm');
        expect(resolveWasmUrl('/custom/sql-wasm.wasm')).toBe('/custom/sql-wasm.wasm');
      } finally {
        if (prevBrowser === undefined) {
          delete globalObj.browser;
        } else {
          globalObj.browser = prevBrowser;
        }
        if (prevChrome === undefined) {
          delete globalObj.chrome;
        } else {
          globalObj.chrome = prevChrome;
        }
      }
    });
  });

  describe('5,000-entry performance benchmarks', () => {
    const bulkEntries: VocabEntry[] = Array.from({ length: 5000 }, (_, i) =>
      makeEntry({
        word: `단어${i}`,
        translation: `word ${i}, meaning ${i}`,
        romanization: `daneo${i}`,
        tags: ['duo', `batch${i % 10}`],
      }),
    );

    it('exports 5,000 entries to CSV, TSV, and XLSX under 1,500ms each', () => {
      const t0 = performance.now();
      const csv = buildDelimitedExport(bulkEntries, ',');
      const csvMs = performance.now() - t0;
      expect(csv.data.byteLength).toBeGreaterThan(0);
      expect(csvMs).toBeLessThan(1500);

      const t1 = performance.now();
      const tsv = buildDelimitedExport(bulkEntries, '\t');
      const tsvMs = performance.now() - t1;
      expect(tsv.data.byteLength).toBeGreaterThan(0);
      expect(tsvMs).toBeLessThan(1500);

      const t2 = performance.now();
      const xlsx = buildXlsxExport(bulkEntries);
      const xlsxMs = performance.now() - t2;
      expect(xlsx.data.byteLength).toBeGreaterThan(0);
      expect(xlsxMs).toBeLessThan(1500);
    });

    it('exports 5,000 entries to APKG under 3,000ms with 5,000 notes and 10,000 cards', async () => {
      // Warm up SQL.js WASM or measure end-to-end; both should easily be under 3,000ms
      const start = performance.now();
      const apkg = await buildApkgExport(bulkEntries, { deckTitle: 'Perf Deck' });
      const elapsedMs = performance.now() - start;

      expect(apkg.data.byteLength).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(3000);

      const zip = await JSZip.loadAsync(apkg.data);
      const dbBytes = await zip.file('collection.anki2')!.async('uint8array');
      const SQL = await initSqlJs();
      const db = new SQL.Database(dbBytes);
      try {
        const counts = db.exec(
          'SELECT (SELECT COUNT(*) FROM notes), (SELECT COUNT(*) FROM cards)',
        );
        expect(counts[0]!.values[0]).toEqual([5000, 10000]);
      } finally {
        db.close();
      }
    });
  });
});
