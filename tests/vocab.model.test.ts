import { describe, expect, it } from 'vitest';
import {
  buildLanguageDeckTitle,
  formatCoursePairLabel,
  getLanguageName,
  isDefaultBlankSheetTitle,
  isDuovocabManagedSheetTitle,
  isLegacyDuovocabSheetTitle,
  LANGUAGE_OPTIONS,
  parseStrictCourseSheetName,
} from '../src/models/vocab';

describe('vocab.ts course & deck naming helpers', () => {
  describe('formatCoursePairLabel', () => {
    it('formats ISO codes as uppercase spaced arrow label', () => {
      expect(formatCoursePairLabel('en', 'ko')).toBe('EN -> KO');
      expect(formatCoursePairLabel('en', 'de')).toBe('EN -> DE');
      expect(formatCoursePairLabel('EN', 'ja')).toBe('EN -> JA');
      expect(formatCoursePairLabel('en', 'zh-CN')).toBe('EN -> ZH');
      expect(formatCoursePairLabel('pt_BR', 'fr')).toBe('PT -> FR');
    });
  });

  describe('parseStrictCourseSheetName', () => {
    it('parses exact uppercase EN -> KO format (trimmed)', () => {
      expect(parseStrictCourseSheetName('EN -> KO')).toEqual({
        fromLanguage: 'en',
        learningLanguage: 'ko',
        label: 'EN -> KO',
      });
      expect(parseStrictCourseSheetName('  EN -> DE  ')).toEqual({
        fromLanguage: 'en',
        learningLanguage: 'de',
        label: 'EN -> DE',
      });
      expect(parseStrictCourseSheetName('ENG -> KOR')).toEqual({
        fromLanguage: 'eng',
        learningLanguage: 'kor',
        label: 'ENG -> KOR',
      });
    });

    it('rejects legacy, lowercase, unicode arrow, or arbitrary sheet names', () => {
      expect(parseStrictCourseSheetName('en->ko')).toBeNull();
      expect(parseStrictCourseSheetName('en→ko')).toBeNull();
      expect(parseStrictCourseSheetName('EN->KO')).toBeNull();
      expect(parseStrictCourseSheetName('EN→KO')).toBeNull();
      expect(parseStrictCourseSheetName('en -> ko')).toBeNull();
      expect(parseStrictCourseSheetName('EN  ->  KO')).toBeNull();
      expect(parseStrictCourseSheetName('Sheet1')).toBeNull();
      expect(parseStrictCourseSheetName('My Words')).toBeNull();
      expect(parseStrictCourseSheetName('')).toBeNull();
    });
  });

  describe('sheet classification helpers', () => {
    it('distinguishes legacy Duovocab sheet titles from strict and user titles', () => {
      expect(isLegacyDuovocabSheetTitle('en->ko')).toBe(true);
      expect(isLegacyDuovocabSheetTitle('en→ko')).toBe(true);
      expect(isLegacyDuovocabSheetTitle('EN->KO')).toBe(true);
      expect(isLegacyDuovocabSheetTitle('en -> ko')).toBe(true);
      expect(isLegacyDuovocabSheetTitle('EN -> KO')).toBe(false);
      expect(isLegacyDuovocabSheetTitle('My Vocab')).toBe(false);
      expect(isLegacyDuovocabSheetTitle('Sheet1')).toBe(false);
    });

    it('identifies Duovocab-managed sheet titles (strict or legacy)', () => {
      expect(isDuovocabManagedSheetTitle('EN -> KO')).toBe(true);
      expect(isDuovocabManagedSheetTitle('en->ko')).toBe(true);
      expect(isDuovocabManagedSheetTitle('en→ja')).toBe(true);
      expect(isDuovocabManagedSheetTitle('EN->DE')).toBe(true);
      expect(isDuovocabManagedSheetTitle('Sheet1')).toBe(false);
      expect(isDuovocabManagedSheetTitle('Notes')).toBe(false);
      expect(isDuovocabManagedSheetTitle('TOPIK Level 1')).toBe(false);
    });

    it('identifies default blank Sheet1 case-insensitively', () => {
      expect(isDefaultBlankSheetTitle('Sheet1')).toBe(true);
      expect(isDefaultBlankSheetTitle('  sheet1  ')).toBe(true);
      expect(isDefaultBlankSheetTitle('SHEET1')).toBe(true);
      expect(isDefaultBlankSheetTitle('Sheet2')).toBe(false);
      expect(isDefaultBlankSheetTitle('EN -> KO')).toBe(false);
    });
  });

  describe('buildLanguageDeckTitle', () => {
    it('formats exported deck title as Full_language_name [deck_name_in_setting]', () => {
      expect(buildLanguageDeckTitle('duovocab', 'ko')).toBe('Korean [duovocab]');
      expect(buildLanguageDeckTitle('Duovocab', 'ko')).toBe('Korean [Duovocab]');
      expect(buildLanguageDeckTitle('Duovocab', 'de')).toBe('German [Duovocab]');
      expect(buildLanguageDeckTitle('Duovocab', 'ja')).toBe('Japanese [Duovocab]');
      expect(buildLanguageDeckTitle('Duovocab', 'zh-CN')).toBe('Chinese [Duovocab]');
      expect(buildLanguageDeckTitle(undefined, 'ko')).toBe('Korean [Duovocab]');
      expect(buildLanguageDeckTitle('   ', 'fr')).toBe('French [Duovocab]');
      expect(buildLanguageDeckTitle('Custom Deck', 'es')).toBe('Spanish [Custom Deck]');
    });

    it('avoids double-wrapping when already formatted as Full_language_name [title]', () => {
      expect(buildLanguageDeckTitle('Korean [duovocab]', 'ko')).toBe('Korean [duovocab]');
      expect(buildLanguageDeckTitle('korean [My Deck]', 'ko')).toBe('korean [My Deck]');
    });

    it('returns trimmed baseTitle when learningLanguage is omitted', () => {
      expect(buildLanguageDeckTitle('Korean Core')).toBe('Korean Core');
      expect(buildLanguageDeckTitle(undefined)).toBe('Duovocab');
    });
  });

  describe('LANGUAGE_OPTIONS and getLanguageName', () => {
    it('includes major Duolingo and world languages sorted by name', () => {
      const codes = new Set(LANGUAGE_OPTIONS.map((opt) => opt.code));
      for (const required of ['en', 'ko', 'ja', 'zh', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'ru', 'uk', 'ar', 'he', 'hi', 'el', 'th', 'vi', 'tr', 'pl']) {
        expect(codes.has(required)).toBe(true);
      }

      const names = LANGUAGE_OPTIONS.map((opt) => opt.name);
      const sorted = [...names].sort((a, b) => a.localeCompare(b));
      expect(names).toEqual(sorted);
    });

    it('resolves language names case-insensitively and handles subtags', () => {
      expect(getLanguageName('ko')).toBe('Korean');
      expect(getLanguageName('KO')).toBe('Korean');
      expect(getLanguageName('zh-CN')).toBe('Chinese');
      expect(getLanguageName('en')).toBe('English');
      expect(getLanguageName('de')).toBe('German');
      expect(getLanguageName('zz')).toBe('ZZ');
      expect(getLanguageName('')).toBe('');
    });
  });
});
