import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnkiConnectError,
  DefaultAnkiRepository,
  extractWordFromAnkiBack,
  loadExistingDeckWordsMap,
  type AnkiNoteInput,
} from '../src/repositories/anki.repo';
import { ANKI_CARD_CSS, ANKI_MODEL_NAME } from '../src/services/anki-card.service';

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly body: {
    readonly action?: string;
    readonly version?: number;
    readonly params?: Record<string, unknown>;
  };
  readonly signal?: AbortSignal;
}

function ankiOk(result: unknown): Response {
  return new Response(JSON.stringify({ result, error: null }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function ankiErr(error: string): Response {
  return new Response(JSON.stringify({ result: null, error }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockFetch(
  handler: (req: RecordedRequest) => Response | Promise<Response>,
): { readonly fetchFn: typeof fetch; readonly requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body =
      typeof init?.body === 'string' && init.body.length > 0
        ? (JSON.parse(init.body) as RecordedRequest['body'])
        : {};
    const req: RecordedRequest = {
      url,
      method,
      body,
      signal: init?.signal ?? undefined,
    };
    requests.push(req);
    return handler(req);
  };
  return { fetchFn, requests };
}

function createAbortAwareHangingFetch(): {
  readonly fetchFn: typeof fetch;
  readonly requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchFn: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body =
      typeof init?.body === 'string' && init.body.length > 0
        ? (JSON.parse(init.body) as RecordedRequest['body'])
        : {};
    requests.push({
      url,
      method: init?.method ?? 'POST',
      body,
      signal: init?.signal ?? undefined,
    });

    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        return;
      }
      if (signal.aborted) {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        },
        { once: true },
      );
    });
  };
  return { fetchFn, requests };
}

describe('anki.repo', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('checkConnection', () => {
    it('returns AnkiConnect version when reachable and passes AbortSignal', async () => {
      const { fetchFn, requests } = createMockFetch(() => ankiOk(6));
      const repo = new DefaultAnkiRepository({ fetchFn });

      const version = await repo.checkConnection('http://127.0.0.1:8765');

      expect(version).toBe(6);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.url).toBe('http://127.0.0.1:8765');
      expect(requests[0]!.method).toBe('POST');
      expect(requests[0]!.body).toEqual({ action: 'version', version: 6 });
      expect(requests[0]!.signal).toBeInstanceOf(AbortSignal);
    });

    it('returns null when network fails or AnkiConnect returns an error', async () => {
      const repoFail = new DefaultAnkiRepository({
        fetchFn: async () => {
          throw new Error('ECONNREFUSED');
        },
      });
      expect(await repoFail.checkConnection()).toBeNull();

      const repoErr = new DefaultAnkiRepository({
        fetchFn: async () => ankiErr('unsupported version'),
      });
      expect(await repoErr.checkConnection()).toBeNull();

      const repoHttp500 = new DefaultAnkiRepository({
        fetchFn: async () => new Response('Server error', { status: 500 }),
      });
      expect(await repoHttp500.checkConnection()).toBeNull();
    });

    it('aborts and returns null after 5,000ms timeout when AnkiConnect hangs', async () => {
      vi.useFakeTimers();
      const { fetchFn, requests } = createAbortAwareHangingFetch();
      const repo = new DefaultAnkiRepository({ fetchFn });

      const promise = repo.checkConnection();
      await vi.advanceTimersByTimeAsync(5_000);
      const version = await promise;

      expect(version).toBeNull();
      expect(requests[0]!.signal?.aborted).toBe(true);
    });
  });

  describe('decks and models', () => {
    it('fetches deck names and ensures deck via createDeck', async () => {
      const { fetchFn, requests } = createMockFetch((req) => {
        if (req.body.action === 'deckNames') {
          return ankiOk(['Default', 'Duovocab']);
        }
        if (req.body.action === 'createDeck') {
          return ankiOk(1700000001);
        }
        throw new Error(`Unexpected action: ${req.body.action}`);
      });

      const repo = new DefaultAnkiRepository({ fetchFn });
      expect(await repo.getDeckNames()).toEqual(['Default', 'Duovocab']);
      expect(await repo.ensureDeck('Korean')).toBe(1700000001);
      expect(requests[1]!.body).toEqual({
        action: 'createDeck',
        version: 6,
        params: { deck: 'Korean' },
      });
    });

    it('skips createModel when Basic (and reversed card) already exists', async () => {
      const { fetchFn, requests } = createMockFetch((req) => {
        if (req.body.action === 'modelNames') {
          return ankiOk(['Basic', ANKI_MODEL_NAME]);
        }
        throw new Error(`Unexpected action: ${req.body.action}`);
      });

      const repo = new DefaultAnkiRepository({ fetchFn });
      await repo.ensureBasicReversedModel(ANKI_CARD_CSS);

      expect(requests).toHaveLength(1);
      expect(requests[0]!.body.action).toBe('modelNames');
    });

    it('creates Basic (and reversed card) model with Front/Back fields, Card 1 & Card 2 templates, and css when absent', async () => {
      const { fetchFn, requests } = createMockFetch((req) => {
        if (req.body.action === 'modelNames') {
          return ankiOk(['Einfach']);
        }
        if (req.body.action === 'createModel') {
          return ankiOk({ id: 123456 });
        }
        throw new Error(`Unexpected action: ${req.body.action}`);
      });

      const repo = new DefaultAnkiRepository({ fetchFn });
      await repo.ensureBasicReversedModel(ANKI_CARD_CSS);

      expect(requests).toHaveLength(2);
      expect(requests[1]!.body).toEqual({
        action: 'createModel',
        version: 6,
        params: {
          modelName: ANKI_MODEL_NAME,
          inOrderFields: ['Front', 'Back'],
          css: ANKI_CARD_CSS,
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
      });
    });
  });

  describe('notes, cards, and deck updates', () => {
    it('supports findNotes, findCards, notesInfo, changeDeck, updateNoteFields, and updateNoteTags', async () => {
      const { fetchFn, requests } = createMockFetch((req) => {
        switch (req.body.action) {
          case 'findNotes':
            return ankiOk([101, 102]);
          case 'findCards':
            return ankiOk([201, 202, 203]);
          case 'notesInfo':
            return ankiOk([
              {
                noteId: 101,
                modelName: ANKI_MODEL_NAME,
                fields: {
                  Front: { value: 'hello' },
                  Back: { value: '<div class="duovocab-word">안녕</div>' },
                },
                tags: ['duo', 'greetings'],
              },
            ]);
          case 'changeDeck':
          case 'updateNoteFields':
          case 'updateNoteTags':
            return ankiOk(null);
          default:
            throw new Error(`Unexpected action: ${req.body.action}`);
        }
      });

      const repo = new DefaultAnkiRepository({ fetchFn });

      expect(await repo.findNotes('deck:"Duovocab"')).toEqual([101, 102]);
      expect(await repo.findCards('nid:101,102')).toEqual([201, 202, 203]);
      expect(await repo.notesInfo([])).toEqual([]);
      expect(await repo.notesInfo([101])).toEqual([
        {
          noteId: 101,
          modelName: ANKI_MODEL_NAME,
          fields: {
            Front: { value: 'hello' },
            Back: { value: '<div class="duovocab-word">안녕</div>' },
          },
          tags: ['duo', 'greetings'],
        },
      ]);

      await repo.changeDeck([], 'NewDeck');
      await repo.changeDeck([201, 202], 'NewDeck');
      await repo.updateNoteFields(101, { Front: 'hi', Back: '안녕' });
      await repo.updateNoteTags(101, ['duo', 'topik1']);

      expect(requests.map((r) => r.body.action)).toEqual([
        'findNotes',
        'findCards',
        'notesInfo',
        'changeDeck',
        'updateNoteFields',
        'updateNoteTags',
      ]);
      expect(requests[3]!.body.params).toEqual({ cards: [201, 202], deck: 'NewDeck' });
      expect(requests[4]!.body.params).toEqual({
        note: { id: 101, fields: { Front: 'hi', Back: '안녕' } },
      });
      expect(requests[5]!.body.params).toEqual({
        note: 101,
        tags: ['duo', 'topik1'],
      });
    });

    it('chunks addNotes in batches of 100 for 250+ notes and preserves null duplicates', async () => {
      const notes: AnkiNoteInput[] = Array.from({ length: 255 }, (_, i) => ({
        deckName: 'Duovocab',
        modelName: ANKI_MODEL_NAME,
        fields: { Front: `meaning-${i}`, Back: `word-${i}` },
        tags: ['duo'],
      }));

      let nextId = 1000;
      const batchSizes: number[] = [];

      const { fetchFn } = createMockFetch((req) => {
        expect(req.body.action).toBe('addNotes');
        const batch = (req.body.params?.notes ?? []) as AnkiNoteInput[];
        batchSizes.push(batch.length);
        const ids = batch.map((_, idx) => {
          if (batchSizes.length === 2 && idx === 3) {
            return null;
          }
          nextId += 1;
          return nextId;
        });
        return ankiOk(ids);
      });

      const repo = new DefaultAnkiRepository({ fetchFn });
      expect(await repo.addNotes([])).toEqual([]);

      const result = await repo.addNotes(notes);
      expect(batchSizes).toEqual([100, 100, 55]);
      expect(result).toHaveLength(255);
      expect(result[103]).toBeNull();
      expect(result[0]).toBe(1001);
      expect(result[254]).toBe(1254);
    });

    it('recovers gracefully when batch addNotes throws duplicate error by falling back per-note via addNote', async () => {
      const notes: AnkiNoteInput[] = [
        {
          deckName: 'Duovocab',
          modelName: ANKI_MODEL_NAME,
          fields: { Front: 'white', Back: '하얀색' },
          tags: ['duo'],
        },
        {
          deckName: 'Duovocab',
          modelName: ANKI_MODEL_NAME,
          fields: { Front: 'camera', Back: '카메라' },
          tags: ['duo'],
        },
      ];

      const { fetchFn, requests } = createMockFetch((req) => {
        if (req.body.action === 'addNotes') {
          return ankiErr("['cannot create note because it is a duplicate']");
        }
        if (req.body.action === 'addNote') {
          const note = req.body.params?.note as AnkiNoteInput;
          if (note.fields.Front === 'white') {
            return ankiErr('cannot create note because it is a duplicate');
          }
          return ankiOk(2002);
        }
        throw new Error(`Unexpected action: ${req.body.action}`);
      });

      const repo = new DefaultAnkiRepository({ fetchFn });
      const result = await repo.addNotes(notes);
      expect(result).toEqual([null, 2002]);
      expect(requests.map((r) => r.body.action)).toEqual(['addNotes', 'addNote', 'addNote']);
    });

    it('serializes optional allowDuplicate and duplicateScope options in addNotes and addNote fallback', async () => {
      const notes: AnkiNoteInput[] = [
        {
          deckName: 'Korean [Duovocab]',
          modelName: ANKI_MODEL_NAME,
          fields: { Front: 'is, am, are', Back: '<div class="duovocab-word">이에요</div>' },
          tags: ['duo'],
          options: { allowDuplicate: true, duplicateScope: 'deck' },
        },
        {
          deckName: 'Korean [Duovocab]',
          modelName: ANKI_MODEL_NAME,
          fields: { Front: 'is, am, are', Back: '<div class="duovocab-word">예요</div>' },
          tags: ['duo'],
          options: { allowDuplicate: true, duplicateScope: 'deck' },
        },
      ];

      const { fetchFn, requests } = createMockFetch((req) => {
        if (req.body.action === 'addNotes') {
          return ankiErr("['cannot create note because it is a duplicate']");
        }
        if (req.body.action === 'addNote') {
          return ankiOk(3001);
        }
        throw new Error(`Unexpected action: ${req.body.action}`);
      });

      const repo = new DefaultAnkiRepository({ fetchFn });
      await repo.addNotes(notes);

      const batchNotes = requests[0]!.body.params?.notes as Array<Record<string, unknown>>;
      expect(batchNotes[0]?.options).toEqual({ allowDuplicate: true, duplicateScope: 'deck' });
      const fallbackNote = requests[1]!.body.params?.note as Record<string, unknown>;
      expect(fallbackNote.options).toEqual({ allowDuplicate: true, duplicateScope: 'deck' });
    });

    it('throws AnkiConnectError when json.error is non-null or HTTP request fails or times out', async () => {
      const repoApiErr = new DefaultAnkiRepository({
        fetchFn: async () => ankiErr('Note was not found: 999'),
      });

      await expect(
        repoApiErr.updateNoteFields(999, { Front: 'a', Back: 'b' }),
      ).rejects.toThrowError(AnkiConnectError);

      try {
        await repoApiErr.updateNoteFields(999, { Front: 'a', Back: 'b' });
      } catch (err) {
        expect(err).toBeInstanceOf(AnkiConnectError);
        expect((err as AnkiConnectError).action).toBe('updateNoteFields');
        expect((err as AnkiConnectError).message).toContain('Note was not found: 999');
      }

      const repoHttpErr = new DefaultAnkiRepository({
        fetchFn: async () => new Response('Bad Gateway', { status: 502 }),
      });
      await expect(repoHttpErr.getDeckNames()).rejects.toThrowError(AnkiConnectError);

      vi.useFakeTimers();
      const { fetchFn: hangFetch } = createAbortAwareHangingFetch();
      const repoTimeout = new DefaultAnkiRepository({ fetchFn: hangFetch });
      const pending = repoTimeout.addNotes([
        {
          deckName: 'Duovocab',
          modelName: ANKI_MODEL_NAME,
          fields: { Front: 'front', Back: 'back' },
          tags: ['duo'],
        },
      ]);
      const assertion = expect(pending).rejects.toThrowError(AnkiConnectError);
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion;
    });
  });

  describe('deck-scoped duplicate lookup helpers', () => {
    it('extracts and unescapes words from Duovocab card Back HTML', () => {
      expect(
        extractWordFromAnkiBack(
          '<div class="duovocab-word">한국어</div>\n<summary style="font-size: 0.8em;">hangukeo</summary>',
        ),
      ).toBe('한국어');
      expect(
        extractWordFromAnkiBack('<div class="duovocab-word">A &amp; &lt;B&gt; &quot;C&quot; &#39;D&#39;</div>'),
      ).toBe('A & <B> "C" \'D\'');
      expect(extractWordFromAnkiBack('plain word')).toBe('');
    });

    it('loads normalized word map strictly scoped to target deck', async () => {
      const { fetchFn, requests } = createMockFetch((req) => {
        if (req.body.action === 'findNotes') {
          return ankiOk([101, 102]);
        }
        if (req.body.action === 'notesInfo') {
          return ankiOk([
            {
              noteId: 101,
              modelName: ANKI_MODEL_NAME,
              fields: {
                Front: { value: 'apple' },
                Back: { value: '<div class="duovocab-word">사과</div>' },
              },
              tags: ['duo'],
            },
            {
              noteId: 102,
              modelName: ANKI_MODEL_NAME,
              fields: {
                Front: { value: 'hello' },
                Back: { value: '<div class="duovocab-word">  Café  </div>' },
              },
              tags: ['duo'],
            },
          ]);
        }
        throw new Error(`Unexpected action: ${req.body.action}`);
      });

      const repo = new DefaultAnkiRepository({ fetchFn });
      const map = await loadExistingDeckWordsMap(repo, 'Korean [Duovocab]', 'http://127.0.0.1:8765');

      expect(requests[0]!.body).toEqual({
        action: 'findNotes',
        version: 6,
        params: { query: 'deck:"Korean [Duovocab]"' },
      });
      expect(map.get('사과')?.noteId).toBe(101);
      expect(map.get('café')?.noteId).toBe(102);
    });
  });
});
