import { normalizeWordKey } from '../models/vocab';
import { ANKI_MODEL_NAME } from '../services/anki-card.service';

export interface AnkiNoteOptions {
  readonly allowDuplicate?: boolean;
  readonly duplicateScope?: 'deck' | 'collection';
}

export interface AnkiNoteInput {
  readonly deckName: string;
  readonly modelName: string; // 'Basic (and reversed card)'
  readonly fields: {
    readonly Front: string;
    readonly Back: string;
  };
  readonly tags: readonly string[];
  readonly options?: AnkiNoteOptions;
}

export interface AnkiNoteInfo {
  readonly noteId: number;
  readonly modelName: string;
  readonly fields: {
    readonly Front?: { readonly value: string };
    readonly Back?: { readonly value: string };
  };
  readonly tags: readonly string[];
}

export interface AnkiRepository {
  /** Pings AnkiConnect 'version' (v6) with 5000ms AbortController timeout. Returns version or null. */
  checkConnection(baseUrl?: string): Promise<number | null>;
  getDeckNames(baseUrl?: string): Promise<readonly string[]>;
  ensureDeck(deckName: string, baseUrl?: string): Promise<number>;
  getModelNames(baseUrl?: string): Promise<readonly string[]>;
  /** Creates 'Basic (and reversed card)' if missing (e.g. localized Anki). */
  ensureBasicReversedModel(css: string, baseUrl?: string): Promise<void>;
  findNotes(query: string, baseUrl?: string): Promise<readonly number[]>;
  findCards(query: string, baseUrl?: string): Promise<readonly number[]>;
  notesInfo(noteIds: readonly number[], baseUrl?: string): Promise<readonly AnkiNoteInfo[]>;
  changeDeck(cardIds: readonly number[], deckName: string, baseUrl?: string): Promise<void>;
  /** Chunked in batches (default 100 notes/request) with 15000ms AbortController timeout. */
  addNotes(
    notes: readonly AnkiNoteInput[],
    baseUrl?: string,
    chunkSize?: number,
  ): Promise<readonly (number | null)[]>;
  updateNoteFields(
    noteId: number,
    fields: { readonly Front: string; readonly Back: string },
    baseUrl?: string,
  ): Promise<void>;
  updateNoteTags(noteId: number, tags: readonly string[], baseUrl?: string): Promise<void>;
}

export interface AnkiRepositoryDeps {
  readonly fetchFn?: typeof fetch;
  readonly defaultBaseUrl?: string;
}

export function isAnkiDuplicateError(err: unknown): boolean {
  return err instanceof Error && /duplicate/i.test(err.message);
}

export function escapeAnkiQueryValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const DUOVOCAB_WORD_DIV_RE = /<div[^>]*class=["']duovocab-word["'][^>]*>([\s\S]*?)<\/div>/i;

function unescapeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function extractWordFromAnkiBack(backHtml: string): string {
  const match = DUOVOCAB_WORD_DIV_RE.exec(backHtml);
  if (!match) {
    return '';
  }
  return unescapeHtmlEntities(match[1] ?? '').trim();
}

const NOTES_INFO_CHUNK_SIZE = 200;

export interface AnkiDeckState {
  readonly noteIds: ReadonlySet<number>;
  readonly byWord: Map<string, AnkiNoteInfo>;
}

/**
 * Loads existing note IDs and normalized word map for the target Anki deck.
 * Scoped strictly to `deck:"<deckName>"` so words in other language decks are never conflated.
 */
export async function loadExistingDeckState(
  ankiRepo: AnkiRepository,
  deckName: string,
  baseUrl?: string,
): Promise<AnkiDeckState> {
  const escapedDeck = escapeAnkiQueryValue(deckName);
  const foundIds = await ankiRepo.findNotes(`deck:"${escapedDeck}"`, baseUrl);
  const noteIds = new Set<number>(foundIds);
  const byWord = new Map<string, AnkiNoteInfo>();

  if (foundIds.length === 0) {
    return { noteIds, byWord };
  }

  for (let i = 0; i < foundIds.length; i += NOTES_INFO_CHUNK_SIZE) {
    const chunk = foundIds.slice(i, i + NOTES_INFO_CHUNK_SIZE);
    const infoList = await ankiRepo.notesInfo(chunk, baseUrl);
    for (const info of infoList) {
      noteIds.add(info.noteId);
      const backHtml = info.fields.Back?.value ?? '';
      const word = extractWordFromAnkiBack(backHtml);
      const key = normalizeWordKey(word);
      if (key.length > 0 && !byWord.has(key)) {
        byWord.set(key, info);
      }
    }
  }

  return { noteIds, byWord };
}

/**
 * Loads existing notes in the target Anki deck keyed by normalized word from Back HTML.
 * Scoped strictly to `deck:"<deckName>"` so words in other language decks are never conflated.
 */
export async function loadExistingDeckWordsMap(
  ankiRepo: AnkiRepository,
  deckName: string,
  baseUrl?: string,
): Promise<Map<string, AnkiNoteInfo>> {
  const state = await loadExistingDeckState(ankiRepo, deckName, baseUrl);
  return state.byWord;
}

export class AnkiConnectError extends Error {
  readonly action: string;
  readonly status?: number;

  constructor(action: string, message: string, status?: number) {
    super(message);
    this.name = 'AnkiConnectError';
    this.action = action;
    if (status !== undefined) {
      this.status = status;
    }
  }
}

const DEFAULT_ANKI_CONNECT_URL = 'http://127.0.0.1:8765';
const ANKI_CONNECT_VERSION = 6;
const PING_TIMEOUT_MS = 5_000;
const OPERATION_TIMEOUT_MS = 15_000;
const DEFAULT_ADD_NOTES_CHUNK_SIZE = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringArray(value: unknown, action: string): string[] {
  if (!Array.isArray(value)) {
    throw new AnkiConnectError(action, `Expected array response from AnkiConnect "${action}".`);
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function toNumberArray(value: unknown, action: string): number[] {
  if (!Array.isArray(value)) {
    throw new AnkiConnectError(action, `Expected array response from AnkiConnect "${action}".`);
  }
  return value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
}

function parseFieldValue(raw: unknown): { readonly value: string } | undefined {
  if (!isRecord(raw) || typeof raw.value !== 'string') {
    return undefined;
  }
  return { value: raw.value };
}

function parseNoteInfo(raw: unknown): AnkiNoteInfo | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (typeof raw.noteId !== 'number' || !Number.isFinite(raw.noteId)) {
    return null;
  }
  const modelName = typeof raw.modelName === 'string' ? raw.modelName : '';
  const rawFields = isRecord(raw.fields) ? raw.fields : {};
  const front = parseFieldValue(rawFields.Front);
  const back = parseFieldValue(rawFields.Back);
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag): tag is string => typeof tag === 'string')
    : [];

  return {
    noteId: raw.noteId,
    modelName,
    fields: {
      ...(front !== undefined ? { Front: front } : {}),
      ...(back !== undefined ? { Back: back } : {}),
    },
    tags,
  };
}

export class DefaultAnkiRepository implements AnkiRepository {
  private readonly fetchFn?: typeof fetch;
  private readonly defaultBaseUrl: string;

  constructor(deps: AnkiRepositoryDeps = {}) {
    this.fetchFn = deps.fetchFn;
    this.defaultBaseUrl = deps.defaultBaseUrl?.trim() || DEFAULT_ANKI_CONNECT_URL;
  }

  private getFetch(): typeof fetch {
    const fn = this.fetchFn ?? globalThis.fetch;
    if (typeof fn !== 'function') {
      throw new Error('Fetch API is unavailable.');
    }
    return fn;
  }

  private resolveUrl(baseUrl?: string): string {
    const trimmed = baseUrl?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : this.defaultBaseUrl;
  }

  private async invoke(
    action: string,
    params: Record<string, unknown> | undefined,
    baseUrl: string | undefined,
    timeoutMs: number,
  ): Promise<unknown> {
    const url = this.resolveUrl(baseUrl);
    const fn = this.getFetch();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const payload: Record<string, unknown> = {
      action,
      version: ANKI_CONNECT_VERSION,
      ...(params !== undefined ? { params } : {}),
    };

    try {
      const response = await fn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new AnkiConnectError(
          action,
          `AnkiConnect "${action}" failed with HTTP ${response.status}.`,
          response.status,
        );
      }

      const json = (await response.json()) as unknown;
      if (!isRecord(json)) {
        throw new AnkiConnectError(action, `Invalid JSON response from AnkiConnect "${action}".`);
      }

      if (json.error !== null && json.error !== undefined) {
        throw new AnkiConnectError(action, String(json.error));
      }

      return json.result;
    } catch (err) {
      if (err instanceof AnkiConnectError) {
        throw err;
      }
      if (controller.signal.aborted) {
        throw new AnkiConnectError(
          action,
          `AnkiConnect "${action}" timed out after ${timeoutMs}ms.`,
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new AnkiConnectError(action, `AnkiConnect "${action}" request failed: ${message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async checkConnection(baseUrl?: string): Promise<number | null> {
    try {
      const result = await this.invoke('version', undefined, baseUrl, PING_TIMEOUT_MS);
      return typeof result === 'number' && Number.isFinite(result) ? result : null;
    } catch {
      return null;
    }
  }

  async getDeckNames(baseUrl?: string): Promise<readonly string[]> {
    const result = await this.invoke('deckNames', undefined, baseUrl, OPERATION_TIMEOUT_MS);
    return toStringArray(result, 'deckNames');
  }

  async ensureDeck(deckName: string, baseUrl?: string): Promise<number> {
    const result = await this.invoke(
      'createDeck',
      { deck: deckName },
      baseUrl,
      OPERATION_TIMEOUT_MS,
    );
    if (typeof result !== 'number' || !Number.isFinite(result)) {
      throw new AnkiConnectError('createDeck', 'Expected numeric deck ID from createDeck.');
    }
    return result;
  }

  async getModelNames(baseUrl?: string): Promise<readonly string[]> {
    const result = await this.invoke('modelNames', undefined, baseUrl, OPERATION_TIMEOUT_MS);
    return toStringArray(result, 'modelNames');
  }

  async ensureBasicReversedModel(css: string, baseUrl?: string): Promise<void> {
    const modelNames = await this.getModelNames(baseUrl);
    if (modelNames.includes(ANKI_MODEL_NAME)) {
      return;
    }

    await this.invoke(
      'createModel',
      {
        modelName: ANKI_MODEL_NAME,
        inOrderFields: ['Front', 'Back'],
        css,
        cardTemplates: [
          {
            Name: 'Card 1',
            Front: '{{Front}}',
            Back: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}',
          },
          {
            Name: 'Card 2',
            Front: '{{Back}}',
            Back: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}',
          },
        ],
      },
      baseUrl,
      OPERATION_TIMEOUT_MS,
    );
  }

  async findNotes(query: string, baseUrl?: string): Promise<readonly number[]> {
    const result = await this.invoke('findNotes', { query }, baseUrl, OPERATION_TIMEOUT_MS);
    return toNumberArray(result, 'findNotes');
  }

  async findCards(query: string, baseUrl?: string): Promise<readonly number[]> {
    const result = await this.invoke('findCards', { query }, baseUrl, OPERATION_TIMEOUT_MS);
    return toNumberArray(result, 'findCards');
  }

  async notesInfo(noteIds: readonly number[], baseUrl?: string): Promise<readonly AnkiNoteInfo[]> {
    if (noteIds.length === 0) {
      return [];
    }

    const result = await this.invoke(
      'notesInfo',
      { notes: [...noteIds] },
      baseUrl,
      OPERATION_TIMEOUT_MS,
    );
    if (!Array.isArray(result)) {
      throw new AnkiConnectError('notesInfo', 'Expected array response from AnkiConnect "notesInfo".');
    }

    const parsed: AnkiNoteInfo[] = [];
    for (const item of result) {
      const info = parseNoteInfo(item);
      if (info !== null) {
        parsed.push(info);
      }
    }
    return parsed;
  }

  async changeDeck(cardIds: readonly number[], deckName: string, baseUrl?: string): Promise<void> {
    if (cardIds.length === 0) {
      return;
    }

    await this.invoke(
      'changeDeck',
      { cards: [...cardIds], deck: deckName },
      baseUrl,
      OPERATION_TIMEOUT_MS,
    );
  }

  async addNotes(
    notes: readonly AnkiNoteInput[],
    baseUrl?: string,
    chunkSize = DEFAULT_ADD_NOTES_CHUNK_SIZE,
  ): Promise<readonly (number | null)[]> {
    if (notes.length === 0) {
      return [];
    }

    const effectiveChunkSize =
      Number.isFinite(chunkSize) && chunkSize > 0
        ? Math.floor(chunkSize)
        : DEFAULT_ADD_NOTES_CHUNK_SIZE;

    const allResults: Array<number | null> = [];
    for (let offset = 0; offset < notes.length; offset += effectiveChunkSize) {
      const chunk = notes.slice(offset, offset + effectiveChunkSize);
      const serialized = chunk.map((note) => ({
        deckName: note.deckName,
        modelName: note.modelName,
        fields: {
          Front: note.fields.Front,
          Back: note.fields.Back,
        },
        tags: [...note.tags],
        ...(note.options !== undefined
          ? {
              options: {
                ...(note.options.allowDuplicate !== undefined
                  ? { allowDuplicate: note.options.allowDuplicate }
                  : {}),
                ...(note.options.duplicateScope !== undefined
                  ? { duplicateScope: note.options.duplicateScope }
                  : {}),
              },
            }
          : {}),
      }));

      try {
        const result = await this.invoke(
          'addNotes',
          { notes: serialized },
          baseUrl,
          OPERATION_TIMEOUT_MS,
        );

        if (!Array.isArray(result) || result.length !== chunk.length) {
          throw new AnkiConnectError(
            'addNotes',
            `Unexpected addNotes response length (expected ${chunk.length}).`,
          );
        }

        for (const item of result) {
          allResults.push(typeof item === 'number' && Number.isFinite(item) ? item : null);
        }
      } catch (err) {
        if (!isAnkiDuplicateError(err)) {
          throw err;
        }
        // AnkiConnect/AnkiConnectDroid can reject a batch with
        // "['cannot create note because it is a duplicate']" instead of returning null entries.
        // Fall back per-note so non-duplicates are created and duplicates return null cleanly.
        if (serialized.length === 1) {
          allResults.push(null);
          continue;
        }
        for (const note of serialized) {
          try {
            const singleResult = await this.invoke(
              'addNote',
              { note },
              baseUrl,
              OPERATION_TIMEOUT_MS,
            );
            allResults.push(
              typeof singleResult === 'number' && Number.isFinite(singleResult)
                ? singleResult
                : null,
            );
          } catch (singleErr) {
            if (isAnkiDuplicateError(singleErr)) {
              allResults.push(null);
            } else {
              throw singleErr;
            }
          }
        }
      }
    }

    return allResults;
  }

  async updateNoteFields(
    noteId: number,
    fields: { readonly Front: string; readonly Back: string },
    baseUrl?: string,
  ): Promise<void> {
    await this.invoke(
      'updateNoteFields',
      {
        note: {
          id: noteId,
          fields: {
            Front: fields.Front,
            Back: fields.Back,
          },
        },
      },
      baseUrl,
      OPERATION_TIMEOUT_MS,
    );
  }

  async updateNoteTags(noteId: number, tags: readonly string[], baseUrl?: string): Promise<void> {
    await this.invoke(
      'updateNoteTags',
      {
        note: noteId,
        tags: [...tags],
      },
      baseUrl,
      OPERATION_TIMEOUT_MS,
    );
  }
}
