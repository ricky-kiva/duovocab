import type { VocabEntry } from '../models/vocab';

export interface AnkiCardContent {
  readonly modelName: 'Basic (and reversed card)';
  readonly front: string;
  readonly back: string;
  readonly css: string;
  readonly tags: readonly string[];
}

export const ANKI_MODEL_NAME = 'Basic (and reversed card)';

export const ANKI_CARD_CSS = [
  '.card {',
  '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
  '  font-size: 20px;',
  '  text-align: center;',
  '  color: #222222;',
  '  background-color: #ffffff;',
  '  line-height: 1.5;',
  '}',
  '.duovocab-word {',
  '  font-size: 1.35em;',
  '  font-weight: 600;',
  '}',
  'summary {',
  '  color: #6b7280;',
  '  margin-top: 6px;',
  '}',
].join('\n');

const HTML_ESCAPE_RE = /[&<>"']/g;
const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(unsafe: string): string {
  return unsafe.replace(HTML_ESCAPE_RE, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export function formatAnkiBack(word: string, romanization: string): string {
  const wordHtml = `<div class="duovocab-word">${escapeHtml(word)}</div>`;
  const trimmedRomanization = romanization.trim();
  if (trimmedRomanization.length === 0) {
    return wordHtml;
  }
  return `${wordHtml}\n<summary style="font-size: 0.8em;">${escapeHtml(trimmedRomanization)}</summary>`;
}

export function buildAnkiCardContent(entry: VocabEntry): AnkiCardContent {
  return {
    modelName: ANKI_MODEL_NAME,
    front: escapeHtml(entry.translation),
    back: formatAnkiBack(entry.word, entry.romanization),
    css: ANKI_CARD_CSS,
    tags: [...entry.tags],
  };
}
