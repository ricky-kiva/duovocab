import { describe, expect, it, vi } from 'vitest';
import {
  DefaultDuolingoRepository,
  DuolingoAuthError,
  extractUserIdFromJwt,
  fetchCourseLexemesAutoSwitch,
  fetchCourseLexemesDirect,
  fetchUserAndCoursesDirect,
  scrapePracticeHubDom,
} from '../src/repositories/duolingo.repo';
import { handleDuolingoContentMessage } from '../src/content/duolingo.content';

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function createFakeJwt(payload: Record<string, unknown>): string {
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = toBase64Url(JSON.stringify(payload));
  return `${header}.${body}.sig_placeholder`;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('extractUserIdFromJwt', () => {
  it('decodes string sub claim using base64url without padding', () => {
    const token = createFakeJwt({ sub: 'user-98765', exp: Math.floor(Date.now() / 1000) + 3600 });
    expect(extractUserIdFromJwt(token)).toBe('user-98765');
  });

  it('decodes numeric sub claim and converts it to string', () => {
    const token = createFakeJwt({ sub: 42424242, iat: 1700000000 });
    expect(extractUserIdFromJwt(token)).toBe('42424242');
  });

  it('handles base64url payloads containing - and _ characters', () => {
    // Include characters that generate + and / in standard base64
    const token = createFakeJwt({ sub: '>>>???user_123', note: '~~~???' });
    expect(token.split('.')[1]).toMatch(/[-_]/);
    expect(extractUserIdFromJwt(token)).toBe('>>>???user_123');
  });

  it('returns null for expired JWTs', () => {
    const expired = createFakeJwt({ sub: '12345', exp: Math.floor(Date.now() / 1000) - 60 });
    expect(extractUserIdFromJwt(expired)).toBeNull();
  });

  it('returns null when sub is missing, empty, or invalid type', () => {
    expect(extractUserIdFromJwt(createFakeJwt({ iat: 1700000000 }))).toBeNull();
    expect(extractUserIdFromJwt(createFakeJwt({ sub: '   ' }))).toBeNull();
    expect(extractUserIdFromJwt(createFakeJwt({ sub: null }))).toBeNull();
    expect(extractUserIdFromJwt(createFakeJwt({ sub: true }))).toBeNull();
  });

  it('returns null safely for malformed tokens', () => {
    expect(extractUserIdFromJwt('')).toBeNull();
    expect(extractUserIdFromJwt('not-a-jwt')).toBeNull();
    expect(extractUserIdFromJwt('a.b')).toBeNull();
    expect(extractUserIdFromJwt('a.!!!invalid_base64!!!.c')).toBeNull();
    expect(extractUserIdFromJwt(`a.${toBase64Url('{not-json')}.c`)).toBeNull();
  });
});

describe('fetchUserAndCoursesDirect', () => {
  it('queries user courses with credentials: include and returns authenticated response', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        id: 12345,
        username: 'polyglot',
        currentCourseId: 'DUOLINGO_KO_EN',
        courses: [
          {
            id: 'DUOLINGO_KO_EN',
            title: 'Korean',
            fromLanguage: 'en',
            learningLanguage: 'ko',
            xp: 3200,
          },
          {
            id: 'DUOLINGO_JA_EN',
            title: 'Japanese',
            fromLanguage: 'en',
            learningLanguage: 'ja',
          },
        ],
      }),
    );

    const res = await fetchUserAndCoursesDirect('12345', fetchMock);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://www.duolingo.com/2017-06-30/users/12345?fields=id,username,courses,currentCourseId',
      expect.objectContaining({ credentials: 'include', signal: expect.any(AbortSignal) }),
    );
    expect(res).toEqual({
      authenticated: true,
      userId: '12345',
      username: 'polyglot',
      courses: [
        {
          id: 'DUOLINGO_KO_EN',
          title: 'Korean',
          fromLanguage: 'en',
          learningLanguage: 'ko',
          xp: 3200,
        },
        {
          id: 'DUOLINGO_JA_EN',
          title: 'Japanese',
          fromLanguage: 'en',
          learningLanguage: 'ja',
        },
      ],
    });
  });

  it('returns logged_out cleanly on 401 and 403 without throwing', async () => {
    const fetch401 = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: 'unauthorized' }, 401));
    const res401 = await fetchUserAndCoursesDirect('12345', fetch401);
    expect(res401.authenticated).toBe(false);
    if (!res401.authenticated) {
      expect(res401.reason).toBe('logged_out');
    }

    const fetch403 = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: 'forbidden' }, 403));
    const res403 = await fetchUserAndCoursesDirect('12345', fetch403);
    expect(res403.authenticated).toBe(false);
    if (!res403.authenticated) {
      expect(res403.reason).toBe('logged_out');
    }
  });

  it('returns network_error cleanly when fetch rejects or returns invalid JSON', async () => {
    const failingFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('Failed to fetch'));
    const res = await fetchUserAndCoursesDirect('12345', failingFetch);
    expect(res.authenticated).toBe(false);
    if (!res.authenticated) {
      expect(res.reason).toBe('network_error');
      expect(res.message).toContain('Failed to fetch');
    }

    const badJsonFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('not-json', { status: 200 }));
    const resBad = await fetchUserAndCoursesDirect('12345', badJsonFetch);
    expect(resBad.authenticated).toBe(false);
    if (!resBad.authenticated) {
      expect(resBad.reason).toBe('network_error');
    }

    const abortableFetch = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('Aborted'));
        });
      });
    });
    const resTimeout = await fetchUserAndCoursesDirect('12345', abortableFetch, { timeoutMs: 15 });
    expect(resTimeout.authenticated).toBe(false);
    if (!resTimeout.authenticated) {
      expect(resTimeout.reason).toBe('network_error');
      expect(resTimeout.message).toMatch(/timed out|abort/i);
    }
  });
});

describe('fetchCourseLexemesDirect', () => {
  it('paginates multiple pages with randomized jitter strictly in [350, 750] ms and merges duplicates', async () => {
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });
    const randomValues = [0, 0.999999];
    let randomIdx = 0;
    const random = vi.fn(() => randomValues[randomIdx++] ?? 0.5);

    const page0Items = Array.from({ length: 50 }, (_, i) => ({
      id: `lex-${i}`,
      text: i === 0 ? '사과' : `단어${i}`,
      translations: i === 0 ? ['apple'] : [`word ${i}`],
    }));
    const page1Items = Array.from({ length: 50 }, (_, i) => ({
      id: `lex-${50 + i}`,
      text: i === 0 ? '사과' : `단어${50 + i}`,
      translations: i === 0 ? ['apology', 'apple'] : [`word ${50 + i}`],
    }));
    const page2Items = [
      {
        id: 'lex-100',
        text: '우유',
        translations: ['milk'],
      },
    ];

    const fetchMock = vi
      .fn<typeof fetch>()
      // progressedSkills lookup (best-effort)
      .mockResolvedValueOnce(jsonResponse({}))
      // Page 0
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: page0Items,
          pagination: { totalLexemes: 101, nextStartIndex: 50 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: page1Items,
          pagination: { totalLexemes: 101, nextStartIndex: 100 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: page2Items,
          pagination: { totalLexemes: 101, nextStartIndex: null },
        }),
      );

    const lexemes = await fetchCourseLexemesDirect('user-1', 'en', 'ko', {
      fetchFn: fetchMock,
      sleep,
      random,
    });

    expect(fetchMock).toHaveBeenCalledTimes(4); // 1 progressedSkills GET + 3 learned-lexemes POST pages
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://www.duolingo.com/2017-06-30/users/user-1/courses/ko/en/learned-lexemes?limit=50&startIndex=0&sortBy=LEARNED_DATE',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://www.duolingo.com/2017-06-30/users/user-1/courses/ko/en/learned-lexemes?limit=50&startIndex=50&sortBy=LEARNED_DATE',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      'https://www.duolingo.com/2017-06-30/users/user-1/courses/ko/en/learned-lexemes?limit=50&startIndex=100&sortBy=LEARNED_DATE',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        signal: expect.any(AbortSignal),
      }),
    );

    expect(sleepCalls).toHaveLength(2);
    for (const ms of sleepCalls) {
      expect(ms).toBeGreaterThanOrEqual(350);
      expect(ms).toBeLessThanOrEqual(750);
    }
    expect(sleepCalls[0]).toBe(350);
    expect(sleepCalls[1]).toBe(750);

    // 101 raw items with 1 duplicate ('사과') -> 100 unique lexemes
    expect(lexemes).toHaveLength(100);
    expect(lexemes[0]).toEqual({
      lexemeId: 'lex-0',
      word: '사과',
      translation: 'apple, apology',
      fromLanguage: 'en',
      learningLanguage: 'ko',
    });
  });

  it('retries 429 and 5xx with exponential backoff and honors numeric Retry-After header', async () => {
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      // Attempt 0: 429 with numeric Retry-After: 2 (2000ms)
      .mockResolvedValueOnce(jsonResponse({ error: 'rate limited' }, 429, { 'Retry-After': '2' }))
      // Attempt 1: 503 without Retry-After -> exponential backoff base * 2^1 = 2000ms
      .mockResolvedValueOnce(jsonResponse({ error: 'unavailable' }, 503))
      // Attempt 2: 500 without Retry-After -> exponential backoff base * 2^2 = 4000ms
      .mockResolvedValueOnce(jsonResponse({ error: 'server error' }, 500))
      // Attempt 3: 200 success
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [{ id: '1', text: '물', translations: ['water'] }],
          pagination: { totalLexemes: 1, nextStartIndex: null },
        }),
      );

    const lexemes = await fetchCourseLexemesDirect('user-1', 'en', 'ko', {
      fetchFn: fetchMock,
      sleep,
      maxRetries: 3,
      baseBackoffMs: 1000,
    });

    expect(lexemes).toEqual([
      {
        lexemeId: '1',
        word: '물',
        translation: 'water',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
    ]);
    expect(sleepCalls).toEqual([2000, 2000, 4000]);
  });

  it('uses exponential backoff on 429 without Retry-After and throws when retries are exhausted', async () => {
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: 'rate limited' }, 429));

    await expect(
      fetchCourseLexemesDirect('user-1', 'en', 'ko', {
        fetchFn: fetchMock,
        sleep,
        maxRetries: 3,
        baseBackoffMs: 500,
      }),
    ).rejects.toThrow(/429/);

    expect(fetchMock).toHaveBeenCalledTimes(5); // 1 skills lookup + initial + 3 retries
    expect(sleepCalls).toEqual([500, 1000, 2000]);
  });

  it('throws DuolingoAuthError immediately on 401 or 403 without retrying', async () => {
    const sleep = vi.fn(async () => {});
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: 'logged out' }, 401));

    await expect(
      fetchCourseLexemesDirect('user-1', 'en', 'ko', {
        fetchFn: fetchMock,
        sleep,
      }),
    ).rejects.toBeInstanceOf(DuolingoAuthError);

    expect(fetchMock).toHaveBeenCalledTimes(2); // 1 skills lookup + 1 auth failure (no retry)
    expect(sleep).not.toHaveBeenCalled();
  });

  it('aborts via AbortController when request exceeds timeoutMs', async () => {
    const abortableFetch = vi.fn<typeof fetch>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new Error('Aborted'));
        });
      });
    });

    await expect(
      fetchCourseLexemesDirect('user-1', 'en', 'ko', {
        fetchFn: abortableFetch,
        timeoutMs: 15,
      }),
    ).rejects.toThrow(/timed out|abort/i);
  });

  it('posts progressedSkills to /courses/{learningLanguage}/{fromLanguage}/learned-lexemes?sortBy=LEARNED_DATE with Authorization Bearer', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourse: {
            fromLanguage: 'en',
            learningLanguage: 'ko',
            pathSectioned: [
              {
                units: [
                  {
                    levels: [
                      {
                        finishedLevels: 1,
                        finishedSessions: 4,
                        pathLevelClientData: { skillId: '4f2884e0b049495c83ea7e7bf323e956' },
                      },
                      {
                        finishedLevels: 0,
                        finishedSessions: 0,
                        pathLevelClientData: { skillId: 'unstarted-skill' },
                      },
                    ],
                  },
                ],
              },
            ],
            skills: [
              {
                id: '21d6d8c048f14417afadf85a71d6d679',
                finishedLevels: 1,
                finishedLessons: 4,
              },
              {
                id: '4f2884e0b049495c83ea7e7bf323e956',
                finishedLevels: 1,
                finishedSessions: 4,
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [
            { text: '하얀색', translations: ['white'], audioURL: 'https://cdn.example/a', isNew: false },
            {
              text: '크다',
              translations: ['big', 'is big', 'large'],
              audioURL: 'https://cdn.example/b',
              isNew: false,
            },
          ],
          pagination: {
            totalLexemes: 2,
            requestedPageSize: 50,
            pageSize: 2,
            previousStartIndex: null,
            nextStartIndex: null,
          },
        }),
      );

    const lexemes = await fetchCourseLexemesDirect('1299751520', 'en', 'ko', {
      fetchFn: fetchMock,
      jwtToken: jwt,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://www.duolingo.com/2017-06-30/users/1299751520/courses/ko/en/learned-lexemes?limit=50&startIndex=0&sortBy=LEARNED_DATE',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({
          Authorization: `Bearer ${jwt}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          lastTotalLexemeCount: 0,
          progressedSkills: [
            {
              finishedLevels: 1,
              finishedSessions: 4,
              skillId: { id: '4f2884e0b049495c83ea7e7bf323e956' },
            },
            {
              finishedLevels: 1,
              finishedSessions: 4,
              skillId: { id: '21d6d8c048f14417afadf85a71d6d679' },
            },
          ],
        }),
      }),
    );
    expect(lexemes).toEqual([
      {
        word: '하얀색',
        translation: 'white',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
      {
        word: '크다',
        translation: 'big, is big, large',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
    ]);
  });

  it('parses real Duolingo pathSectioned level with state: "passed", crownLevelIndex: 0, finishedSessions: 4 (no finishedLevels field)', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourseId: 'DUOLINGO_KO_EN',
          courses: [{ id: 'DUOLINGO_KO_EN', fromLanguage: 'en', learningLanguage: 'ko' }],
          currentCourse: {
            pathSectioned: [
              {
                index: 0,
                units: [
                  {
                    unitIndex: 0,
                    levels: [
                      {
                        id: 'c3b0e6863e347703895bef197ab70f5b',
                        state: 'passed',
                        finishedSessions: 4,
                        pathLevelMetadata: {
                          skillId: '4f2884e0b049495c83ea7e7bf323e956',
                          crownLevelIndex: 0,
                          nodeState: 'passed',
                        },
                        pathLevelClientData: {
                          skillId: '4f2884e0b049495c83ea7e7bf323e956',
                          crownLevelIndex: 0,
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [{ text: '하얀색', translations: ['white'] }],
          pagination: { totalLexemes: 1, nextStartIndex: null },
        }),
      );

    const lexemes = await fetchCourseLexemesDirect('1299751520', 'en', 'ko', {
      fetchFn: fetchMock,
      jwtToken: jwt,
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://www.duolingo.com/2017-06-30/users/1299751520/courses/ko/en/learned-lexemes?limit=50&startIndex=0&sortBy=LEARNED_DATE',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          lastTotalLexemeCount: 0,
          progressedSkills: [
            {
              finishedLevels: 1,
              finishedSessions: 4,
              skillId: { id: '4f2884e0b049495c83ea7e7bf323e956' },
            },
          ],
        }),
      }),
    );
    expect(lexemes).toEqual([
      { word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' },
    ]);
  });

  it('falls back to GET when POST learned-lexemes returns HTTP 405', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ error: 'Method Not Allowed' }, 405))
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [{ text: '감사합니다', translations: ['thank you'] }],
          pagination: { totalLexemes: 1, nextStartIndex: null },
        }),
      );

    const lexemes = await fetchCourseLexemesDirect('user-1', 'en', 'ko', {
      fetchFn: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://www.duolingo.com/2017-06-30/users/user-1/courses/ko/en/learned-lexemes?limit=50&startIndex=0&sortBy=ALPHABETICAL',
      expect.objectContaining({
        credentials: 'include',
      }),
    );
    expect((fetchMock.mock.calls[2]?.[1] as RequestInit | undefined)?.method).toBeUndefined();
    expect(lexemes).toEqual([
      {
        word: '감사합니다',
        translation: 'thank you',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
    ]);
  });

  it('does not fall back to GET (which returns 404 No static resource) when POST returns HTTP 200 with empty learnedLexemes', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [],
          pagination: { totalLexemes: 0, nextStartIndex: null },
        }),
      );

    const lexemes = await fetchCourseLexemesDirect('user-1', 'en', 'de', {
      fetchFn: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lexemes).toEqual([]);
  });

  it('supports vocab array alias in learned-lexemes response payload', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(
        jsonResponse({
          vocab: [{ lexemeId: 'v-1', word: '친구', translation: 'friend' }],
        }),
      );

    const lexemes = await fetchCourseLexemesDirect('user-1', 'en', 'ko', {
      fetchFn: fetchMock,
    });

    expect(lexemes).toEqual([
      {
        lexemeId: 'v-1',
        word: '친구',
        translation: 'friend',
        fromLanguage: 'en',
        learningLanguage: 'ko',
      },
    ]);
  });
});

describe('scrapePracticeHubDom', () => {
  it('extracts and deduplicates word/translation pairs from Practice Hub DOM selectors', () => {
    document.body.innerHTML = `
      <main>
        <section data-test="words-list">
          <div data-test="word-item">
            <h3 data-test="word-text">사과</h3>
            <p data-test="word-translation">apple</p>
          </div>
          <div data-test="word-item">
            <h3 data-test="word-text">사과</h3>
            <p data-test="word-translation">apology</p>
          </div>
          <div data-test="word-item">
            <h3 data-test="word-text">고양이</h3>
            <p data-test="word-translation">cat</p>
          </div>
          <div data-test="word-item">
            <h3 data-test="word-text">   </h3>
            <p data-test="word-translation">empty</p>
          </div>
        </section>
      </main>
    `;

    const lexemes = scrapePracticeHubDom(document, 'en', 'ko');
    expect(lexemes).toEqual([
      { word: '사과', translation: 'apple, apology', fromLanguage: 'en', learningLanguage: 'ko' },
      { word: '고양이', translation: 'cat', fromLanguage: 'en', learningLanguage: 'ko' },
    ]);
  });

  it('supports fallback list/table structures on /practice-hub/words', () => {
    document.body.innerHTML = `
      <main>
        <ul>
          <li><span>책</span><span>book</span></li>
          <li><span>나무</span><span>tree</span></li>
        </ul>
      </main>
    `;

    const lexemes = scrapePracticeHubDom(document, 'en', 'ko');
    expect(lexemes).toEqual([
      { word: '책', translation: 'book', fromLanguage: 'en', learningLanguage: 'ko' },
      { word: '나무', translation: 'tree', fromLanguage: 'en', learningLanguage: 'ko' },
    ]);
  });
});

describe('DefaultDuolingoRepository', () => {
  it('checks auth via jwt_token cookie and fetches courses directly', async () => {
    const jwt = createFakeJwt({ sub: '777', exp: Math.floor(Date.now() / 1000) + 3600 });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        id: 777,
        username: 'learner',
        courses: [{ id: 'DUOLINGO_ES_EN', title: 'Spanish', fromLanguage: 'en', learningLanguage: 'es' }],
      }),
    );

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
    });

    const auth = await repo.checkAuthAndCourses();
    expect(auth).toEqual({
      authenticated: true,
      userId: '777',
      username: 'learner',
      courses: [{ id: 'DUOLINGO_ES_EN', title: 'Spanish', fromLanguage: 'en', learningLanguage: 'es' }],
    });
  });

  it('returns { ok: false, authenticated: false } when lexemes fetch returns 401', async () => {
    const jwt = createFakeJwt({ sub: '777' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ error: 'expired' }, 401));

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'es');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.authenticated).toBe(false);
    }
  });

  it('falls back to existing duolingo.com tab without ever opening a new tab', async () => {
    const tabsCreate = vi.fn();
    const tabsQuery = vi.fn().mockResolvedValue([{ id: 99, url: 'https://www.duolingo.com/learn' }]);
    const tabsSendMessage = vi.fn().mockResolvedValue({
      authenticated: true,
      userId: '555',
      courses: [{ id: 'DUOLINGO_FR_EN', title: 'French', fromLanguage: 'en', learningLanguage: 'fr' }],
    });

    const repo = new DefaultDuolingoRepository({
      cookiesApi: {
        get: vi.fn().mockResolvedValue(null),
      },
      tabsApi: {
        query: tabsQuery,
        sendMessage: tabsSendMessage,
        create: tabsCreate,
      },
    });

    const auth = await repo.checkAuthAndCourses();
    expect(auth.authenticated).toBe(true);
    expect(tabsQuery).toHaveBeenCalledWith({ url: 'https://www.duolingo.com/*' });
    expect(tabsSendMessage).toHaveBeenCalledWith(99, { type: 'DUOVOCAB_CHECK_AUTH' });
    expect(tabsCreate).not.toHaveBeenCalled();
  });

  it('returns logged_out when cookie is absent and no duolingo.com tab is open', async () => {
    const repo = new DefaultDuolingoRepository({
      cookiesApi: {
        get: vi.fn().mockResolvedValue(null),
      },
      tabsApi: {
        query: vi.fn().mockResolvedValue([]),
        sendMessage: vi.fn(),
      },
    });

    const auth = await repo.checkAuthAndCourses();
    expect(auth.authenticated).toBe(false);
    if (!auth.authenticated) {
      expect(auth.reason).toBe('logged_out');
    }
  });

  it('falls back to scrapePracticeHubDom when on /practice-hub/words and API schema fails for matching course', async () => {
    const jwt = createFakeJwt({ sub: '888' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ currentCourse: { fromLanguage: 'en', learningLanguage: 'ko' } }),
      )
      .mockResolvedValueOnce(jsonResponse({ unexpected: 'shape' }, 200));
    document.body.innerHTML = `
      <main>
        <div data-test="word-item">
          <h3 data-test="word-text">커피</h3>
          <p data-test="word-translation">coffee</p>
        </div>
      </main>
    `;

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      doc: document,
      locationHref: 'https://www.duolingo.com/practice-hub/words',
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'ko');
    expect(result).toEqual({
      ok: true,
      source: 'dom',
      lexemes: [{ word: '커피', translation: 'coffee', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
  });

  it('falls back to open /practice-hub/words tab via tabsApi when cookie API fails outside words page, prioritizing words tab', async () => {
    const jwt = createFakeJwt({ sub: '888' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ currentCourse: { fromLanguage: 'en', learningLanguage: 'ko' } }),
      )
      .mockResolvedValueOnce(jsonResponse({ unexpected: 'shape' }, 200));
    const sendOrder: number[] = [];
    const tabsSendMessage = vi.fn(async (tabId: number) => {
      sendOrder.push(tabId);
      if (tabId === 10) {
        return { ok: false, authenticated: true, error: 'Not on words page' };
      }
      return {
        ok: true,
        source: 'dom',
        lexemes: [{ word: '물', translation: 'water', fromLanguage: 'en', learningLanguage: 'ko' }],
      };
    });

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      locationHref: 'chrome-extension://id/popup.html',
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
      tabsApi: {
        query: vi.fn().mockResolvedValue([
          { id: 10, url: 'https://www.duolingo.com/learn' },
          { id: 20, url: 'https://www.duolingo.com/practice-hub/words' },
        ]),
        sendMessage: tabsSendMessage,
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'ko');
    expect(result).toEqual({
      ok: true,
      source: 'dom',
      lexemes: [{ word: '물', translation: 'water', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
    expect(sendOrder[0]).toBe(20);
  });

  it('does not abort DUOVOCAB_FETCH_LEXEMES on { ok: false, authenticated: true } from a non-words tab', async () => {
    const tabsSendMessage = vi.fn(async (tabId: number) => {
      if (tabId === 10) {
        return { ok: false, authenticated: true, error: 'Schema mismatch on /learn' };
      }
      return {
        ok: true,
        source: 'dom',
        lexemes: [{ word: '책', translation: 'book', fromLanguage: 'en', learningLanguage: 'ko' }],
      };
    });

    const repo = new DefaultDuolingoRepository({
      cookiesApi: {
        get: vi.fn().mockResolvedValue(null),
      },
      tabsApi: {
        query: vi.fn().mockResolvedValue([
          { id: 10, url: 'https://www.duolingo.com/learn' },
          { id: 20, url: 'https://www.duolingo.com/shop' },
        ]),
        sendMessage: tabsSendMessage,
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'ko');
    expect(result).toEqual({
      ok: true,
      source: 'dom',
      lexemes: [{ word: '책', translation: 'book', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
    expect(tabsSendMessage).toHaveBeenCalledTimes(2);
  });

  it('fetches learned lexemes directly from any browser tab when jwt_token cookie exists and no Duolingo tab is open', async () => {
    const jwt = createFakeJwt({ sub: '888' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [{ text: '고양이', translations: ['cat'] }],
          pagination: { totalLexemes: 1, nextStartIndex: null },
        }),
      );

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      locationHref: 'chrome-extension://id/popup.html',
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
      tabsApi: {
        query: vi.fn().mockResolvedValue([]),
        sendMessage: vi.fn(),
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'ko');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://www.duolingo.com/2017-06-30/users/888/courses/ko/en/learned-lexemes?limit=50&startIndex=0&sortBy=LEARNED_DATE',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
        }),
      }),
    );
    expect(result).toEqual({
      ok: true,
      source: 'api',
      lexemes: [{ word: '고양이', translation: 'cat', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
  });

  it('falls back to /practice-hub/words DOM when API returns HTTP 200 with empty learnedLexemes for matching course', async () => {
    const jwt = createFakeJwt({ sub: '888' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ currentCourse: { fromLanguage: 'en', learningLanguage: 'ko' } }),
      )
      .mockResolvedValue(
        jsonResponse({
          learnedLexemes: [],
          pagination: { totalLexemes: 0, nextStartIndex: null },
        }),
      );
    document.body.innerHTML = `
      <ul>
        <li class="_2g-qq">
          <div class="m2Q7T">
            <div class="AeY9P">
              <span class="_3KG7r _1fdKO" dir="ltr"><button type="button"></button></span>
              <div><h3>하얀색</h3><p>white</p></div>
            </div>
          </div>
        </li>
      </ul>
    `;

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      doc: document,
      locationHref: 'https://www.duolingo.com/practice-hub/words',
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'ko');
    expect(result).toEqual({
      ok: true,
      source: 'dom',
      lexemes: [{ word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
  });

  it('does not silently return empty DOM success when API returns HTTP 404 on /practice-hub/words with no matching DOM nodes', async () => {
    const jwt = createFakeJwt({ sub: '888' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ error: 'not found' }, 404));
    document.body.innerHTML = `<main><div class="react-empty-shell"></div></main>`;

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      doc: document,
      locationHref: 'https://www.duolingo.com/practice-hub/words',
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'ko');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.authenticated).toBe(true);
      expect(result.error).toContain('HTTP 404');
    }
  });
});

describe('duolingo.content.ts bridge', () => {
  it('handles DUOVOCAB_CHECK_AUTH using document.cookie jwt_token', async () => {
    const jwt = createFakeJwt({ sub: '321' });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        id: 321,
        username: 'contentUser',
        courses: [{ id: 'DUOLINGO_DE_EN', title: 'German', fromLanguage: 'en', learningLanguage: 'de' }],
      }),
    );

    const response = await handleDuolingoContentMessage(
      { type: 'DUOVOCAB_CHECK_AUTH' },
      {
        cookieHeader: `foo=bar; jwt_token=${jwt}; other=1`,
        fetchFn: fetchMock,
        doc: document,
        pathname: '/learn',
      },
    );

    expect(response).toEqual({
      authenticated: true,
      userId: '321',
      username: 'contentUser',
      courses: [{ id: 'DUOLINGO_DE_EN', title: 'German', fromLanguage: 'en', learningLanguage: 'de' }],
    });
  });

  it('returns logged_out when jwt_token cookie is missing', async () => {
    const response = await handleDuolingoContentMessage(
      { type: 'DUOVOCAB_CHECK_AUTH' },
      {
        cookieHeader: 'other=value',
        doc: document,
        pathname: '/learn',
      },
    );

    expect(response).toMatchObject({
      authenticated: false,
      reason: 'logged_out',
    });
  });

  it('handles DUOVOCAB_FETCH_LEXEMES with DOM fallback on /practice-hub/words when API schema fails for matching course', async () => {
    const jwt = createFakeJwt({ sub: '321' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourseId: 'DUOLINGO_KO_EN',
          courses: [{ id: 'DUOLINGO_KO_EN', fromLanguage: 'en', learningLanguage: 'ko' }],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ brokenSchema: true }, 200));
    document.body.innerHTML = `
      <main>
        <div data-test="word-item">
          <h3 data-test="word-text">빵</h3>
          <p data-test="word-translation">bread</p>
        </div>
      </main>
    `;

    const response = await handleDuolingoContentMessage(
      { type: 'DUOVOCAB_FETCH_LEXEMES', fromLanguage: 'en', learningLanguage: 'ko' },
      {
        cookieHeader: `jwt_token=${jwt}`,
        fetchFn: fetchMock,
        doc: document,
        pathname: '/practice-hub/words',
      },
    );

    expect(response).toEqual({
      ok: true,
      source: 'dom',
      lexemes: [{ word: '빵', translation: 'bread', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
  });

  it('uses an open duolingo.com tab content script first for same-origin POST, forwarding auth for HttpOnly cookies', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi.fn<typeof fetch>();
    const tabsSendMessage = vi.fn().mockResolvedValue({
      ok: true,
      source: 'api',
      lexemes: [{ word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' }],
    });

    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      locationHref: 'chrome-extension://id/popup.html',
      cookiesApi: {
        get: vi.fn().mockResolvedValue({ value: jwt }),
      },
      tabsApi: {
        query: vi.fn().mockResolvedValue([{ id: 42, url: 'https://www.duolingo.com/learn' }]),
        sendMessage: tabsSendMessage,
      },
    });

    const result = await repo.fetchLearnedLexemes('en', 'ko');
    expect(result).toEqual({
      ok: true,
      source: 'api',
      lexemes: [{ word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
    expect(tabsSendMessage).toHaveBeenCalledWith(42, {
      type: 'DUOVOCAB_FETCH_LEXEMES',
      fromLanguage: 'en',
      learningLanguage: 'ko',
      userId: '1299751520',
      jwtToken: jwt,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('handles DUOVOCAB_FETCH_LEXEMES with forwarded userId/jwtToken when document.cookie lacks HttpOnly jwt_token', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [{ text: '하얀색', translations: ['white'] }],
          pagination: { totalLexemes: 1, nextStartIndex: null },
        }),
      );

    const response = await handleDuolingoContentMessage(
      {
        type: 'DUOVOCAB_FETCH_LEXEMES',
        fromLanguage: 'en',
        learningLanguage: 'ko',
        userId: '1299751520',
        jwtToken: jwt,
      },
      {
        cookieHeader: '',
        fetchFn: fetchMock,
        doc: document,
        pathname: '/learn',
      },
    );

    expect(response).toEqual({
      ok: true,
      source: 'api',
      lexemes: [{ word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
  });

  it('automatically switches active Duolingo course via PATCH, fetches target words, and restores original course in finally', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. Initial context: German is active, Korean is enrolled
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourseId: 'DUOLINGO_DE_EN',
          courses: [
            { id: 'DUOLINGO_DE_EN', fromLanguage: 'en', learningLanguage: 'de' },
            { id: 'DUOLINGO_KO_EN', fromLanguage: 'en', learningLanguage: 'ko' },
          ],
          currentCourse: {
            pathSectioned: [
              {
                units: [
                  {
                    levels: [
                      {
                        state: 'passed',
                        finishedSessions: 4,
                        pathLevelMetadata: { skillId: 'de-skill', crownLevelIndex: 0 },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      )
      // 2. PATCH switch to DUOLINGO_KO_EN
      .mockResolvedValueOnce(jsonResponse({ currentCourseId: 'DUOLINGO_KO_EN' }))
      // 3. Re-fetch context: Korean is now active with progressed skill
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourseId: 'DUOLINGO_KO_EN',
          courses: [
            { id: 'DUOLINGO_DE_EN', fromLanguage: 'en', learningLanguage: 'de' },
            { id: 'DUOLINGO_KO_EN', fromLanguage: 'en', learningLanguage: 'ko' },
          ],
          currentCourse: {
            pathSectioned: [
              {
                units: [
                  {
                    levels: [
                      {
                        state: 'passed',
                        finishedSessions: 4,
                        pathLevelMetadata: { skillId: 'ko-skill-1', crownLevelIndex: 0 },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      )
      // 4. POST Korean learned-lexemes
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [{ text: '하얀색', translations: ['white'] }],
          pagination: { totalLexemes: 1, nextStartIndex: null },
        }),
      )
      // 5. PATCH restore DUOLINGO_DE_EN
      .mockResolvedValueOnce(jsonResponse({ currentCourseId: 'DUOLINGO_DE_EN' }));

    // Put German text in DOM to ensure DOM is NEVER scraped during auto-switch
    document.body.innerHTML = `<main><ul><li class="_2g-qq"><div><h3>Hund</h3><p>dog</p></div></li></ul></main>`;

    const response = await handleDuolingoContentMessage(
      {
        type: 'DUOVOCAB_FETCH_LEXEMES',
        fromLanguage: 'en',
        learningLanguage: 'ko',
        userId: '1299751520',
        jwtToken: jwt,
      },
      {
        cookieHeader: '',
        fetchFn: fetchMock,
        sleep: async () => {},
        doc: document,
        pathname: '/practice-hub/words',
      },
    );

    expect(response).toEqual({
      ok: true,
      source: 'api',
      lexemes: [{ word: '하얀색', translation: 'white', fromLanguage: 'en', learningLanguage: 'ko' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://www.duolingo.com/2017-06-30/users/1299751520',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ currentCourseId: 'DUOLINGO_KO_EN' }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      'https://www.duolingo.com/2017-06-30/users/1299751520/courses/ko/en/learned-lexemes?limit=50&startIndex=0&sortBy=LEARNED_DATE',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          lastTotalLexemeCount: 0,
          progressedSkills: [
            { finishedLevels: 1, finishedSessions: 4, skillId: { id: 'ko-skill-1' } },
          ],
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      'https://www.duolingo.com/2017-06-30/users/1299751520',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ currentCourseId: 'DUOLINGO_DE_EN' }),
      }),
    );
  });

  it('always restores original course in finally and surfaces loud warning if restore fails after retries', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. Initial context: German active
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourseId: 'DUOLINGO_DE_EN',
          courses: [
            { id: 'DUOLINGO_DE_EN', fromLanguage: 'en', learningLanguage: 'de' },
            { id: 'DUOLINGO_KO_EN', fromLanguage: 'en', learningLanguage: 'ko' },
          ],
        }),
      )
      // 2. PATCH switch to Korean succeeds
      .mockResolvedValueOnce(jsonResponse({ currentCourseId: 'DUOLINGO_KO_EN' }))
      // 3. Switched context: Korean active
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourseId: 'DUOLINGO_KO_EN',
          courses: [
            { id: 'DUOLINGO_DE_EN', fromLanguage: 'en', learningLanguage: 'de' },
            { id: 'DUOLINGO_KO_EN', fromLanguage: 'en', learningLanguage: 'ko' },
          ],
        }),
      )
      // 4. POST Korean succeeds
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [{ text: '물', translations: ['water'] }],
          pagination: { totalLexemes: 1, nextStartIndex: null },
        }),
      )
      // 5-7. Restore PATCH fails on initial + 2 retries
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500));

    const response = await handleDuolingoContentMessage(
      {
        type: 'DUOVOCAB_FETCH_LEXEMES',
        fromLanguage: 'en',
        learningLanguage: 'ko',
        userId: '1299751520',
        jwtToken: jwt,
      },
      {
        cookieHeader: '',
        fetchFn: fetchMock,
        sleep: async () => {},
        doc: document,
        pathname: '/learn',
      },
    );

    expect('ok' in response && response.ok).toBe(true);
    if ('ok' in response && response.ok) {
      expect(response.lexemes).toEqual([
        { word: '물', translation: 'water', fromLanguage: 'en', learningLanguage: 'ko' },
      ]);
      expect(response.warning).toMatch(/restore/i);
      expect(response.warning).toContain('en->de');
    }
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('does NOT scrape Korean words from /practice-hub/words DOM when requested course is German (en->de)', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi
      .fn<typeof fetch>()
      // currentCourse is Korean (en->ko), NOT German (en->de)!
      .mockResolvedValueOnce(
        jsonResponse({
          currentCourse: {
            fromLanguage: 'en',
            learningLanguage: 'ko',
            pathSectioned: [
              {
                units: [
                  {
                    levels: [
                      {
                        finishedLevels: 1,
                        finishedSessions: 4,
                        pathLevelMetadata: { skillId: 'korean-skill-1' },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      )
      // POST /courses/de/en/learned-lexemes returns empty (no dead GET 404 fallback)
      .mockResolvedValueOnce(
        jsonResponse({
          learnedLexemes: [],
          pagination: { totalLexemes: 0, nextStartIndex: null },
        }),
      );

    document.body.innerHTML = `
      <main>
        <ul>
          <li class="_2g-qq"><div><h3>하얀색</h3><p>white</p></div></li>
        </ul>
      </main>
    `;

    const response = await handleDuolingoContentMessage(
      {
        type: 'DUOVOCAB_FETCH_LEXEMES',
        fromLanguage: 'en',
        learningLanguage: 'de',
        userId: '1299751520',
        jwtToken: jwt,
      },
      {
        cookieHeader: '',
        fetchFn: fetchMock,
        doc: document,
        pathname: '/practice-hub/words',
      },
    );

    expect('ok' in response && response.ok).toBe(false);
    if ('ok' in response && !response.ok) {
      expect(response.authenticated).toBe(true);
      expect(response.error).toContain('en->de');
      expect(response.error).toContain('en->ko');
    }
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('?fields=id,currentCourseId,courses,currentCourse'),
      expect.anything(),
    );
  });

  it('fails closed and does NOT scrape /practice-hub/words DOM when currentCourse cannot be determined', async () => {
    const jwt = createFakeJwt({ sub: '1299751520' });
    const fetchMock = vi
      .fn<typeof fetch>()
      // user context fails with HTTP 500 -> currentCoursePair is null
      .mockResolvedValueOnce(jsonResponse({ error: 'server error' }, 500))
      // lexemes POST returns empty (no dead GET 404 fallback)
      .mockResolvedValueOnce(jsonResponse({ learnedLexemes: [], pagination: { nextStartIndex: null } }));

    document.body.innerHTML = `
      <main>
        <ul>
          <li class="_2g-qq"><div><h3>하얀색</h3><p>white</p></div></li>
        </ul>
      </main>
    `;

    const response = await handleDuolingoContentMessage(
      {
        type: 'DUOVOCAB_FETCH_LEXEMES',
        fromLanguage: 'en',
        learningLanguage: 'de',
        userId: '1299751520',
        jwtToken: jwt,
      },
      {
        cookieHeader: '',
        fetchFn: fetchMock,
        doc: document,
        pathname: '/practice-hub/words',
      },
    );

    expect(response).toEqual({
      ok: true,
      source: 'api',
      lexemes: [],
    });
  });

  it('returns API error instead of empty DOM success when API returns HTTP 404 and /practice-hub/words DOM yields 0 words', async () => {
    const jwt = createFakeJwt({ sub: '321' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ error: 'not found' }, 404));
    document.body.innerHTML = `<main><div class="loading-or-changed-dom"></div></main>`;

    const response = await handleDuolingoContentMessage(
      { type: 'DUOVOCAB_FETCH_LEXEMES', fromLanguage: 'en', learningLanguage: 'ko' },
      {
        cookieHeader: `jwt_token=${jwt}`,
        fetchFn: fetchMock,
        doc: document,
        pathname: '/practice-hub/words',
      },
    );

    expect(response).toEqual({
      ok: false,
      authenticated: true,
      error: 'Duolingo lexemes request failed with HTTP 404.',
    });
  });

  it('rethrows cancellation instead of falling back to DOM scraping when signal aborts', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            const err = new Error('Operation cancelled.');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true },
        );
      });
    });

    const jwt = createFakeJwt({ sub: '321' });
    document.body.innerHTML = `<main><ul><li><h3>사과</h3><p>apple</p></li></ul></main>`;
    const repo = new DefaultDuolingoRepository({
      fetchFn: fetchMock,
      doc: document,
      locationHref: 'https://www.duolingo.com/practice-hub/words',
      cookiesApi: {
        get: async () => ({ value: jwt }),
      },
    });

    const promise = repo.fetchLearnedLexemes('en', 'ko', {
      signal: controller.signal,
    });
    controller.abort();

    await expect(promise).rejects.toThrow();
  });

  it('still restores original course in finally when signal aborts during inactive course switch', async () => {
    const controller = new AbortController();
    const patchedCourses: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const urlStr = String(url);
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { currentCourseId: string };
        patchedCourses.push(body.currentCourseId);
        return jsonResponse({ currentCourseId: body.currentCourseId });
      }
      if (urlStr.includes('fields=id,currentCourseId,courses,currentCourse')) {
        const isSwitched = patchedCourses.includes('DUOLINGO_KO_EN');
        return jsonResponse({
          id: 1,
          currentCourseId: isSwitched ? 'DUOLINGO_KO_EN' : 'DUOLINGO_ES_EN',
          courses: [
            { id: 'DUOLINGO_ES_EN', title: 'Spanish', fromLanguage: 'en', learningLanguage: 'es' },
            { id: 'DUOLINGO_KO_EN', title: 'Korean', fromLanguage: 'en', learningLanguage: 'ko' },
          ],
          currentCourse: {
            fromLanguage: 'en',
            learningLanguage: isSwitched ? 'ko' : 'es',
            pathSectioned: [],
          },
        });
      }
      if (urlStr.includes('learned-lexemes')) {
        controller.abort();
        const err = new Error('Operation cancelled.');
        err.name = 'AbortError';
        throw err;
      }
      return jsonResponse({});
    });

    await expect(
      fetchCourseLexemesAutoSwitch('1', 'en', 'ko', {
        fetchFn: fetchMock,
        sleep: async () => {},
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    expect(patchedCourses).toEqual(['DUOLINGO_KO_EN', 'DUOLINGO_ES_EN']);
  });
});
