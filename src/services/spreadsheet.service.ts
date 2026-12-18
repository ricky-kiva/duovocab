import * as XLSX from 'xlsx';
import type { AppSettings } from '../models/settings';
import {
  computeEntryContentHash,
  deduplicateLexemes,
  deduplicateOrderedTags,
  normalizeTagToken,
  normalizeWordKey,
  type DuolingoLexeme,
  type VocabEntry,
  type VocabSource,
} from '../models/vocab';
import type { SheetRowData } from '../repositories/sheets.repo';
import {
  applyKoreanSimplification,
  formatVocabRomanization,
  isKorean,
  isNonRomanScript,
  transliterateWord,
} from './romanize.service';

export type RangeKind = 'index' | 'word' | 'translation';

export interface BulkTagRange {
  readonly kind: RangeKind;
  readonly start: string;
  readonly end: string;
}

export interface SanitizeResult {
  readonly entries: readonly VocabEntry[];
  readonly removedIncompleteCount: number;
  readonly removedStaleDuoCount: number;
  readonly reinsertedDuoCount: number;
  readonly duolingoCheckSkipped: boolean;
  readonly warning?: string;
}

const LOGGED_OUT_SANITIZE_WARNING =
  'Duolingo session is logged out or unavailable; skipped pruning Duolingo-tagged rows.';

export function parseTagList(input: string): string[] {
  if (!input || input.trim().length === 0) {
    return [];
  }
  return deduplicateOrderedTags(input.split(','), false);
}

function inferRomanizationCustomized(
  word: string,
  romanization: string,
  learningLanguage?: string,
  customRomanizedKeys?: ReadonlySet<string>,
): boolean {
  const trimmedRom = romanization.trim();
  if (trimmedRom.length === 0) {
    return false;
  }

  const key = normalizeWordKey(word);
  if (customRomanizedKeys?.has(key)) {
    return true;
  }

  if (!isNonRomanScript(word)) {
    return true;
  }

  const standard = transliterateWord(word, learningLanguage);
  if (standard.length === 0) {
    return true;
  }
  if (trimmedRom === standard) {
    return false;
  }

  const lang = learningLanguage?.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  if (lang === 'ko' || isKorean(word.normalize('NFC'))) {
    const simplified = applyKoreanSimplification(standard, word);
    return trimmedRom !== simplified;
  }

  return true;
}

function buildVocabEntry(params: {
  readonly word: string;
  readonly translation: string;
  readonly romanization: string;
  readonly romanizationCustomized: boolean;
  readonly tags: readonly string[];
  readonly source: VocabSource;
}): VocabEntry {
  const word = params.word.trim();
  const translation = params.translation.trim();
  const romanization = params.romanization.trim();
  const tags = deduplicateOrderedTags(
    params.tags,
    params.source === 'duolingo' || params.tags.some((t) => normalizeTagToken(t) === 'duo'),
  );

  return {
    id: normalizeWordKey(word),
    word,
    translation,
    romanization,
    romanizationCustomized: params.romanizationCustomized,
    tags,
    source: params.source,
    contentHash: computeEntryContentHash({
      word,
      translation,
      romanization,
      tags,
    }),
  };
}

export function parseSpreadsheetRows(
  rows: readonly SheetRowData[],
  options?: {
    readonly learningLanguage?: string;
    readonly customRomanizedKeys?: ReadonlySet<string>;
  },
): VocabEntry[] {
  const result: VocabEntry[] = [];

  for (const row of rows) {
    const word = row.word.trim();
    const translation = row.translation.trim();
    const romanization = row.romanization.trim();
    const parsedTags = parseTagList(row.tags);
    const hasDuo = parsedTags.includes('duo');
    const source: VocabSource = hasDuo ? 'duolingo' : 'manual';
    const tags = hasDuo ? ['duo', ...parsedTags.filter((t) => t !== 'duo')] : parsedTags;
    const romanizationCustomized =
      word.length > 0
        ? inferRomanizationCustomized(
            word,
            romanization,
            options?.learningLanguage,
            options?.customRomanizedKeys,
          )
        : false;

    result.push(
      buildVocabEntry({
        word,
        translation,
        romanization,
        romanizationCustomized,
        tags,
        source,
      }),
    );
  }

  return result;
}

export function toSheetRows(entries: readonly VocabEntry[]): SheetRowData[] {
  return entries.map((entry) => ({
    word: entry.word,
    translation: entry.translation,
    romanization: entry.romanization,
    tags: entry.tags.join(', '),
  }));
}

function normalizeComparisonText(value: string): string {
  return value.trim().normalize('NFC').toLowerCase();
}

function resolveRangeBounds(
  entries: readonly VocabEntry[],
  range: BulkTagRange,
): { readonly startIdx: number; readonly endIdx: number } | { readonly error: string } {
  if (entries.length === 0) {
    return { error: 'No entries available to tag.' };
  }

  const rawStart = range.start.trim();
  const rawEnd = range.end.trim();

  if (range.kind === 'index') {
    if (!/^\d+$/.test(rawStart) || !/^\d+$/.test(rawEnd)) {
      return { error: 'Index range bounds must be positive integers.' };
    }
    const startNum = Number(rawStart);
    const endNum = Number(rawEnd);
    if (
      !Number.isInteger(startNum) ||
      !Number.isInteger(endNum) ||
      startNum < 1 ||
      endNum > entries.length ||
      startNum > endNum
    ) {
      return {
        error: `Index range must satisfy 1 <= start <= end <= ${entries.length}.`,
      };
    }
    return { startIdx: startNum - 1, endIdx: endNum - 1 };
  }

  if (!rawStart || !rawEnd) {
    return { error: `Both start and end ${range.kind} values are required.` };
  }

  const startKey = normalizeComparisonText(rawStart);
  const endKey = normalizeComparisonText(rawEnd);
  const readField =
    range.kind === 'word'
      ? (entry: VocabEntry) => normalizeComparisonText(entry.word)
      : (entry: VocabEntry) => normalizeComparisonText(entry.translation);

  const startIdx = entries.findIndex((entry) => readField(entry) === startKey);
  if (startIdx === -1) {
    return { error: `Start ${range.kind} "${rawStart}" was not found.` };
  }

  let endIdx = -1;
  for (let i = startIdx; i < entries.length; i++) {
    if (readField(entries[i]!) === endKey) {
      endIdx = i;
      break;
    }
  }

  if (endIdx === -1) {
    return {
      error: `End ${range.kind} "${rawEnd}" was not found at or after "${rawStart}".`,
    };
  }

  return { startIdx, endIdx };
}

export function bulkAssignTags(
  entries: readonly VocabEntry[],
  range: BulkTagRange,
  tagsInput: string,
): { readonly entries: readonly VocabEntry[]; readonly matchedCount: number; readonly error?: string } {
  const tagsToAdd = parseTagList(tagsInput);
  if (tagsToAdd.length === 0) {
    return {
      entries,
      matchedCount: 0,
      error: 'Please enter at least one valid tag.',
    };
  }

  const bounds = resolveRangeBounds(entries, range);
  if ('error' in bounds) {
    return {
      entries,
      matchedCount: 0,
      error: bounds.error,
    };
  }

  const { startIdx, endIdx } = bounds;
  const updated = entries.map((entry, idx) => {
    if (idx < startIdx || idx > endIdx) {
      return entry;
    }

    const combined = [...entry.tags, ...tagsToAdd];
    const hasDuo =
      entry.source === 'duolingo' ||
      combined.some((tag) => normalizeTagToken(tag) === 'duo');
    const tags = deduplicateOrderedTags(combined, hasDuo);

    return {
      ...entry,
      tags,
      contentHash: computeEntryContentHash({
        word: entry.word,
        translation: entry.translation,
        romanization: entry.romanization,
        tags,
      }),
    };
  });

  return {
    entries: updated,
    matchedCount: endIdx - startIdx + 1,
  };
}

function resolveSanitizedRomanization(
  word: string,
  currentRomanization: string,
  romanizationCustomized: boolean,
  settings: Pick<AppSettings, 'disableRomanization' | 'simplifyRomanization'>,
  learningLanguage?: string,
): { readonly romanization: string; readonly romanizationCustomized: boolean } {
  if (settings.disableRomanization) {
    return { romanization: '', romanizationCustomized: false };
  }

  if (romanizationCustomized) {
    return { romanization: currentRomanization, romanizationCustomized: true };
  }

  return {
    romanization: formatVocabRomanization(word, settings, learningLanguage),
    romanizationCustomized: false,
  };
}

export function sanitizeEntries(
  existingEntries: readonly VocabEntry[],
  duolingoLexemes: readonly DuolingoLexeme[] | null,
  settings: Pick<AppSettings, 'disableRomanization' | 'simplifyRomanization'>,
  learningLanguage?: string,
): SanitizeResult {
  let removedIncompleteCount = 0;
  let removedStaleDuoCount = 0;
  let reinsertedDuoCount = 0;

  const duoBucket: VocabEntry[] = [];
  const manualBucket: VocabEntry[] = [];

  if (duolingoLexemes === null) {
    for (const entry of existingEntries) {
      const word = entry.word.trim();
      const translation = entry.translation.trim();
      if (word.length === 0 || translation.length === 0) {
        removedIncompleteCount += 1;
        continue;
      }

      const normalizedTags = deduplicateOrderedTags(entry.tags, false);
      const isDuo = entry.source === 'duolingo' || normalizedTags.includes('duo');
      const source: VocabSource = isDuo ? 'duolingo' : 'manual';
      const tags = isDuo
        ? deduplicateOrderedTags(['duo', ...normalizedTags], true)
        : normalizedTags;
      const rom = resolveSanitizedRomanization(
        word,
        entry.romanization.trim(),
        entry.romanizationCustomized,
        settings,
        learningLanguage,
      );

      const cleanEntry = buildVocabEntry({
        word,
        translation,
        romanization: rom.romanization,
        romanizationCustomized: rom.romanizationCustomized,
        tags,
        source,
      });

      if (isDuo) {
        duoBucket.push(cleanEntry);
      } else {
        manualBucket.push(cleanEntry);
      }
    }

    return {
      entries: [...duoBucket, ...manualBucket],
      removedIncompleteCount,
      removedStaleDuoCount: 0,
      reinsertedDuoCount: 0,
      duolingoCheckSkipped: true,
      warning: LOGGED_OUT_SANITIZE_WARNING,
    };
  }

  const dedupedLexemes = deduplicateLexemes(duolingoLexemes);
  const duoMap = new Map<string, DuolingoLexeme>();
  for (const lexeme of dedupedLexemes) {
    const key = normalizeWordKey(lexeme.word);
    if (key.length > 0) {
      duoMap.set(key, lexeme);
    }
  }

  const seenValidDuoKeys = new Set<string>();
  const seenManualKeys = new Set<string>();

  for (const entry of existingEntries) {
    const word = entry.word.trim();
    const translation = entry.translation.trim();
    if (word.length === 0 || translation.length === 0) {
      removedIncompleteCount += 1;
      continue;
    }

    const key = normalizeWordKey(word);
    const normalizedTags = deduplicateOrderedTags(entry.tags, false);
    const isDuo = entry.source === 'duolingo' || normalizedTags.includes('duo');
    const lexeme = duoMap.get(key);

    if (lexeme && lexeme.translation.trim().length > 0) {
      if (seenValidDuoKeys.has(key)) {
        if (isDuo) {
          removedStaleDuoCount += 1;
        }
        continue;
      }
      if (isDuo && lexeme.translation.trim() !== translation) {
        removedStaleDuoCount += 1;
        continue;
      }

      seenValidDuoKeys.add(key);
      const finalWord = lexeme.word.trim();
      const finalTranslation = lexeme.translation.trim();
      const rom = resolveSanitizedRomanization(
        finalWord,
        entry.romanization.trim(),
        entry.romanizationCustomized,
        settings,
        learningLanguage,
      );
      duoBucket.push(
        buildVocabEntry({
          word: finalWord,
          translation: finalTranslation,
          romanization: rom.romanization,
          romanizationCustomized: rom.romanizationCustomized,
          tags: ['duo', ...normalizedTags.filter((t) => t !== 'duo')],
          source: 'duolingo',
        }),
      );
      continue;
    }

    if (isDuo) {
      removedStaleDuoCount += 1;
      continue;
    }

    if (seenManualKeys.has(key)) {
      continue;
    }
    seenManualKeys.add(key);

    const rom = resolveSanitizedRomanization(
      word,
      entry.romanization.trim(),
      entry.romanizationCustomized,
      settings,
      learningLanguage,
    );
    manualBucket.push(
      buildVocabEntry({
        word,
        translation,
        romanization: rom.romanization,
        romanizationCustomized: rom.romanizationCustomized,
        tags: normalizedTags,
        source: 'manual',
      }),
    );
  }

  for (const [key, lexeme] of duoMap.entries()) {
    if (seenValidDuoKeys.has(key)) {
      continue;
    }
    const word = lexeme.word.trim();
    const translation = lexeme.translation.trim();
    if (word.length === 0 || translation.length === 0) {
      continue;
    }
    reinsertedDuoCount += 1;
    const romanization = settings.disableRomanization
      ? ''
      : formatVocabRomanization(word, settings, learningLanguage);
    duoBucket.push(
      buildVocabEntry({
        word,
        translation,
        romanization,
        romanizationCustomized: false,
        tags: ['duo'],
        source: 'duolingo',
      }),
    );
  }

  return {
    entries: [...duoBucket, ...manualBucket],
    removedIncompleteCount,
    removedStaleDuoCount,
    reinsertedDuoCount,
    duolingoCheckSkipped: false,
  };
}

export function fillMissingRomanization(
  entries: readonly VocabEntry[],
  settings: Pick<AppSettings, 'disableRomanization' | 'simplifyRomanization'>,
  learningLanguage?: string,
): { readonly entries: readonly VocabEntry[]; readonly updatedCount: number } {
  if (settings.disableRomanization) {
    return { entries, updatedCount: 0 };
  }

  let updatedCount = 0;
  const updated = entries.map((entry) => {
    if (
      entry.source !== 'manual' ||
      entry.romanization.trim().length > 0 ||
      !isNonRomanScript(entry.word)
    ) {
      return entry;
    }

    const generated = formatVocabRomanization(entry.word, settings, learningLanguage);
    if (generated.length === 0) {
      return entry;
    }

    updatedCount += 1;
    return {
      ...entry,
      romanization: generated,
      romanizationCustomized: false,
      contentHash: computeEntryContentHash({
        word: entry.word,
        translation: entry.translation,
        romanization: generated,
        tags: entry.tags,
      }),
    };
  });

  return { entries: updated, updatedCount };
}

function parseDelimitedText(text: string, delimiter: ',' | '\t'): string[][] {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.trim().length === 0) {
      currentField = '';
      inQuotes = true;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
      continue;
    }

    if (ch === '\r') {
      if (clean[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      continue;
    }

    if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      continue;
    }

    currentField += ch;
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

function extractRawTableFromFile(filename: string, buffer: ArrayBuffer): string[][] {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    return parseDelimitedText(text, ',');
  }
  if (lower.endsWith('.tsv')) {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    return parseDelimitedText(text, '\t');
  }
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const wb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
    const firstSheetName = wb.SheetNames[0];
    if (!firstSheetName) {
      return [];
    }
    const sheet = wb.Sheets[firstSheetName];
    if (!sheet) {
      return [];
    }
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
    return rawRows.map((row) =>
      row.map((cell) => (cell === undefined || cell === null ? '' : String(cell))),
    );
  }

  throw new Error(
    `Unsupported spreadsheet file "${filename}". Expected .csv, .tsv, .xlsx, or .xls.`,
  );
}

interface ImportColumnMap {
  readonly hasHeader: boolean;
  readonly wordIdx: number;
  readonly translationIdx: number;
  readonly romanizationIdx: number;
  readonly tagsIdx: number;
}

function resolveImportColumnMap(rawRows: readonly (readonly string[])[]): ImportColumnMap {
  const firstRow = rawRows[0] ?? [];
  const normalized = firstRow.map((cell, idx) => {
    const cleaned = idx === 0 && cell.startsWith('\uFEFF') ? cell.slice(1) : cell;
    return cleaned.trim().toLowerCase();
  });

  const wordIdx = normalized.indexOf('word');
  const translationIdx = normalized.indexOf('translation');
  const romanizationIdx = normalized.indexOf('romanization');
  const tagsIdx = normalized.indexOf('tags');

  if (wordIdx !== -1 || translationIdx !== -1 || romanizationIdx !== -1 || tagsIdx !== -1) {
    const hasRomanization = romanizationIdx !== -1;
    return {
      hasHeader: true,
      wordIdx: wordIdx !== -1 ? wordIdx : 0,
      translationIdx: translationIdx !== -1 ? translationIdx : 1,
      romanizationIdx,
      tagsIdx: tagsIdx !== -1 ? tagsIdx : hasRomanization ? 3 : 2,
    };
  }

  const maxCols = rawRows.reduce((max, row) => Math.max(max, row.length), 0);
  const assumeFourCols = maxCols >= 4;
  return {
    hasHeader: false,
    wordIdx: 0,
    translationIdx: 1,
    romanizationIdx: assumeFourCols ? 2 : -1,
    tagsIdx: assumeFourCols ? 3 : 2,
  };
}

export function parseImportedSpreadsheetFile(
  filename: string,
  buffer: ArrayBuffer,
  existingEntries: readonly VocabEntry[],
  settings: Pick<AppSettings, 'disableRomanization' | 'simplifyRomanization'>,
  learningLanguage?: string,
): { readonly entries: readonly VocabEntry[]; readonly importedCount: number; readonly skippedCount: number } {
  const rawRows = extractRawTableFromFile(filename, buffer);
  if (rawRows.length === 0) {
    return {
      entries: [...existingEntries],
      importedCount: 0,
      skippedCount: 0,
    };
  }

  const colMap = resolveImportColumnMap(rawRows);
  const startRow = colMap.hasHeader ? 1 : 0;

  const existingByKey = new Map<string, VocabEntry>();
  for (const entry of existingEntries) {
    const key = normalizeWordKey(entry.word);
    if (key.length > 0 && !existingByKey.has(key)) {
      existingByKey.set(key, entry);
    }
  }

  const importedEntries: VocabEntry[] = [];
  let importedCount = 0;
  let skippedCount = 0;

  for (let i = startRow; i < rawRows.length; i++) {
    const row = rawRows[i]!;
    if (row.every((cell) => cell.trim().length === 0)) {
      continue;
    }

    const word = (row[colMap.wordIdx] ?? '').trim();
    const translation = (row[colMap.translationIdx] ?? '').trim();
    const rawRomanization =
      colMap.romanizationIdx >= 0 ? (row[colMap.romanizationIdx] ?? '').trim() : '';
    const rawTags = (row[colMap.tagsIdx] ?? '').trim();

    if (word.length === 0 || translation.length === 0) {
      skippedCount += 1;
      continue;
    }

    const key = normalizeWordKey(word);
    if (existingByKey.has(key)) {
      skippedCount += 1;
      continue;
    }

    const manualTags = parseTagList(rawTags).filter((tag) => tag !== 'duo');
    let romanization = '';
    let romanizationCustomized = false;

    if (!settings.disableRomanization) {
      if (rawRomanization.length > 0) {
        romanization = rawRomanization;
        romanizationCustomized = inferRomanizationCustomized(
          word,
          rawRomanization,
          learningLanguage,
        );
      } else {
        romanization = formatVocabRomanization(word, settings, learningLanguage);
        romanizationCustomized = false;
      }
    }

    const entry = buildVocabEntry({
      word,
      translation,
      romanization,
      romanizationCustomized,
      tags: manualTags,
      source: 'manual',
    });

    existingByKey.set(key, entry);
    importedEntries.push(entry);
    importedCount += 1;
  }

  return {
    entries: [...existingEntries, ...importedEntries],
    importedCount,
    skippedCount,
  };
}

export function generateBaseCsvTemplate(
  settings: Pick<AppSettings, 'disableRomanization'>,
): Uint8Array {
  const lines = settings.disableRomanization
    ? ['Word,Translation,Tags', 'bonjour,hello,greetings']
    : ['Word,Translation,Romanization,Tags', '안녕하세요,hello,annyeonghaseyo,greetings'];

  const content = `\uFEFF${lines.join('\r\n')}`;
  return new TextEncoder().encode(content);
}
