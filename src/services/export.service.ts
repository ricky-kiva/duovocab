import JSZip from 'jszip';
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import * as XLSX from 'xlsx';
import {
  buildLanguageDeckTitle,
  formatCoursePairLabel,
  type VocabEntry,
} from '../models/vocab';
import {
  ANKI_CARD_CSS,
  ANKI_MODEL_NAME,
  buildAnkiCardContent,
} from './anki-card.service';
import { isNonRomanLanguage } from './romanize.service';

export interface ExportOptions {
  readonly deckTitle?: string;
  readonly fromLanguage?: string;
  readonly learningLanguage?: string;
  readonly includeRomanization?: boolean;
  readonly sqlWasmUrl?: string;
}

export interface ExportResult {
  readonly filename: string;
  readonly mimeType: string;
  readonly data: Uint8Array;
}

const DEFAULT_DECK_TITLE = 'Duovocab';
const BASE91_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,./:;<=>?@[]^_`{|}~';

const sqlJsCache = new Map<string, Promise<SqlJsStatic>>();

function resolveDeckTitle(options?: ExportOptions): string {
  return buildLanguageDeckTitle(options?.deckTitle, options?.learningLanguage);
}

function sanitizeFilename(title: string): string {
  let stripped = '';
  for (let i = 0; i < title.length; i++) {
    const code = title.charCodeAt(i);
    stripped += code < 32 ? '_' : title[i];
  }
  const cleaned = stripped.replace(/[<>:"/\\|?*]/g, '_').trim();
  return cleaned.length > 0 ? cleaned : DEFAULT_DECK_TITLE;
}

function sanitizeSheetName(title: string): string {
  const cleaned = title.replace(/[[\]*:?/\\]/g, '_').trim().slice(0, 31);
  return cleaned.length > 0 ? cleaned : DEFAULT_DECK_TITLE;
}

function shouldIncludeRomanization(
  entries: readonly VocabEntry[],
  options?: ExportOptions,
): boolean {
  if (options?.includeRomanization === false) {
    return false;
  }
  if (options?.learningLanguage && !isNonRomanLanguage(options.learningLanguage)) {
    return false;
  }
  return entries.some((entry) => entry.romanization.trim().length > 0);
}

function buildTabularRows(
  entries: readonly VocabEntry[],
  includeRomanization: boolean,
): string[][] {
  const header = includeRomanization
    ? ['Word', 'Translation', 'Romanization', 'Tags']
    : ['Word', 'Translation', 'Tags'];
  const rows: string[][] = [header];

  for (const entry of entries) {
    const tagsValue = entry.tags.join(', ');
    if (includeRomanization) {
      rows.push([entry.word, entry.translation, entry.romanization, tagsValue]);
    } else {
      rows.push([entry.word, entry.translation, tagsValue]);
    }
  }
  return rows;
}

function quoteDelimitedValue(value: string, delimiter: ',' | '\t'): string {
  if (
    value.includes('"') ||
    value.includes('\r') ||
    value.includes('\n') ||
    value.includes(delimiter)
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function buildDelimitedExport(
  entries: readonly VocabEntry[],
  delimiter: ',' | '\t',
  options?: ExportOptions,
): ExportResult {
  const deckTitle = resolveDeckTitle(options);
  const baseName = sanitizeFilename(deckTitle);
  const includeRom = shouldIncludeRomanization(entries, options);
  const rows = buildTabularRows(entries, includeRom);

  const lines = rows.map((row) =>
    row.map((cell) => quoteDelimitedValue(cell, delimiter)).join(delimiter),
  );
  const content = `\uFEFF${lines.join('\r\n')}`;
  const data = new TextEncoder().encode(content);

  return delimiter === ','
    ? {
        filename: `${baseName}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        data,
      }
    : {
        filename: `${baseName}.tsv`,
        mimeType: 'text/tab-separated-values;charset=utf-8',
        data,
      };
}

export function buildXlsxExport(
  entries: readonly VocabEntry[],
  options?: ExportOptions,
): ExportResult {
  const deckTitle = resolveDeckTitle(options);
  const baseName = sanitizeFilename(deckTitle);
  const includeRom = shouldIncludeRomanization(entries, options);
  const rows = buildTabularRows(entries, includeRom);

  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  const sheetTitle =
    options?.fromLanguage && options?.learningLanguage
      ? formatCoursePairLabel(options.fromLanguage, options.learningLanguage)
      : deckTitle;
  XLSX.utils.book_append_sheet(workbook, worksheet, sanitizeSheetName(sheetTitle));

  const written = XLSX.write(workbook, {
    type: 'array',
    bookType: 'xlsx',
  }) as ArrayBuffer | Uint8Array;
  const data = written instanceof Uint8Array ? written : new Uint8Array(written);

  return {
    filename: `${baseName}.xlsx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    data,
  };
}

export function resolveWasmUrl(sqlWasmUrl?: string): string | undefined {
  if (sqlWasmUrl && sqlWasmUrl.length > 0) {
    return sqlWasmUrl;
  }
  const g = globalThis as unknown as {
    readonly browser?: { readonly runtime?: { readonly getURL?: (path: string) => string } };
    readonly chrome?: { readonly runtime?: { readonly getURL?: (path: string) => string } };
  };
  if (typeof g.browser?.runtime?.getURL === 'function') {
    return g.browser.runtime.getURL('assets/sql-wasm.wasm');
  }
  if (typeof g.chrome?.runtime?.getURL === 'function') {
    return g.chrome.runtime.getURL('assets/sql-wasm.wasm');
  }
  return undefined;
}

function loadSqlJs(sqlWasmUrl?: string): Promise<SqlJsStatic> {
  const resolved = resolveWasmUrl(sqlWasmUrl);
  const cacheKey = resolved ?? '__default__';
  const cached = sqlJsCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const loader = (resolved
    ? initSqlJs({ locateFile: () => resolved })
    : initSqlJs()
  ).catch((err: unknown) => {
    sqlJsCache.delete(cacheKey);
    throw err;
  });
  sqlJsCache.set(cacheKey, loader);
  return loader;
}

function fallbackChecksum32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

async function computeNoteChecksums(
  sortFields: readonly string[],
): Promise<number[]> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    return sortFields.map(fallbackChecksum32);
  }

  const encoder = new TextEncoder();
  const digests = await Promise.all(
    sortFields.map((sfld) => subtle.digest('SHA-1', encoder.encode(sfld))),
  );
  return digests.map((buf) => new DataView(buf).getUint32(0, false));
}

function createGuid(index: number, seed: number): string {
  let value = BigInt(seed) * 1000003n + BigInt(index) + 1n;
  const base = BigInt(BASE91_ALPHABET.length);
  let out = '';
  for (let i = 0; i < 10; i++) {
    const rem = Number(value % base);
    out = (BASE91_ALPHABET[rem] ?? 'A') + out;
    value /= base;
  }
  return out;
}

function formatAnkiTags(tags: readonly string[]): string {
  const cleaned: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim().replace(/\s+/g, '_');
    if (trimmed.length > 0) {
      cleaned.push(trimmed);
    }
  }
  return cleaned.length > 0 ? ` ${cleaned.join(' ')} ` : '';
}

function buildCollectionColumns(
  deckId: number,
  modelId: number,
  deckTitle: string,
  nowSec: number,
) {
  const conf = {
    activeDecks: [deckId],
    curDeck: deckId,
    newSpread: 0,
    collapseTime: 1200,
    timeLim: 0,
    estTimes: true,
    dueCounts: true,
    curModel: modelId,
    nextPos: 1,
    sortType: 'noteFld',
    sortBackwards: false,
    addToCur: true,
  };

  const models = {
    [String(modelId)]: {
      id: modelId,
      name: ANKI_MODEL_NAME,
      type: 0,
      mod: nowSec,
      usn: -1,
      sortf: 0,
      did: deckId,
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Back}}',
          bqfmt: '',
          bafmt: '',
          did: null,
          bfont: '',
          bsize: 0,
        },
        {
          name: 'Card 2',
          ord: 1,
          qfmt: '{{Back}}',
          afmt: '{{FrontSide}}<hr id=answer>{{Front}}',
          bqfmt: '',
          bafmt: '',
          did: null,
          bfont: '',
          bsize: 0,
        },
      ],
      flds: [
        { name: 'Front', ord: 0, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
        { name: 'Back', ord: 1, sticky: false, rtl: false, font: 'Arial', size: 20, media: [] },
      ],
      css: ANKI_CARD_CSS,
      latexPre: '',
      latexPost: '',
      latexsvg: false,
      req: [
        [0, 'all', [0]],
        [1, 'all', [1]],
      ],
    },
  };

  const createDeckRecord = (id: number, name: string, mod: number, usn: number) => ({
    id,
    mod,
    name,
    usn,
    lrnToday: [0, 0],
    revToday: [0, 0],
    newToday: [0, 0],
    timeToday: [0, 0],
    collapsed: false,
    browserCollapsed: false,
    desc: '',
    dyn: 0,
    conf: 1,
    extendNew: 10,
    extendRev: 50,
  });

  const decks =
    deckTitle === 'Default'
      ? {
          [String(deckId)]: createDeckRecord(deckId, deckTitle, nowSec, -1),
        }
      : {
          '1': createDeckRecord(1, 'Default', 0, 0),
          [String(deckId)]: createDeckRecord(deckId, deckTitle, nowSec, -1),
        };

  const dconf = {
    '1': {
      id: 1,
      mod: 0,
      name: 'Default',
      usn: 0,
      maxTaken: 60,
      autoplay: true,
      timer: 0,
      replayq: true,
      new: {
        bury: false,
        delays: [1, 10],
        initialFactor: 2500,
        ints: [1, 4, 7],
        order: 1,
        perDay: 20,
      },
      rev: {
        bury: false,
        ease4: 1.3,
        ivlFct: 1,
        maxIvl: 36500,
        perDay: 200,
        hardFactor: 1.2,
      },
      lapse: {
        delays: [10],
        leechAction: 0,
        leechFails: 8,
        minInt: 1,
        mult: 0,
      },
    },
  };

  return {
    conf: JSON.stringify(conf),
    models: JSON.stringify(models),
    decks: JSON.stringify(decks),
    dconf: JSON.stringify(dconf),
    tags: '{}',
  };
}

const ANKI_SCHEMA_DDL = [
  'CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);',
  'CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld text not null, csum integer not null, flags integer not null, data text not null);',
  'CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);',
  'CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);',
  'CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);',
  'CREATE INDEX ix_notes_usn on notes (usn);',
  'CREATE INDEX ix_cards_usn on cards (usn);',
  'CREATE INDEX ix_cards_nid on cards (nid);',
  'CREATE INDEX ix_notes_csum on notes (csum);',
].join('\n');

export async function buildApkgExport(
  entries: readonly VocabEntry[],
  options?: ExportOptions,
): Promise<ExportResult> {
  const deckTitle = resolveDeckTitle(options);
  const baseName = sanitizeFilename(deckTitle);
  const includeRom = shouldIncludeRomanization(entries, options);

  const cardsContent = entries.map((entry) =>
    buildAnkiCardContent(
      includeRom ? entry : { ...entry, romanization: '' },
    ),
  );
  const checksums = await computeNoteChecksums(cardsContent.map((c) => c.front));

  const SQL = await loadSqlJs(options?.sqlWasmUrl);
  const db = new SQL.Database();

  let sqliteBytes: Uint8Array;
  try {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const deckId = deckTitle === 'Default' ? 1 : nowMs;
    const modelId = nowMs + 1;
    const baseNoteId = nowMs + 100;
    const baseCardId = nowMs + 100_000;

    db.run(ANKI_SCHEMA_DDL);
    db.run('BEGIN TRANSACTION;');

    const col = buildCollectionColumns(deckId, modelId, deckTitle, nowSec);
    const colStmt = db.prepare(
      'INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    try {
      colStmt.run([
        1,
        nowSec,
        nowMs,
        nowMs,
        11,
        0,
        0,
        0,
        col.conf,
        col.models,
        col.decks,
        col.dconf,
        col.tags,
      ]);
    } finally {
      colStmt.free();
    }

    const noteStmt = db.prepare(
      'INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const cardStmt = db.prepare(
      'INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );

    try {
      for (let i = 0; i < cardsContent.length; i++) {
        const card = cardsContent[i]!;
        const noteId = baseNoteId + i;
        const flds = `${card.front}\x1f${card.back}`;
        const sfld = card.front;
        const csum = checksums[i] ?? 0;
        const guid = createGuid(i, nowMs);
        const tagText = formatAnkiTags(card.tags);

        noteStmt.run([
          noteId,
          guid,
          modelId,
          nowSec,
          -1,
          tagText,
          flds,
          sfld,
          csum,
          0,
          '',
        ]);

        const card0Id = baseCardId + i * 2;
        const card1Id = card0Id + 1;
        cardStmt.run([card0Id, noteId, deckId, 0, nowSec, -1, 0, 0, i, 0, 0, 0, 0, 0, 0, 0, 0, '']);
        cardStmt.run([card1Id, noteId, deckId, 1, nowSec, -1, 0, 0, i, 0, 0, 0, 0, 0, 0, 0, 0, '']);
      }
    } finally {
      noteStmt.free();
      cardStmt.free();
    }

    db.run('COMMIT;');
    sqliteBytes = db.export();
  } finally {
    db.close();
  }

  const zip = new JSZip();
  zip.file('collection.anki2', sqliteBytes);
  zip.file('media', '{}');
  const data = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 1 },
  });

  return {
    filename: `${baseName}.apkg`,
    mimeType: 'application/apkg',
    data,
  };
}
