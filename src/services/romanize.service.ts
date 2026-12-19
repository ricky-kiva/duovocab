import { convert as convertHangul } from 'hangul-romanization';
import { pinyin } from 'pinyin-pro';
import { transliterate } from 'transliteration';
import { toRomaji } from 'wanakana';

export interface RomanizeOptions {
  readonly disableRomanization: boolean;
  readonly simplifyRomanization: boolean;
}

const NON_LATIN_LETTER_RE = /(?=\p{L})(?!\p{Script=Latin})/u;
const HANGUL_ANY_RE = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7AF\uD7B0-\uD7FF]/;
const HANGUL_SYLLABLE_START = 0xac00;
const HANGUL_SYLLABLE_END = 0xd7a3;
const KANA_RE = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F]/;
const KANJI_RE = /[\u3005\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

const INITIAL_CANDIDATES: readonly (readonly string[])[] = [
  ['g', 'k', 'kk'],
  ['kk', 'k'],
  ['n', 'l'],
  ['d', 't', 'tt', 'j'],
  ['tt', 't'],
  ['r', 'l', 'n', ''],
  ['m'],
  ['b', 'p', 'pp', 'm'],
  ['pp', 'p'],
  ['s', 'sh', 'ss'],
  ['ss', 's'],
  [''],
  ['j', 'jj', 'ch'],
  ['jj', 'j'],
  ['ch'],
  ['k'],
  ['t', 'ch'],
  ['p'],
  ['h', ''],
];

const VOWEL_CANDIDATES: readonly (readonly string[])[] = [
  ['a'],
  ['ae'],
  ['ya'],
  ['yee', 'yae'],
  ['eo'],
  ['e'],
  ['yeo'],
  ['ye'],
  ['o'],
  ['wa'],
  ['wae'],
  ['oe'],
  ['yo'],
  ['u'],
  ['wo'],
  ['we'],
  ['wi'],
  ['yu'],
  ['eu'],
  ['ui'],
  ['i'],
];

const FINAL_CANDIDATES: readonly (readonly string[])[] = [
  [''],
  ['k', 'g', 'ng', ''],
  ['k', 'kk', 'ng', ''],
  ['kt', 'k', ''],
  ['n', 'l', ''],
  ['nt', 'n', ''],
  ['nh', 'n', ''],
  ['t', 'd', 'n', ''],
  ['l', 'r', 'n', ''],
  ['lk', 'k', 'l', ''],
  ['lm', 'm', 'l', ''],
  ['lp', 'l', 'p', ''],
  ['lt', 'l', ''],
  ['lt', 'l', ''],
  ['lp', 'p', 'l', ''],
  ['lh', 'l', ''],
  ['m', ''],
  ['p', 'b', 'm', ''],
  ['pt', 'p', 'm', ''],
  ['t', 's', 'ss', 'n', ''],
  ['tt', 't', 'ss', 's', 'n', ''],
  ['ng'],
  ['t', 'j', 'n', ''],
  ['t', 'ch', 'n', ''],
  ['k', 'ng', ''],
  ['t', 'ch', 'n', ''],
  ['p', 'm', ''],
  ['h', 't', ''],
];

function isHangulSyllableCode(code: number): boolean {
  return code >= HANGUL_SYLLABLE_START && code <= HANGUL_SYLLABLE_END;
}

const NON_ROMAN_LANGUAGE_CODES: ReadonlySet<string> = new Set([
  'ko', 'ja', 'zh', 'zs',
  'ru', 'uk', 'bg', 'be', 'mk', 'mn', 'ky', 'kk', 'tg', 'sr',
  'el',
  'ar', 'fa', 'ur', 'ps', 'dv',
  'he', 'yi',
  'hi', 'bn', 'ta', 'te', 'kn', 'ml', 'mr', 'pa', 'gu', 'ne', 'si', 'as', 'or',
  'th', 'lo', 'km', 'my', 'bo', 'dz',
  'ka', 'hy',
  'am', 'ti',
]);

function normalizeLanguageCode(learningLanguage?: string): string {
  if (!learningLanguage) {
    return '';
  }
  return learningLanguage.trim().toLowerCase().split(/[-_]/)[0] ?? '';
}

export function isNonRomanLanguage(learningLanguage?: string): boolean {
  const code = normalizeLanguageCode(learningLanguage);
  if (!code) {
    return false;
  }
  return NON_ROMAN_LANGUAGE_CODES.has(code);
}

export function shouldIncludeRomanizationColumn(
  learningLanguage?: string,
  disableRomanization?: boolean,
): boolean {
  return Boolean(learningLanguage && isNonRomanLanguage(learningLanguage) && !disableRomanization);
}

export function isNonRomanScript(text: string): boolean {
  const normalized = text.normalize('NFC');
  if (normalized.trim().length === 0) {
    return false;
  }
  return NON_LATIN_LETTER_RE.test(normalized);
}

export function isKorean(text: string): boolean {
  return HANGUL_ANY_RE.test(text);
}

export function isJapanese(text: string): boolean {
  return KANA_RE.test(text);
}

export function isChinese(text: string): boolean {
  return KANJI_RE.test(text) && !isJapanese(text);
}

interface DecomposedSyllable {
  readonly choseong: number;
  readonly jungseong: number;
  readonly jongseong: number;
}

function decomposeHangulSyllable(code: number): DecomposedSyllable {
  const offset = code - HANGUL_SYLLABLE_START;
  const jongseong = offset % 28;
  const vowelStep = (offset - jongseong) / 28;
  const jungseong = vowelStep % 21;
  const choseong = Math.floor(vowelStep / 21);
  return { choseong, jungseong, jongseong };
}

function getSimplifiedVowel(
  syllable: DecomposedSyllable,
  indexInRun: number,
  runLength: number,
): string | null {
  switch (syllable.jungseong) {
    case 4: // ㅓ
      return 'ô';
    case 6: // ㅕ
      return 'yô';
    case 18: // ㅡ
      return 'ē';
    case 1: // ㅐ
      return 'ê';
    case 3: // ㅒ
      return 'yê';
    case 10: // ㅙ
      return 'wê';
    case 19: { // ㅢ
      if (indexInRun === runLength - 1 && syllable.jongseong === 0) {
        return 'e';
      }
      if (
        (indexInRun > 0 && (indexInRun < runLength - 1 || syllable.jongseong !== 0)) ||
        (indexInRun === 0 && (runLength > 1 || syllable.jongseong !== 0) && syllable.choseong !== 11)
      ) {
        return 'ēi';
      }
      return null;
    }
    default:
      return null;
  }
}

function preserveLeadingCase(originalSlice: string, replacement: string): string {
  const firstOrig = originalSlice[0];
  const firstRepl = replacement[0];
  if (firstOrig && firstRepl && firstOrig === firstOrig.toUpperCase() && firstOrig !== firstOrig.toLowerCase()) {
    return firstRepl.toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function matchRunSegment(
  run: readonly DecomposedSyllable[],
  baseLower: string,
  baseOriginal: string,
  startPos: number,
  endBoundaryChar: string | null,
): { readonly simplified: string; readonly endPos: number } | null {
  const failed = new Set<string>();

  function solve(syllableIdx: number, pos: number): { readonly parts: string[]; readonly endPos: number } | null {
    if (syllableIdx === run.length) {
      if (endBoundaryChar === null) {
        return pos === baseLower.length ? { parts: [], endPos: pos } : null;
      }
      if (pos <= baseLower.length && baseOriginal.startsWith(endBoundaryChar, pos)) {
        return { parts: [], endPos: pos };
      }
      return null;
    }

    const stateKey = `${syllableIdx}:${pos}`;
    if (failed.has(stateKey)) {
      return null;
    }

    const syllable = run[syllableIdx]!;
    const initCandidates = INITIAL_CANDIDATES[syllable.choseong] ?? [''];
    const vowelCandidates = VOWEL_CANDIDATES[syllable.jungseong] ?? [''];
    const finalCandidates = FINAL_CANDIDATES[syllable.jongseong] ?? [''];
    const simplifiedVowel = getSimplifiedVowel(syllable, syllableIdx, run.length);

    for (const init of initCandidates) {
      if (init.length > 0 && !baseLower.startsWith(init, pos)) {
        continue;
      }
      const afterInit = pos + init.length;

      for (const vowel of vowelCandidates) {
        if (!baseLower.startsWith(vowel, afterInit)) {
          continue;
        }
        const afterVowel = afterInit + vowel.length;

        for (const coda of finalCandidates) {
          if (coda.length > 0 && !baseLower.startsWith(coda, afterVowel)) {
            continue;
          }
          const nextPos = afterVowel + coda.length;
          const tail = solve(syllableIdx + 1, nextPos);
          if (tail !== null) {
            const origInit = baseOriginal.slice(pos, afterInit);
            const origVowel = baseOriginal.slice(afterInit, afterVowel);
            const origCoda = baseOriginal.slice(afterVowel, nextPos);
            const outVowel = simplifiedVowel
              ? preserveLeadingCase(origVowel, simplifiedVowel)
              : origVowel;
            return {
              parts: [origInit + outVowel + origCoda, ...tail.parts],
              endPos: tail.endPos,
            };
          }
        }
      }
    }

    failed.add(stateKey);
    return null;
  }

  const res = solve(0, startPos);
  if (res === null) {
    return null;
  }
  return { simplified: res.parts.join(''), endPos: res.endPos };
}

export function applyKoreanSimplification(baseRomanization: string, koreanWord: string): string {
  if (!baseRomanization || !koreanWord) {
    return baseRomanization;
  }

  const normalizedWord = koreanWord.normalize('NFC');
  const baseLower = baseRomanization.toLowerCase();
  const out: string[] = [];
  let basePos = 0;
  let wordIdx = 0;

  while (wordIdx < normalizedWord.length) {
    const code = normalizedWord.charCodeAt(wordIdx);
    if (!isHangulSyllableCode(code)) {
      const ch = normalizedWord[wordIdx]!;
      if (baseRomanization.startsWith(ch, basePos)) {
        out.push(baseRomanization.slice(basePos, basePos + ch.length));
        basePos += ch.length;
      } else {
        out.push(ch);
      }
      wordIdx += 1;
      continue;
    }

    const run: DecomposedSyllable[] = [];
    while (wordIdx < normalizedWord.length && isHangulSyllableCode(normalizedWord.charCodeAt(wordIdx))) {
      run.push(decomposeHangulSyllable(normalizedWord.charCodeAt(wordIdx)));
      wordIdx += 1;
    }

    const nextNonHangul = wordIdx < normalizedWord.length ? normalizedWord[wordIdx]! : null;
    const matched = matchRunSegment(run, baseLower, baseRomanization, basePos, nextNonHangul);
    if (matched !== null) {
      out.push(matched.simplified);
      basePos = matched.endPos;
    } else {
      if (nextNonHangul === null) {
        out.push(baseRomanization.slice(basePos));
        basePos = baseRomanization.length;
      } else {
        const nextIdx = baseRomanization.indexOf(nextNonHangul, basePos);
        if (nextIdx >= 0) {
          out.push(baseRomanization.slice(basePos, nextIdx));
          basePos = nextIdx;
        } else {
          out.push(baseRomanization.slice(basePos));
          basePos = baseRomanization.length;
        }
      }
    }
  }

  if (basePos < baseRomanization.length) {
    out.push(baseRomanization.slice(basePos));
  }

  return out.join('');
}

export function transliterateWord(word: string, learningLanguage?: string): string {
  const normalized = word.normalize('NFC');
  const lang = normalizeLanguageCode(learningLanguage);

  if (isJapanese(normalized)) {
    if (KANJI_RE.test(normalized)) {
      return '';
    }
    return toRomaji(normalized);
  }

  if (isKorean(normalized)) {
    return convertHangul(normalized);
  }

  if (KANJI_RE.test(normalized)) {
    if (lang === 'ja') {
      return '';
    }
    return pinyin(normalized, { toneType: 'symbol', nonZh: 'consecutive' });
  }

  return transliterate(normalized);
}

export function formatVocabRomanization(
  word: string,
  opts: RomanizeOptions,
  learningLanguage?: string,
): string {
  if (opts.disableRomanization || !isNonRomanScript(word)) {
    return '';
  }

  const base = transliterateWord(word, learningLanguage);
  if (base.length === 0) {
    return '';
  }

  if (opts.simplifyRomanization && isKorean(word.normalize('NFC'))) {
    return applyKoreanSimplification(base, word);
  }

  return base;
}
