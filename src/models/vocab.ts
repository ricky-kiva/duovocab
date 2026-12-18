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
