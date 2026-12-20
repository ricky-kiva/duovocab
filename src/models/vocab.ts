export type VocabSource = 'duolingo' | 'manual';

export type ExportFormat = 'apkg' | 'csv' | 'xlsx' | 'tsv';

export interface DuolingoCourse {
  readonly id: string;               // e.g. "DUOLINGO_KO_EN"
  readonly title: string;            // e.g. "Korean"
  readonly fromLanguage: string;     // e.g. "en"
  readonly learningLanguage: string; // e.g. "ko"
  readonly xp?: number;
}

export interface DuolingoLexeme {
  readonly lexemeId?: string;
  readonly word: string;
  readonly translation: string;
  readonly learningLanguage: string;
  readonly fromLanguage: string;
}

export interface VocabEntry {
  readonly id: string;                   // normalizeWordKey(word)
  readonly word: string;
  readonly translation: string;
  readonly romanization: string;
  readonly romanizationCustomized: boolean;
  readonly tags: readonly string[];      // Duolingo entries always place 'duo' at index 0
  readonly source: VocabSource;
  readonly contentHash: string;          // Fast deterministic hash of word|translation|romanization|tags
}

export interface LanguageOption {
  readonly code: string;
  readonly name: string;
}

export interface ParsedCourseSheetName {
  readonly fromLanguage: string;
  readonly learningLanguage: string;
  readonly label: string;
}

const STRICT_COURSE_SHEET_RE = /^([A-Z]{2,3}) -> ([A-Z]{2,3})$/;
const MANAGED_COURSE_SHEET_RE = /^([a-z]{2,3})\s*(?:->|→)\s*([a-z]{2,3})$/i;

function extractLanguageBaseCode(code: string): string {
  return (code.trim().split(/[-_]/)[0] ?? '').trim();
}

export const LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { code: 'am', name: 'Amharic' },
  { code: 'ar', name: 'Arabic' },
  { code: 'hy', name: 'Armenian' },
  { code: 'as', name: 'Assamese' },
  { code: 'be', name: 'Belarusian' },
  { code: 'bn', name: 'Bengali' },
  { code: 'bg', name: 'Bulgarian' },
  { code: 'ca', name: 'Catalan' },
  { code: 'zh', name: 'Chinese' },
  { code: 'cs', name: 'Czech' },
  { code: 'da', name: 'Danish' },
  { code: 'dv', name: 'Dhivehi' },
  { code: 'nl', name: 'Dutch' },
  { code: 'dz', name: 'Dzongkha' },
  { code: 'en', name: 'English' },
  { code: 'eo', name: 'Esperanto' },
  { code: 'fi', name: 'Finnish' },
  { code: 'fr', name: 'French' },
  { code: 'ka', name: 'Georgian' },
  { code: 'de', name: 'German' },
  { code: 'el', name: 'Greek' },
  { code: 'gu', name: 'Gujarati' },
  { code: 'ht', name: 'Haitian Creole' },
  { code: 'hw', name: 'Hawaiian' },
  { code: 'he', name: 'Hebrew' },
  { code: 'hi', name: 'Hindi' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'id', name: 'Indonesian' },
  { code: 'ga', name: 'Irish' },
  { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'kl', name: 'Kalaallisut' },
  { code: 'kn', name: 'Kannada' },
  { code: 'kk', name: 'Kazakh' },
  { code: 'km', name: 'Khmer' },
  { code: 'ko', name: 'Korean' },
  { code: 'ky', name: 'Kyrgyz' },
  { code: 'lo', name: 'Lao' },
  { code: 'la', name: 'Latin' },
  { code: 'mk', name: 'Macedonian' },
  { code: 'ml', name: 'Malayalam' },
  { code: 'mr', name: 'Marathi' },
  { code: 'mn', name: 'Mongolian' },
  { code: 'my', name: 'Myanmar (Burmese)' },
  { code: 'nv', name: 'Navajo' },
  { code: 'ne', name: 'Nepali' },
  { code: 'no', name: 'Norwegian' },
  { code: 'or', name: 'Odia' },
  { code: 'ps', name: 'Pashto' },
  { code: 'fa', name: 'Persian' },
  { code: 'pl', name: 'Polish' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'pa', name: 'Punjabi' },
  { code: 'ro', name: 'Romanian' },
  { code: 'ru', name: 'Russian' },
  { code: 'gd', name: 'Scottish Gaelic' },
  { code: 'sr', name: 'Serbian' },
  { code: 'si', name: 'Sinhala' },
  { code: 'es', name: 'Spanish' },
  { code: 'sw', name: 'Swahili' },
  { code: 'sv', name: 'Swedish' },
  { code: 'tg', name: 'Tajik' },
  { code: 'ta', name: 'Tamil' },
  { code: 'te', name: 'Telugu' },
  { code: 'th', name: 'Thai' },
  { code: 'bo', name: 'Tibetan' },
  { code: 'ti', name: 'Tigrinya' },
  { code: 'tr', name: 'Turkish' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'ur', name: 'Urdu' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'cy', name: 'Welsh' },
  { code: 'yi', name: 'Yiddish' },
  { code: 'zu', name: 'Zulu' },
];

const LANGUAGE_NAME_MAP = new Map<string, string>(
  LANGUAGE_OPTIONS.map((opt) => [opt.code, opt.name]),
);

const LANGUAGE_CODE_ALIASES: Readonly<Record<string, string>> = {
  zs: 'zh',
  dn: 'nl',
  nb: 'no',
  nn: 'no',
  iw: 'he',
};

export function getLanguageName(code: string): string {
  const base = extractLanguageBaseCode(code).toLowerCase();
  if (!base) {
    return '';
  }
  const canonical = LANGUAGE_CODE_ALIASES[base] ?? base;
  return LANGUAGE_NAME_MAP.get(canonical) ?? base.toUpperCase();
}

export function formatCoursePairLabel(fromLanguage: string, learningLanguage: string): string {
  const from = extractLanguageBaseCode(fromLanguage).toUpperCase();
  const learning = extractLanguageBaseCode(learningLanguage).toUpperCase();
  return `${from} -> ${learning}`;
}

export function parseStrictCourseSheetName(sheetName: string): ParsedCourseSheetName | null {
  const trimmed = sheetName.trim();
  const match = STRICT_COURSE_SHEET_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const fromUpper = match[1]!;
  const learningUpper = match[2]!;
  return {
    fromLanguage: fromUpper.toLowerCase(),
    learningLanguage: learningUpper.toLowerCase(),
    label: `${fromUpper} -> ${learningUpper}`,
  };
}

export function isLegacyDuovocabSheetTitle(sheetName: string): boolean {
  const trimmed = sheetName.trim();
  if (STRICT_COURSE_SHEET_RE.test(trimmed)) {
    return false;
  }
  return MANAGED_COURSE_SHEET_RE.test(trimmed);
}

export function isDuovocabManagedSheetTitle(sheetName: string): boolean {
  return MANAGED_COURSE_SHEET_RE.test(sheetName.trim());
}

export function isDefaultBlankSheetTitle(sheetName: string): boolean {
  return sheetName.trim().toLowerCase() === 'sheet1';
}

export function buildLanguageDeckTitle(
  baseTitle: string | undefined,
  learningLanguage?: string,
): string {
  const cleanedBase = baseTitle?.trim() || 'Duovocab';
  if (!learningLanguage || learningLanguage.trim().length === 0) {
    return cleanedBase;
  }
  const languageName = getLanguageName(learningLanguage);
  if (!languageName) {
    return cleanedBase;
  }
  const prefix = `${languageName} [`;
  if (cleanedBase.toLowerCase().startsWith(prefix.toLowerCase()) && cleanedBase.endsWith(']')) {
    return cleanedBase;
  }
  return `${languageName} [${cleanedBase}]`;
}

/**
 * Normalizes a word key for O(1) Map lookup: word.trim().normalize('NFC').toLowerCase().
 */
export function normalizeWordKey(word: string): string {
  return word.trim().normalize('NFC').toLowerCase();
}

/**
 * Normalizes a single tag token, canonicalizing case-insensitive "duo" to "duo".
 */
export function normalizeTagToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.toLowerCase() === 'duo' ? 'duo' : trimmed;
}

/**
 * Deduplicates tags in first-seen order after normalizing tokens,
 * optionally placing 'duo' at index 0 when present.
 */
export function deduplicateOrderedTags(
  tags: readonly string[],
  placeDuoFirst: boolean,
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const raw of tags) {
    const token = normalizeTagToken(raw);
    if (!token || seen.has(token)) {
      continue;
    }
    seen.add(token);
    ordered.push(token);
  }

  if (placeDuoFirst && seen.has('duo')) {
    return ['duo', ...ordered.filter((t) => t !== 'duo')];
  }

  return ordered;
}

interface LexemeAccumulator {
  readonly base: DuolingoLexeme;
  readonly translations: string[];
  readonly seenTranslations: Set<string>;
}

/**
 * Deterministically deduplicates Duolingo lexemes by normalizeWordKey(word),
 * merging distinct non-empty translations with ', ' in first-seen order.
 */
export function deduplicateLexemes(lexemes: readonly DuolingoLexeme[]): readonly DuolingoLexeme[] {
  const byKey = new Map<string, LexemeAccumulator>();

  for (const lexeme of lexemes) {
    const key = normalizeWordKey(lexeme.word);
    if (key.length === 0) {
      continue;
    }

    const trimmedTranslation = lexeme.translation.trim();
    const existing = byKey.get(key);

    if (!existing) {
      const translations: string[] = [];
      const seenTranslations = new Set<string>();
      if (trimmedTranslation.length > 0) {
        translations.push(trimmedTranslation);
        seenTranslations.add(trimmedTranslation);
      }
      byKey.set(key, {
        base: {
          ...lexeme,
          word: lexeme.word.trim(),
        },
        translations,
        seenTranslations,
      });
      continue;
    }

    if (trimmedTranslation.length > 0 && !existing.seenTranslations.has(trimmedTranslation)) {
      existing.seenTranslations.add(trimmedTranslation);
      existing.translations.push(trimmedTranslation);
    }
  }

  const result: DuolingoLexeme[] = [];
  for (const item of byKey.values()) {
    result.push({
      ...item.base,
      translation: item.translations.join(', '),
    });
  }
  return result;
}

const FNV_PRIME_32 = 0x01000193;
const FNV_OFFSET_1 = 0x811c9dc5;
const FNV_OFFSET_2 = 0x050c5d1f;

/**
 * Computes a fast deterministic hash (dual 32-bit FNV-1a hex) of
 * word|translation|romanization|tags.join(',').
 */
export function computeEntryContentHash(
  entry: Pick<VocabEntry, 'word' | 'translation' | 'romanization' | 'tags'>,
): string {
  const payload = `${entry.word}|${entry.translation}|${entry.romanization}|${entry.tags.join(',')}`;
  let h1 = FNV_OFFSET_1;
  let h2 = FNV_OFFSET_2;

  for (let i = 0; i < payload.length; i++) {
    const code = payload.charCodeAt(i);
    const low = code & 0xff;
    const high = (code >>> 8) & 0xff;

    h1 ^= low;
    h1 = Math.imul(h1, FNV_PRIME_32);
    h1 ^= high;
    h1 = Math.imul(h1, FNV_PRIME_32);

    h2 ^= high ^ (i & 0xff);
    h2 = Math.imul(h2, FNV_PRIME_32);
    h2 ^= low;
    h2 = Math.imul(h2, FNV_PRIME_32);
  }

  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
