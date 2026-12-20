import { describe, expect, it } from 'vitest';
import {
  applyKoreanSimplification,
  formatVocabRomanization,
  isChinese,
  isJapanese,
  isKorean,
  isNonRomanLanguage,
  isNonRomanScript,
  shouldIncludeRomanizationColumn,
  transliterateWord,
} from '../src/services/romanize.service';

describe('romanize.service', () => {
  describe('script detection helpers', () => {
    it('identifies Latin-script words and non-letter strings as Roman script', () => {
      expect(isNonRomanScript('hello')).toBe(false);
      expect(isNonRomanScript('español')).toBe(false);
      expect(isNonRomanScript('café')).toBe(false);
      expect(isNonRomanScript('cafe\u0301')).toBe(false);
      expect(isNonRomanScript('über')).toBe(false);
      expect(isNonRomanScript('português')).toBe(false);
      expect(isNonRomanScript('tiếng Việt')).toBe(false);
      expect(isNonRomanScript('123!? —')).toBe(false);
      expect(isNonRomanScript('')).toBe(false);
      expect(isNonRomanScript('   ')).toBe(false);
    });

    it('identifies non-Roman scripts accurately', () => {
      expect(isNonRomanScript('한국어')).toBe(true);
      expect(isNonRomanScript('にほんご')).toBe(true);
      expect(isNonRomanScript('カタカナ')).toBe(true);
      expect(isNonRomanScript('日本語')).toBe(true);
      expect(isNonRomanScript('你好')).toBe(true);
      expect(isNonRomanScript('привет')).toBe(true);
      expect(isNonRomanScript('مرحبا')).toBe(true);
      expect(isNonRomanScript('αθήνα')).toBe(true);
      expect(isNonRomanScript('สวัสดี')).toBe(true);
      expect(isNonRomanScript('K-pop 가수')).toBe(true);
    });

    it('distinguishes Korean, Japanese (Kana), and Chinese scripts', () => {
      expect(isKorean('한국어')).toBe(true);
      expect(isKorean('にほんご')).toBe(false);
      expect(isKorean('你好')).toBe(false);
      expect(isKorean('hello')).toBe(false);

      expect(isJapanese('にほんご')).toBe(true);
      expect(isJapanese('カタカナ')).toBe(true);
      expect(isJapanese('食べる')).toBe(true);
      expect(isJapanese('你好')).toBe(false);
      expect(isJapanese('한국어')).toBe(false);

      expect(isChinese('你好')).toBe(true);
      expect(isChinese('中文')).toBe(true);
      expect(isChinese('食べる')).toBe(false);
      expect(isChinese('にほんご')).toBe(false);
      expect(isChinese('한국어')).toBe(false);
      expect(isChinese('hello')).toBe(false);
    });
  });

  describe('Pure-Kanji Japanese guard & language routing', () => {
    it('never routes Japanese pure-Kanji or mixed Kanji+Kana words to pinyin-pro', () => {
      expect(transliterateWord('日本語', 'ja')).toBe('');
      expect(transliterateWord('食べる', 'ja')).toBe('');
      expect(transliterateWord('食べる')).toBe('');
      expect(transliterateWord('人々', 'ja')).toBe('');

      expect(
        formatVocabRomanization(
          '日本語',
          { disableRomanization: false, simplifyRomanization: false },
          'ja',
        ),
      ).toBe('');
      expect(
        formatVocabRomanization(
          '食べる',
          { disableRomanization: false, simplifyRomanization: false },
          'ja',
        ),
      ).toBe('');
    });

    it('converts pure Kana Japanese words via wanakana', () => {
      expect(
        formatVocabRomanization(
          'にほんご',
          { disableRomanization: false, simplifyRomanization: false },
          'ja',
        ),
      ).toBe('nihongo');
      expect(
        formatVocabRomanization(
          'カタカナ',
          { disableRomanization: false, simplifyRomanization: false },
          'ja',
        ),
      ).toBe('katakana');
      expect(
        formatVocabRomanization(
          'コーヒー',
          { disableRomanization: false, simplifyRomanization: false },
          'ja',
        ),
      ).toBe('koohii');
    });

    it('romanizes Chinese via pinyin-pro with tone symbols', () => {
      expect(
        formatVocabRomanization(
          '你好',
          { disableRomanization: false, simplifyRomanization: false },
          'zh',
        ),
      ).toBe('nǐ hǎo');
      expect(
        formatVocabRomanization(
          'hello你好world',
          { disableRomanization: false, simplifyRomanization: false },
        ),
      ).toBe('hello nǐ hǎo world');
    });

    it('transliterates Cyrillic and Greek scripts via transliteration', () => {
      expect(
        formatVocabRomanization(
          'привет',
          { disableRomanization: false, simplifyRomanization: false },
          'ru',
        ),
      ).toBe('privet');
      expect(
        formatVocabRomanization(
          'αθήνα',
          { disableRomanization: false, simplifyRomanization: false },
          'el',
        ),
      ).toBe('athina');
    });

    it('returns empty string for Latin words or when disableRomanization is true', () => {
      expect(
        formatVocabRomanization(
          'café',
          { disableRomanization: false, simplifyRomanization: false },
          'fr',
        ),
      ).toBe('');
      expect(
        formatVocabRomanization(
          '한국어',
          { disableRomanization: true, simplifyRomanization: true },
          'ko',
        ),
      ).toBe('');
      expect(
        formatVocabRomanization(
          'にほんご',
          { disableRomanization: true, simplifyRomanization: false },
          'ja',
        ),
      ).toBe('');
      expect(
        formatVocabRomanization(
          '你好',
          { disableRomanization: true, simplifyRomanization: false },
          'zh',
        ),
      ).toBe('');
    });
  });

  describe('Korean standard and simplified romanization (all 8 rules)', () => {
    const standardOpts = { disableRomanization: false, simplifyRomanization: false };
    const simplifiedOpts = { disableRomanization: false, simplifyRomanization: true };

    it('produces standard hangul-romanization when simplifyRomanization is false', () => {
      expect(formatVocabRomanization('한국어', standardOpts, 'ko')).toBe('hangukeo');
      expect(formatVocabRomanization('어머니', standardOpts, 'ko')).toBe('eomeoni');
      expect(formatVocabRomanization('주의', standardOpts, 'ko')).toBe('juui');
    });

    it('applies rules 1-6 for ㅓ, ㅕ, ㅡ, ㅐ, ㅒ, ㅙ', () => {
      // 1. ㅓ -> ô
      expect(formatVocabRomanization('어머니', simplifiedOpts, 'ko')).toBe('ômôni');
      expect(formatVocabRomanization('먹어', simplifiedOpts, 'ko')).toBe('môkô');
      // 2. ㅕ -> yô
      expect(formatVocabRomanization('여우', simplifiedOpts, 'ko')).toBe('yôu');
      expect(formatVocabRomanization('안녕', simplifiedOpts, 'ko')).toBe('annyông');
      // 3. ㅡ -> ē
      expect(formatVocabRomanization('으뜸', simplifiedOpts, 'ko')).toBe('ēttēm');
      // 4. ㅐ -> ê
      expect(formatVocabRomanization('개', simplifiedOpts, 'ko')).toBe('gê');
      // 5. ㅒ -> yê (works for both hangul-romanization 'yeegi' and standard RR 'yaegi')
      expect(formatVocabRomanization('얘기', simplifiedOpts, 'ko')).toBe('yêgi');
      expect(applyKoreanSimplification('yaegi', '얘기')).toBe('yêgi');
      // 6. ㅙ -> wê
      expect(formatVocabRomanization('왜', simplifiedOpts, 'ko')).toBe('wê');
      expect(formatVocabRomanization('돼지', simplifiedOpts, 'ko')).toBe('dwêji');
    });

    it('applies rules 7-8 for ㅢ (word-final -> e, word-medial -> ēi, initial ㅇ+ㅢ -> ui)', () => {
      // Word-final ㅢ (jongseong === 0) -> e
      expect(formatVocabRomanization('주의', simplifiedOpts, 'ko')).toBe('jue');
      expect(formatVocabRomanization('회의', simplifiedOpts, 'ko')).toBe('hoee');
      expect(formatVocabRomanization('의', simplifiedOpts, 'ko')).toBe('e');
      expect(formatVocabRomanization('우리의 꿈', simplifiedOpts, 'ko')).toBe('urie kkum');

      // Word-medial ㅢ -> ēi
      expect(formatVocabRomanization('여의도', simplifiedOpts, 'ko')).toBe('yôēido');
      expect(formatVocabRomanization('희망', simplifiedOpts, 'ko')).toBe('hēimang');
      expect(formatVocabRomanization('하늬바람', simplifiedOpts, 'ko')).toBe('hanēibaram');

      // Word-initial ㅇ + ㅢ in multi-syllable word -> stays ui
      expect(formatVocabRomanization('의사', simplifiedOpts, 'ko')).toBe('uisa');
      expect(formatVocabRomanization('의미', simplifiedOpts, 'ko')).toBe('uimi');
    });

    it('preserves consonant assimilation and avoids cross-syllable digraph false positives', () => {
      // Consonant assimilation preserved
      expect(applyKoreanSimplification('dongnip', '독립')).toBe('dongnip');
      expect(applyKoreanSimplification('eongnip', '억립')).toBe('ôngnip');

      // Cross-syllable false positives prevented
      expect(formatVocabRomanization('게오', simplifiedOpts, 'ko')).toBe('geo');
      expect(formatVocabRomanization('가에', simplifiedOpts, 'ko')).toBe('gae');
      expect(formatVocabRomanization('구이', simplifiedOpts, 'ko')).toBe('gui');
      expect(formatVocabRomanization('게우', simplifiedOpts, 'ko')).toBe('geu');
    });

    it('handles mixed non-Hangul tokens alongside Hangul runs', () => {
      expect(formatVocabRomanization('K-pop 가수', simplifiedOpts, 'ko')).toBe('K-pop gasu');
      expect(formatVocabRomanization('서울, 대한민국!', simplifiedOpts, 'ko')).toBe(
        'sôul, dêhanminguk!',
      );
    });

    it('dispatches by actual script first so mixed-script manual words romanize properly across courses', () => {
      // Korean manual word inside Japanese, Chinese, or Spanish course
      expect(formatVocabRomanization('한국어', standardOpts, 'ja')).toBe('hangukeo');
      expect(formatVocabRomanization('어머니', simplifiedOpts, 'ja')).toBe('ômôni');
      expect(formatVocabRomanization('한국어', standardOpts, 'zh')).toBe('hangukeo');
      expect(formatVocabRomanization('한국어', standardOpts, 'es')).toBe('hangukeo');

      // Chinese manual word inside Korean or Spanish course
      expect(formatVocabRomanization('你好', standardOpts, 'ko')).toBe('nǐ hǎo');
      expect(formatVocabRomanization('你好', standardOpts, 'es')).toBe('nǐ hǎo');

      // Cyrillic manual word inside Japanese, Korean, or Chinese course
      expect(formatVocabRomanization('привет', standardOpts, 'ja')).toBe('privet');
      expect(formatVocabRomanization('привет', standardOpts, 'ko')).toBe('privet');
      expect(formatVocabRomanization('привет', standardOpts, 'zh')).toBe('privet');

      // Japanese Kana inside Korean or Chinese course
      expect(formatVocabRomanization('にほんご', standardOpts, 'ko')).toBe('nihongo');
      expect(formatVocabRomanization('にほんご', standardOpts, 'zh')).toBe('nihongo');

      // Kanji disambiguation by learningLanguage ('ja' -> '', 'zh' -> pinyin)
      expect(formatVocabRomanization('日本語', standardOpts, 'ja')).toBe('');
      expect(formatVocabRomanization('日本語', standardOpts, 'zh')).toBe('rì běn yǔ');
    });
  });

  describe('language-level Romanization rules', () => {
    it('classifies non-Roman and Roman-script languages accurately by ISO base code', () => {
      for (const nonRoman of ['ko', 'ja', 'zh', 'zh-CN', 'ru', 'uk', 'el', 'ar', 'fa', 'he', 'hi', 'th', 'ka', 'hy', 'am', 'sr']) {
        expect(isNonRomanLanguage(nonRoman), nonRoman).toBe(true);
      }
      for (const latin of ['en', 'de', 'fr', 'es', 'it', 'pt', 'pt-BR', 'nl', 'vi', 'tr', 'pl', 'sv', 'da', 'no', 'fi', 'cs', 'hu', 'ro', 'id', 'ga', 'cy', 'la', 'eo', 'sw', 'zu']) {
        expect(isNonRomanLanguage(latin), latin).toBe(false);
      }
      expect(isNonRomanLanguage(undefined)).toBe(false);
      expect(isNonRomanLanguage('')).toBe(false);
    });

    it('shouldIncludeRomanizationColumn returns true only for non-Roman courses when not disabled', () => {
      expect(shouldIncludeRomanizationColumn('ko', false)).toBe(true);
      expect(shouldIncludeRomanizationColumn('ja', false)).toBe(true);
      expect(shouldIncludeRomanizationColumn('zh-CN', false)).toBe(true);
      expect(shouldIncludeRomanizationColumn('ko', true)).toBe(false);
      expect(shouldIncludeRomanizationColumn('de', false)).toBe(false);
      expect(shouldIncludeRomanizationColumn('es', false)).toBe(false);
      expect(shouldIncludeRomanizationColumn('fr', false)).toBe(false);
      expect(shouldIncludeRomanizationColumn(undefined, false)).toBe(false);
    });
  });
});
