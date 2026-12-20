import { isOperationCancelledError, OperationCancelledError, throwIfOperationCancelled } from '../models/sync';
import { deduplicateLexemes, type DuolingoCourse, type DuolingoLexeme } from '../models/vocab';

export type DuolingoContentRequest =
  | { readonly type: 'DUOVOCAB_CHECK_AUTH' }
  | {
      readonly type: 'DUOVOCAB_FETCH_LEXEMES';
      readonly fromLanguage: string;
      readonly learningLanguage: string;
      readonly userId?: string;
      readonly jwtToken?: string;
    };

export type DuolingoAuthResponse =
  | {
      readonly authenticated: true;
      readonly userId: string;
      readonly username?: string;
      readonly courses: readonly DuolingoCourse[];
    }
  | {
      readonly authenticated: false;
      readonly reason: 'logged_out' | 'network_error';
      readonly message: string;
    };

export type DuolingoLexemesResponse =
  | {
      readonly ok: true;
      readonly lexemes: readonly DuolingoLexeme[];
      readonly source: 'api' | 'dom';
      readonly warning?: string;
    }
  | {
      readonly ok: false;
      readonly authenticated: boolean;
      readonly cancelled?: boolean;
      readonly error: string;
    };

export interface ProgressedSkillPayload {
  readonly finishedLevels: number;
  readonly finishedSessions: number;
  readonly skillId: { readonly id: string };
}

export interface FetchOptions {
  readonly minJitterMs?: number;
  readonly maxJitterMs?: number;
  readonly maxRetries?: number;
  readonly baseBackoffMs?: number;
  readonly timeoutMs?: number;
  readonly jwtToken?: string;
  readonly lastTotalLexemeCount?: number;
  readonly progressedSkills?: readonly ProgressedSkillPayload[];
  readonly signal?: AbortSignal;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly fetchFn?: typeof fetch;
}

export interface DuolingoRepository {
  checkAuthAndCourses(): Promise<DuolingoAuthResponse>;
  fetchLearnedLexemes(
    fromLanguage: string,
    learningLanguage: string,
    opts?: FetchOptions,
  ): Promise<DuolingoLexemesResponse>;
}

export class DuolingoAuthError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'DuolingoAuthError';
    this.status = status;
  }
}

export interface CookiesApiLike {
  get(details: { url: string; name: string }): Promise<{ readonly value?: string } | null | undefined>;
}

export interface TabsApiLike {
  query(queryInfo: { url: string }): Promise<readonly { readonly id?: number; readonly url?: string }[]>;
  sendMessage(tabId: number, message: DuolingoContentRequest): Promise<unknown>;
  create?: (createProperties: { url: string }) => Promise<unknown>;
}

export interface DuolingoRepositoryDeps {
  readonly fetchFn?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly doc?: Document;
  readonly locationHref?: string;
  readonly cookiesApi?: CookiesApiLike;
  readonly tabsApi?: TabsApiLike;
}

const DUOLINGO_ORIGIN = 'https://www.duolingo.com';
const DUOLINGO_TAB_PATTERN = 'https://www.duolingo.com/*';
const PAGE_LIMIT = 50;
const MAX_PAGES_GUARD = 1000;
const DEFAULT_MIN_JITTER_MS = 350;
const DEFAULT_MAX_JITTER_MS = 750;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_BACKOFF_MS = 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Duolingo request timed out after ${effectiveTimeoutMs}ms.`));
  }, effectiveTimeoutMs);

  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new Error(`Duolingo request timed out after ${effectiveTimeoutMs}ms.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function sleepWithSignal(
  ms: number,
  sleep: (ms: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (!signal) {
    await sleep(ms);
    return;
  }
  throwIfOperationCancelled(signal);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      const reason: unknown = signal.reason;
      reject(isOperationCancelledError(reason) ? reason : new OperationCancelledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(
      () => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          resolve();
        }
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(err);
        }
      },
    );
  });
}

function decodeBase64UrlUtf8(segment: string): string | null {
  if (!segment || !/^[A-Za-z0-9_-]+={0,2}$/.test(segment)) {
    return null;
  }

  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const paddingNeeded = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(paddingNeeded);

  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Extracts `jwt_token` from a standard HTTP Cookie / `document.cookie` string.
 */
export function extractJwtFromCookieString(cookieString: string): string | null {
  if (!cookieString) {
    return null;
  }
  const pairs = cookieString.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = pair.slice(0, eqIndex).trim();
    if (name !== 'jwt_token') {
      continue;
    }
    let rawValue = pair.slice(eqIndex + 1).trim();
    if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
      rawValue = rawValue.slice(1, -1);
    }
    if (rawValue.includes('%')) {
      try {
        rawValue = decodeURIComponent(rawValue);
      } catch {
        // Keep raw value if malformed percent-encoding
      }
    }
    return rawValue.length > 0 ? rawValue : null;
  }
  return null;
}

/**
 * Decodes JWT `sub` claim (base64url) from a `jwt_token` cookie value without `eval` or `Buffer`.
 * Returns `null` if the token is malformed, expired, or lacks a valid `sub`.
 */
export function extractUserIdFromJwt(jwtToken: string): string | null {
  const trimmed = jwtToken.trim();
  if (!trimmed) {
    return null;
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }

  const decodedJson = decodeBase64UrlUtf8(parts[1]);
  if (decodedJson === null) {
    return null;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(decodedJson);
  } catch {
    return null;
  }

  if (!isRecord(payload)) {
    return null;
  }

  if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
    if (payload.exp * 1000 <= Date.now()) {
      return null;
    }
  }

  const sub = payload.sub;
  if (typeof sub === 'string') {
    const cleanSub = sub.trim();
    return cleanSub.length > 0 ? cleanSub : null;
  }
  if (typeof sub === 'number' && Number.isFinite(sub)) {
    return String(sub);
  }

  return null;
}

function parseDuolingoCourses(rawCourses: unknown): DuolingoCourse[] | null {
  if (!Array.isArray(rawCourses)) {
    return null;
  }

  const courses: DuolingoCourse[] = [];
  for (const item of rawCourses) {
    if (!isRecord(item)) {
      continue;
    }
    const fromLanguage = typeof item.fromLanguage === 'string' ? item.fromLanguage.trim() : '';
    const learningLanguage =
      typeof item.learningLanguage === 'string' ? item.learningLanguage.trim() : '';
    if (!fromLanguage || !learningLanguage) {
      continue;
    }
    const id =
      typeof item.id === 'string' && item.id.trim().length > 0
        ? item.id.trim()
        : `DUOLINGO_${learningLanguage.toUpperCase()}_${fromLanguage.toUpperCase()}`;
    const title =
      typeof item.title === 'string' && item.title.trim().length > 0
        ? item.title.trim()
        : learningLanguage;
    const xp = typeof item.xp === 'number' && Number.isFinite(item.xp) ? item.xp : undefined;

    courses.push({
      id,
      title,
      fromLanguage,
      learningLanguage,
      ...(xp !== undefined ? { xp } : {}),
    });
  }

  return courses;
}

/**
 * Queries Duolingo user profile and enrolled courses directly using session cookies.
 * Never throws unhandled errors; returns structured `logged_out` or `network_error`.
 */
export async function fetchUserAndCoursesDirect(
  userId: string,
  fetchFn?: typeof fetch,
  opts?: { readonly timeoutMs?: number; readonly signal?: AbortSignal; readonly jwtToken?: string },
): Promise<DuolingoAuthResponse> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) {
    return {
      authenticated: false,
      reason: 'logged_out',
      message: 'Missing Duolingo user ID.',
    };
  }

  const fn = fetchFn ?? globalThis.fetch;
  if (typeof fn !== 'function') {
    return {
      authenticated: false,
      reason: 'network_error',
      message: 'Fetch API is unavailable.',
    };
  }

  const url = `${DUOLINGO_ORIGIN}/2017-06-30/users/${encodeURIComponent(cleanUserId)}?fields=id,username,courses,currentCourseId`;
  const cleanJwt = opts?.jwtToken?.trim();
  const requestInit: RequestInit = cleanJwt
    ? {
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${cleanJwt}`,
        },
      }
    : { credentials: 'include' };

  let response: Response;
  try {
    response = await fetchWithTimeout(
      fn,
      url,
      requestInit,
      opts?.timeoutMs,
      opts?.signal,
    );
  } catch (err) {
    return {
      authenticated: false,
      reason: 'network_error',
      message: err instanceof Error ? err.message : 'Network error contacting Duolingo.',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      authenticated: false,
      reason: 'logged_out',
      message: `Duolingo session is logged out (HTTP ${response.status}).`,
    };
  }

  if (!response.ok) {
    return {
      authenticated: false,
      reason: 'network_error',
      message: `Duolingo user request failed with HTTP ${response.status}.`,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      authenticated: false,
      reason: 'network_error',
      message: 'Invalid JSON received from Duolingo user endpoint.',
    };
  }

  if (!isRecord(body)) {
    return {
      authenticated: false,
      reason: 'network_error',
      message: 'Unexpected Duolingo user response shape.',
    };
  }

  const courses = parseDuolingoCourses(body.courses);
  if (courses === null) {
    return {
      authenticated: false,
      reason: 'network_error',
      message: 'Unexpected Duolingo courses schema.',
    };
  }

  const resolvedId =
    typeof body.id === 'string' && body.id.trim().length > 0
      ? body.id.trim()
      : typeof body.id === 'number' && Number.isFinite(body.id)
        ? String(body.id)
        : cleanUserId;
  const username =
    typeof body.username === 'string' && body.username.trim().length > 0
      ? body.username.trim()
      : undefined;

  return {
    authenticated: true,
    userId: resolvedId,
    ...(username !== undefined ? { username } : {}),
    courses,
  };
}

function computeJitterDelay(minMs: number, maxMs: number, randomFn: () => number): number {
  const low = Math.max(0, Math.min(minMs, maxMs));
  const high = Math.max(low, maxMs);
  const clampedRandom = Math.min(Math.max(randomFn(), 0), 0.999999999999);
  const delay = low + Math.floor(clampedRandom * (high - low + 1));
  return Math.min(high, Math.max(low, delay));
}

function parseNumericRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return Math.round(seconds * 1000);
}

function extractRawLexemesArray(body: Record<string, unknown>): readonly unknown[] | null {
  if (Array.isArray(body.learnedLexemes)) {
    return body.learnedLexemes;
  }
  if (Array.isArray(body.lexemes)) {
    return body.lexemes;
  }
  if (Array.isArray(body.vocab)) {
    return body.vocab;
  }
  return null;
}

function mapRawLexemes(
  raw: unknown,
  fromLanguage: string,
  learningLanguage: string,
): DuolingoLexeme[] {
  if (!isRecord(raw)) {
    return [];
  }

  const word =
    typeof raw.text === 'string'
      ? raw.text
      : typeof raw.word === 'string'
        ? raw.word
        : '';
  if (word.trim().length === 0) {
    return [];
  }

  const lexemeId =
    typeof raw.id === 'string' && raw.id.trim().length > 0
      ? raw.id.trim()
      : typeof raw.lexemeId === 'string' && raw.lexemeId.trim().length > 0
        ? raw.lexemeId.trim()
        : undefined;

  if (Array.isArray(raw.translations)) {
    const cleanedTranslations = raw.translations
      .filter((t): t is string => typeof t === 'string')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    if (cleanedTranslations.length === 0) {
      return [
        {
          ...(lexemeId !== undefined ? { lexemeId } : {}),
          word,
          translation: '',
          fromLanguage,
          learningLanguage,
        },
      ];
    }

    return cleanedTranslations.map((translation) => ({
      ...(lexemeId !== undefined ? { lexemeId } : {}),
      word,
      translation,
      fromLanguage,
      learningLanguage,
    }));
  }

  const translation = typeof raw.translation === 'string' ? raw.translation.trim() : '';
  return [
    {
      ...(lexemeId !== undefined ? { lexemeId } : {}),
      word,
      translation,
      fromLanguage,
      learningLanguage,
    },
  ];
}

function extractSkillIdString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (isRecord(value) && typeof value.id === 'string') {
    const trimmed = value.id.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function toNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function recordProgressedSkill(
  target: Map<string, { finishedLevels: number; finishedSessions: number }>,
  skillId: string | null,
  finishedLevels: number,
  finishedSessions: number,
): void {
  if (!skillId || (finishedLevels <= 0 && finishedSessions <= 0)) {
    return;
  }
  const existing = target.get(skillId);
  if (!existing) {
    target.set(skillId, { finishedLevels, finishedSessions });
    return;
  }
  if (finishedLevels > existing.finishedLevels) {
    existing.finishedLevels = finishedLevels;
  }
  if (finishedSessions > existing.finishedSessions) {
    existing.finishedSessions = finishedSessions;
  }
}

function collectCourseProgressedSkills(
  course: Record<string, unknown>,
  target: Map<string, { finishedLevels: number; finishedSessions: number }>,
): void {
  if (Array.isArray(course.pathSectioned)) {
    for (const section of course.pathSectioned) {
      if (!isRecord(section)) {
        continue;
      }
      const units = Array.isArray(section.units)
        ? section.units
        : Array.isArray(section.levels)
          ? [section]
          : [];
      for (const unit of units) {
        if (!isRecord(unit) || !Array.isArray(unit.levels)) {
          continue;
        }
        for (const level of unit.levels) {
          if (!isRecord(level)) {
            continue;
          }
          const clientData = isRecord(level.pathLevelClientData)
            ? level.pathLevelClientData
            : null;
          const metadata = isRecord(level.pathLevelMetadata) ? level.pathLevelMetadata : null;

          const explicitFinishedLevels = toNonNegativeInt(level.finishedLevels);
          const stateText =
            typeof level.state === 'string'
              ? level.state.trim().toLowerCase()
              : typeof metadata?.nodeState === 'string'
                ? metadata.nodeState.trim().toLowerCase()
                : '';
          const isCompletedState =
            stateText === 'passed' || stateText === 'completed' || stateText === 'finished';
          const finishedLevels =
            explicitFinishedLevels > 0
              ? explicitFinishedLevels
              : isCompletedState
                ? toNonNegativeInt(clientData?.crownLevelIndex ?? metadata?.crownLevelIndex) + 1
                : 0;
          const finishedSessions = toNonNegativeInt(
            level.finishedSessions ?? level.finishedLessons,
          );
          if (finishedLevels <= 0 && finishedSessions <= 0) {
            continue;
          }

          recordProgressedSkill(
            target,
            extractSkillIdString(clientData?.skillId ?? metadata?.skillId),
            finishedLevels,
            finishedSessions,
          );
          if (Array.isArray(clientData?.skillIds)) {
            for (const item of clientData.skillIds) {
              recordProgressedSkill(
                target,
                extractSkillIdString(item),
                finishedLevels,
                finishedSessions,
              );
            }
          }
        }
      }
    }
  }

  if (Array.isArray(course.skills)) {
    for (const skill of course.skills) {
      if (!isRecord(skill)) {
        continue;
      }
      const skillId = extractSkillIdString(skill.skillId ?? skill.id);
      const finishedLevels = toNonNegativeInt(skill.finishedLevels);
      const finishedSessions = toNonNegativeInt(
        skill.finishedSessions ?? skill.finishedLessons,
      );
      recordProgressedSkill(target, skillId, finishedLevels, finishedSessions);
    }
  }
}

/**
 * Extracts `progressedSkills` entries matching the shape sent by Duolingo's `/practice-hub/words`
 * web client (`{ finishedLevels, finishedSessions, skillId: { id } }`).
 */
export function parseProgressedSkills(
  body: unknown,
  fromLanguage: string,
  learningLanguage: string,
): ProgressedSkillPayload[] {
  if (!isRecord(body)) {
    return [];
  }

  const fromNorm = fromLanguage.trim().toLowerCase();
  const learningNorm = learningLanguage.trim().toLowerCase();
  const skills = new Map<string, { finishedLevels: number; finishedSessions: number }>();

  const matchesCourse = (course: Record<string, unknown>): boolean => {
    const courseFrom =
      typeof course.fromLanguage === 'string' ? course.fromLanguage.trim().toLowerCase() : '';
    const courseLearning =
      typeof course.learningLanguage === 'string'
        ? course.learningLanguage.trim().toLowerCase()
        : '';
    if (!courseFrom && !courseLearning) {
      return true;
    }
    return courseFrom === fromNorm && courseLearning === learningNorm;
  };

  if (isRecord(body.currentCourse) && matchesCourse(body.currentCourse)) {
    collectCourseProgressedSkills(body.currentCourse, skills);
  }

  if (Array.isArray(body.courses)) {
    for (const course of body.courses) {
      if (isRecord(course) && matchesCourse(course)) {
        collectCourseProgressedSkills(course, skills);
      }
    }
  }

  const result: ProgressedSkillPayload[] = [];
  for (const [id, counts] of skills.entries()) {
    result.push({
      finishedLevels: counts.finishedLevels,
      finishedSessions: counts.finishedSessions,
      skillId: { id },
    });
  }
  return result;
}

export interface CourseLexemesWithContext {
  readonly lexemes: readonly DuolingoLexeme[];
  readonly currentCoursePair: {
    readonly fromLanguage: string;
    readonly learningLanguage: string;
  } | null;
}

function extractCurrentCoursePair(
  body: unknown,
): { readonly fromLanguage: string; readonly learningLanguage: string } | null {
  if (!isRecord(body)) {
    return null;
  }
  if (isRecord(body.currentCourse)) {
    const fromLanguage =
      typeof body.currentCourse.fromLanguage === 'string'
        ? body.currentCourse.fromLanguage.trim().toLowerCase()
        : '';
    const learningLanguage =
      typeof body.currentCourse.learningLanguage === 'string'
        ? body.currentCourse.learningLanguage.trim().toLowerCase()
        : '';
    if (fromLanguage && learningLanguage) {
      return { fromLanguage, learningLanguage };
    }
  }
  const currentCourseId =
    typeof body.currentCourseId === 'string' ? body.currentCourseId.trim() : '';
  if (currentCourseId && Array.isArray(body.courses)) {
    for (const course of body.courses) {
      if (!isRecord(course)) {
        continue;
      }
      if (typeof course.id === 'string' && course.id.trim() === currentCourseId) {
        const fromLanguage =
          typeof course.fromLanguage === 'string' ? course.fromLanguage.trim().toLowerCase() : '';
        const learningLanguage =
          typeof course.learningLanguage === 'string'
            ? course.learningLanguage.trim().toLowerCase()
            : '';
        if (fromLanguage && learningLanguage) {
          return { fromLanguage, learningLanguage };
        }
      }
    }
  }
  return null;
}

/**
 * Fail-closed course match check: DOM scraping is only permitted when the active
 * Duolingo course pair is positively confirmed to match the requested course.
 */
export function doesCoursePairMatch(
  pair: { readonly fromLanguage: string; readonly learningLanguage: string } | null,
  fromLanguage: string,
  learningLanguage: string,
): boolean {
  if (pair === null) {
    return false;
  }
  return (
    pair.fromLanguage === fromLanguage.trim().toLowerCase() &&
    pair.learningLanguage === learningLanguage.trim().toLowerCase()
  );
}

export function formatCourseMismatchError(
  requestedFrom: string,
  requestedLearning: string,
  activePair: { readonly fromLanguage: string; readonly learningLanguage: string },
): string {
  return `Selected course (${requestedFrom}->${requestedLearning}) does not match your active Duolingo course (${activePair.fromLanguage}->${activePair.learningLanguage}), and Duolingo API returned no words for it. Switch to ${requestedFrom}->${requestedLearning} on duolingo.com and retry.`;
}

export interface CourseContextResult {
  readonly skills: ProgressedSkillPayload[];
  readonly currentCoursePair: {
    readonly fromLanguage: string;
    readonly learningLanguage: string;
  } | null;
  readonly currentCourseId: string | null;
  readonly targetCourseId: string | null;
}

function findCourseIdForPair(
  body: unknown,
  fromLanguage: string,
  learningLanguage: string,
): string | null {
  if (!isRecord(body) || !Array.isArray(body.courses)) {
    return null;
  }
  const fromNorm = fromLanguage.trim().toLowerCase();
  const learningNorm = learningLanguage.trim().toLowerCase();
  for (const course of body.courses) {
    if (!isRecord(course)) {
      continue;
    }
    const courseFrom =
      typeof course.fromLanguage === 'string' ? course.fromLanguage.trim().toLowerCase() : '';
    const courseLearning =
      typeof course.learningLanguage === 'string'
        ? course.learningLanguage.trim().toLowerCase()
        : '';
    if (
      courseFrom === fromNorm &&
      courseLearning === learningNorm &&
      typeof course.id === 'string' &&
      course.id.trim().length > 0
    ) {
      return course.id.trim();
    }
  }
  return null;
}

export async function fetchCourseContextDirect(
  userId: string,
  fromLanguage: string,
  learningLanguage: string,
  opts: {
    readonly fetchFn: typeof fetch;
    readonly jwtToken?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  },
): Promise<CourseContextResult> {
  // Request top-level user course fields without fragile nested `{...}` selectors.
  const url =
    `${DUOLINGO_ORIGIN}/2017-06-30/users/${encodeURIComponent(userId)}` +
    `?fields=id,currentCourseId,courses,currentCourse`;
  const cleanJwt = opts.jwtToken?.trim();
  const init: RequestInit = cleanJwt
    ? {
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${cleanJwt}`,
        },
      }
    : { credentials: 'include' };

  try {
    const response = await fetchWithTimeout(
      opts.fetchFn,
      url,
      init,
      opts.timeoutMs,
      opts.signal,
    );
    if (!response.ok) {
      return { skills: [], currentCoursePair: null, currentCourseId: null, targetCourseId: null };
    }
    const body: unknown = await response.json();
    const currentCourseId =
      isRecord(body) && typeof body.currentCourseId === 'string' && body.currentCourseId.trim()
        ? body.currentCourseId.trim()
        : null;
    return {
      skills: parseProgressedSkills(body, fromLanguage, learningLanguage),
      currentCoursePair: extractCurrentCoursePair(body),
      currentCourseId,
      targetCourseId: findCourseIdForPair(body, fromLanguage, learningLanguage),
    };
  } catch {
    return { skills: [], currentCoursePair: null, currentCourseId: null, targetCourseId: null };
  }
}

const COURSE_RESTORE_RETRY_DELAYS_MS: readonly number[] = [300, 600];
let activeCourseSwitchChain: Promise<unknown> = Promise.resolve();

function enqueueCourseSwitch<T>(fn: () => Promise<T>): Promise<T> {
  const run = activeCourseSwitchChain.then(fn, fn);
  activeCourseSwitchChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function patchActiveCourseDirect(
  userId: string,
  courseId: string,
  opts: {
    readonly fetchFn: typeof fetch;
    readonly jwtToken?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  },
): Promise<void> {
  const url = `${DUOLINGO_ORIGIN}/2017-06-30/users/${encodeURIComponent(userId)}`;
  const cleanJwt = opts.jwtToken?.trim();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (cleanJwt) {
    headers.Authorization = `Bearer ${cleanJwt}`;
  }

  const response = await fetchWithTimeout(
    opts.fetchFn,
    url,
    {
      method: 'PATCH',
      credentials: 'include',
      headers,
      body: JSON.stringify({ currentCourseId: courseId }),
    },
    opts.timeoutMs,
    opts.signal,
  );

  if (response.status === 401 || response.status === 403) {
    throw new DuolingoAuthError(
      response.status,
      `Duolingo session unauthorized while switching course (HTTP ${response.status}).`,
    );
  }
  if (!response.ok) {
    throw new Error(`Failed to switch Duolingo course (HTTP ${response.status}).`);
  }
}

async function restoreActiveCourseWithRetry(
  userId: string,
  originalCourseId: string,
  opts: {
    readonly fetchFn: typeof fetch;
    readonly jwtToken?: string;
    readonly timeoutMs?: number;
    readonly sleep: (ms: number) => Promise<void>;
  },
): Promise<string | null> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= COURSE_RESTORE_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await patchActiveCourseDirect(userId, originalCourseId, {
        fetchFn: opts.fetchFn,
        jwtToken: opts.jwtToken,
        timeoutMs: opts.timeoutMs,
      });
      return null;
    } catch (err) {
      lastError = err;
      const delay = COURSE_RESTORE_RETRY_DELAYS_MS[attempt];
      if (delay !== undefined) {
        await opts.sleep(delay);
      }
    }
  }
  return lastError instanceof Error ? lastError.message : String(lastError);
}

/**
 * Fetches learned lexemes for the selected course. If the course differs from Duolingo's
 * active `currentCourseId` and both course IDs are verified from `courses[]`, automatically
 * switches via PATCH (serialized), reads target `pathSectioned` + `learned-lexemes`, and
 * restores the original course in `finally` with retries and loud warnings on restore failure.
 */
export async function fetchCourseLexemesAutoSwitch(
  userId: string,
  fromLanguage: string,
  learningLanguage: string,
  opts: FetchOptions & {
    readonly context?: CourseContextResult;
    readonly onContext?: (ctx: CourseContextResult) => void;
  } = {},
): Promise<{
  readonly lexemes: readonly DuolingoLexeme[];
  readonly context: CourseContextResult;
  readonly switched: boolean;
  readonly warning?: string;
}> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const context =
    opts.context ??
    (await fetchCourseContextDirect(userId, fromLanguage, learningLanguage, {
      fetchFn,
      jwtToken: opts.jwtToken,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    }));
  opts.onContext?.(context);

  const needsSwitch =
    context.currentCoursePair !== null &&
    !doesCoursePairMatch(context.currentCoursePair, fromLanguage, learningLanguage) &&
    context.currentCourseId !== null &&
    context.targetCourseId !== null &&
    context.targetCourseId !== context.currentCourseId;

  if (!needsSwitch) {
    const result = await fetchCourseLexemesWithContext(userId, fromLanguage, learningLanguage, {
      ...opts,
      progressedSkills: opts.progressedSkills ?? context.skills,
    });
    return {
      lexemes: result.lexemes,
      context,
      switched: false,
    };
  }

  const originalCourseId = context.currentCourseId!;
  const targetCourseId = context.targetCourseId!;
  const originalPair = context.currentCoursePair!;

  return enqueueCourseSwitch(async () => {
    await patchActiveCourseDirect(userId, targetCourseId, {
      fetchFn,
      jwtToken: opts.jwtToken,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });

    let fetchedLexemes: readonly DuolingoLexeme[] | null = null;
    let fetchError: unknown = null;
    let restoreErrorMessage: string | null = null;

    try {
      let switchedContext = await fetchCourseContextDirect(
        userId,
        fromLanguage,
        learningLanguage,
        {
          fetchFn,
          jwtToken: opts.jwtToken,
          timeoutMs: opts.timeoutMs,
          signal: opts.signal,
        },
      );
      if (!doesCoursePairMatch(switchedContext.currentCoursePair, fromLanguage, learningLanguage)) {
        await sleepWithSignal(250, sleep, opts.signal);
        switchedContext = await fetchCourseContextDirect(
          userId,
          fromLanguage,
          learningLanguage,
          {
            fetchFn,
            jwtToken: opts.jwtToken,
            timeoutMs: opts.timeoutMs,
            signal: opts.signal,
          },
        );
      }

      const result = await fetchCourseLexemesWithContext(userId, fromLanguage, learningLanguage, {
        ...opts,
        progressedSkills: switchedContext.skills,
      });
      fetchedLexemes = result.lexemes;
    } catch (err) {
      fetchError = err;
    } finally {
      restoreErrorMessage = await restoreActiveCourseWithRetry(userId, originalCourseId, {
        fetchFn,
        jwtToken: opts.jwtToken,
        timeoutMs: opts.timeoutMs,
        sleep,
      });
    }

    const restoreWarning =
      restoreErrorMessage !== null
        ? `Failed to restore your active Duolingo course back to ${originalPair.fromLanguage}->${originalPair.learningLanguage} (${restoreErrorMessage}). Please switch back on duolingo.com.`
        : undefined;

    if (fetchError !== null) {
      if (restoreWarning !== undefined) {
        const baseMsg = fetchError instanceof Error ? fetchError.message : String(fetchError);
        throw new Error(`${baseMsg} ${restoreWarning}`);
      }
      throw fetchError;
    }

    return {
      lexemes: fetchedLexemes ?? [],
      context,
      switched: true,
      ...(restoreWarning !== undefined ? { warning: restoreWarning } : {}),
    };
  });
}

/**
 * Fetches learned lexemes along with the user's active Duolingo course pair so callers can
 * avoid falling back to a mismatched `/practice-hub/words` tab DOM.
 */
export async function fetchCourseLexemesWithContext(
  userId: string,
  fromLanguage: string,
  learningLanguage: string,
  opts?: FetchOptions,
): Promise<CourseLexemesWithContext> {
  const minJitterMs = opts?.minJitterMs ?? DEFAULT_MIN_JITTER_MS;
  const maxJitterMs = opts?.maxJitterMs ?? DEFAULT_MAX_JITTER_MS;
  const maxRetries = Math.max(0, opts?.maxRetries ?? DEFAULT_MAX_RETRIES);
  const baseBackoffMs = opts?.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const sleep = opts?.sleep ?? defaultSleep;
  const random = opts?.random ?? Math.random;
  const fetchFn = opts?.fetchFn ?? globalThis.fetch;

  if (typeof fetchFn !== 'function') {
    throw new Error('Fetch API is unavailable.');
  }

  const collected: DuolingoLexeme[] = [];
  const cleanJwt = opts?.jwtToken?.trim();
  const lastTotalLexemeCount = opts?.lastTotalLexemeCount ?? 0;
  const context =
    opts?.progressedSkills !== undefined
      ? { skills: [...opts.progressedSkills], currentCoursePair: null }
      : await fetchCourseContextDirect(userId, fromLanguage, learningLanguage, {
          fetchFn,
          jwtToken: cleanJwt,
          timeoutMs: opts?.timeoutMs,
          signal: opts?.signal,
        });
  const progressedSkills = context.skills;

  let offset = 0;
  let method: 'POST' | 'GET' = 'POST';
  let triedGetFallback = false;

  const buildRequestInit = (reqMethod: 'POST' | 'GET'): RequestInit => {
    const headers: Record<string, string> = {};
    if (cleanJwt) {
      headers.Accept = 'application/json';
      headers.Authorization = `Bearer ${cleanJwt}`;
    }
    if (reqMethod === 'POST') {
      headers.Accept = 'application/json';
      headers['Content-Type'] = 'application/json';
      return {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ lastTotalLexemeCount, progressedSkills }),
      };
    }
    return Object.keys(headers).length > 0
      ? { credentials: 'include', headers }
      : { credentials: 'include' };
  };

  for (let page = 0; page < MAX_PAGES_GUARD; page++) {
    const sortBy = method === 'POST' ? 'LEARNED_DATE' : 'ALPHABETICAL';
    // Duolingo's learned-lexemes path orders {learningLanguage}/{fromLanguage} (e.g. /courses/ko/en/learned-lexemes).
    const url =
      `${DUOLINGO_ORIGIN}/2017-06-30/users/${encodeURIComponent(userId)}` +
      `/courses/${encodeURIComponent(learningLanguage)}/${encodeURIComponent(fromLanguage)}` +
      `/learned-lexemes?limit=${PAGE_LIMIT}&startIndex=${offset}&sortBy=${sortBy}`;

    let response: Response | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const candidate = await fetchWithTimeout(
        fetchFn,
        url,
        buildRequestInit(method),
        opts?.timeoutMs,
        opts?.signal,
      );

      if (candidate.status === 405 && method === 'POST') {
        method = 'GET';
        triedGetFallback = true;
        break;
      }

      if (candidate.status === 401 || candidate.status === 403) {
        throw new DuolingoAuthError(
          candidate.status,
          `Duolingo session unauthorized (HTTP ${candidate.status}).`,
        );
      }

      const isRetryable =
        candidate.status === 429 || (candidate.status >= 500 && candidate.status < 600);
      if (isRetryable) {
        if (attempt < maxRetries) {
          const retryAfterMs = parseNumericRetryAfterMs(
            candidate.headers?.get('Retry-After') ?? null,
          );
          const delayMs = retryAfterMs ?? baseBackoffMs * 2 ** attempt;
          await sleepWithSignal(delayMs, sleep, opts?.signal);
          continue;
        }
        throw new Error(
          `Duolingo lexemes request failed with HTTP ${candidate.status} after ${maxRetries} retries.`,
        );
      }

      if (!candidate.ok) {
        throw new Error(`Duolingo lexemes request failed with HTTP ${candidate.status}.`);
      }

      response = candidate;
      break;
    }

    if (!response) {
      if (method === 'GET' && triedGetFallback) {
        page -= 1;
        continue;
      }
      throw new Error('Duolingo lexemes request failed with no response.');
    }

    const body: unknown = await response.json();
    if (!isRecord(body)) {
      throw new Error('Unexpected Duolingo learned-lexemes response schema.');
    }

    const rawList = extractRawLexemesArray(body);
    if (rawList === null) {
      throw new Error('Unexpected Duolingo learned-lexemes response schema.');
    }

    for (const rawItem of rawList) {
      const mapped = mapRawLexemes(rawItem, fromLanguage, learningLanguage);
      for (const item of mapped) {
        collected.push(item);
      }
    }

    let hasMore = false;
    let nextOffset = offset + rawList.length;

    if (isRecord(body.pagination)) {
      const pagination = body.pagination;
      if (pagination.nextStartIndex === null) {
        hasMore = false;
      } else if (
        typeof pagination.nextStartIndex === 'number' &&
        Number.isFinite(pagination.nextStartIndex) &&
        pagination.nextStartIndex > offset
      ) {
        nextOffset = pagination.nextStartIndex;
        hasMore = rawList.length > 0;
      } else if (
        typeof pagination.totalLexemes === 'number' &&
        Number.isFinite(pagination.totalLexemes)
      ) {
        hasMore = rawList.length > 0 && nextOffset < pagination.totalLexemes;
      } else {
        hasMore = rawList.length >= PAGE_LIMIT;
      }
    } else {
      hasMore = rawList.length >= PAGE_LIMIT;
    }

    if (!hasMore) {
      break;
    }

    offset = nextOffset;
    await sleepWithSignal(computeJitterDelay(minJitterMs, maxJitterMs, random), sleep, opts?.signal);
  }

  return {
    lexemes: deduplicateLexemes(collected),
    currentCoursePair: context.currentCoursePair,
  };
}

/**
 * Fetches all learned lexemes for a course via paginated API calls (`limit=50`),
 * with randomized inter-page jitter (`[350, 750]` ms) and exponential backoff on `429`/`5xx`.
 * Throws `DuolingoAuthError` on `401`/`403`.
 */
export async function fetchCourseLexemesDirect(
  userId: string,
  fromLanguage: string,
  learningLanguage: string,
  opts?: FetchOptions,
): Promise<readonly DuolingoLexeme[]> {
  const result = await fetchCourseLexemesWithContext(userId, fromLanguage, learningLanguage, opts);
  return result.lexemes;
}

function readElementText(el: Element | null | undefined): string {
  return el?.textContent?.trim() ?? '';
}

function extractPairFromContainer(container: Element): { word: string; translation: string } | null {
  const attrWord = container.getAttribute('data-word')?.trim() ?? '';
  const attrTranslation = container.getAttribute('data-translation')?.trim() ?? '';
  if (attrWord.length > 0) {
    return { word: attrWord, translation: attrTranslation };
  }

  const wordEl = container.querySelector(
    '[data-test="word-text"], [data-test="lexeme-text"], .word, .vocab-word, h3, strong',
  );
  const translationEl = container.querySelector(
    '[data-test="word-translation"], [data-test="lexeme-translation"], .translation, .vocab-translation, p, small',
  );

  if (wordEl) {
    const word = readElementText(wordEl);
    const translation =
      translationEl && translationEl !== wordEl ? readElementText(translationEl) : '';
    if (word.length > 0) {
      return { word, translation };
    }
  }

  const cells = container.querySelectorAll(':scope > td, :scope > span, :scope > div, :scope > p');
  const texts: string[] = [];
  for (const cell of cells) {
    if (cell.getAttribute('role') === 'button') {
      continue;
    }
    const text = readElementText(cell);
    if (text.length > 0) {
      texts.push(text);
    }
  }
  if (texts.length >= 2 && texts[0]) {
    return { word: texts[0], translation: texts[1] ?? '' };
  }

  return null;
}

/**
 * Scrapes vocabulary items from Duolingo's `/practice-hub/words` DOM as a fallback
 * when the learned-lexemes API schema fails or changes.
 */
export function scrapePracticeHubDom(
  doc: Document,
  fromLanguage: string,
  learningLanguage: string,
): readonly DuolingoLexeme[] {
  const scraped: DuolingoLexeme[] = [];

  const primaryContainers = doc.querySelectorAll(
    '[data-test="word-item"], [data-test="vocab-item"], [data-test="practice-hub-word"], [data-vocab-item], [data-word]',
  );

  const secondaryContainers =
    primaryContainers.length > 0
      ? primaryContainers
      : doc.querySelectorAll(
          '[data-test="words-list"] li, [data-test="vocab-list"] li, main table tbody tr, main ul li, main [role="listitem"]',
        );

  const containers: Element[] =
    secondaryContainers.length > 0
      ? Array.from(secondaryContainers)
      : Array.from(doc.querySelectorAll('ul li')).filter(
          (el) => el.querySelector('h3') !== null && el.querySelector('p') !== null,
        );

  for (const container of containers) {
    const pair = extractPairFromContainer(container);
    if (!pair || pair.word.length === 0) {
      continue;
    }
    scraped.push({
      word: pair.word,
      translation: pair.translation,
      fromLanguage,
      learningLanguage,
    });
  }

  return deduplicateLexemes(scraped);
}

interface WebExtGlobalShape {
  readonly browser?: {
    readonly cookies?: CookiesApiLike;
    readonly tabs?: TabsApiLike;
  };
  readonly chrome?: {
    readonly cookies?: {
      get(
        details: { url: string; name: string },
        cb: (cookie: { value?: string } | null) => void,
      ): void;
    };
    readonly tabs?: {
      query(
        queryInfo: { url: string },
        cb: (tabs: readonly { id?: number; url?: string }[]) => void,
      ): void;
      sendMessage(
        tabId: number,
        message: DuolingoContentRequest,
        cb: (response: unknown) => void,
      ): void;
    };
    readonly runtime?: {
      readonly lastError?: { readonly message?: string };
    };
  };
}

function getDefaultCookiesApi(): CookiesApiLike | null {
  const g = globalThis as unknown as WebExtGlobalShape;
  if (g.browser?.cookies) {
    return g.browser.cookies;
  }
  const chromeCookies = g.chrome?.cookies;
  if (!chromeCookies) {
    return null;
  }
  return {
    get: (details) =>
      new Promise((resolve, reject) => {
        chromeCookies.get(details, (cookie) => {
          const err = g.chrome?.runtime?.lastError;
          if (err) {
            reject(new Error(err.message ?? 'Chrome cookies.get error'));
          } else {
            resolve(cookie);
          }
        });
      }),
  };
}

function getDefaultTabsApi(): TabsApiLike | null {
  const g = globalThis as unknown as WebExtGlobalShape;
  if (g.browser?.tabs) {
    return g.browser.tabs;
  }
  const chromeTabs = g.chrome?.tabs;
  if (!chromeTabs) {
    return null;
  }
  return {
    query: (queryInfo) =>
      new Promise((resolve, reject) => {
        chromeTabs.query(queryInfo, (tabs) => {
          const err = g.chrome?.runtime?.lastError;
          if (err) {
            reject(new Error(err.message ?? 'Chrome tabs.query error'));
          } else {
            resolve(tabs ?? []);
          }
        });
      }),
    sendMessage: (tabId, message) =>
      new Promise((resolve, reject) => {
        chromeTabs.sendMessage(tabId, message, (response) => {
          const err = g.chrome?.runtime?.lastError;
          if (err) {
            reject(new Error(err.message ?? 'Chrome tabs.sendMessage error'));
          } else {
            resolve(response);
          }
        });
      }),
  };
}

function isDuolingoAuthResponse(value: unknown): value is DuolingoAuthResponse {
  return isRecord(value) && typeof value.authenticated === 'boolean';
}

function isDuolingoLexemesResponse(value: unknown): value is DuolingoLexemesResponse {
  return isRecord(value) && typeof value.ok === 'boolean';
}

export class DefaultDuolingoRepository implements DuolingoRepository {
  private readonly deps: DuolingoRepositoryDeps;

  constructor(deps: DuolingoRepositoryDeps = {}) {
    this.deps = deps;
  }

  private getDocument(): Document | null {
    if (this.deps.doc) {
      return this.deps.doc;
    }
    return typeof document !== 'undefined' ? document : null;
  }

  private isPracticeHubWordsPage(): boolean {
    const href =
      this.deps.locationHref ??
      (typeof window !== 'undefined' && window.location ? window.location.href : '');
    return href.includes('/practice-hub/words');
  }

  private async resolveAuthFromCookies(): Promise<{ userId: string; jwtToken: string } | null> {
    const cookiesApi = this.deps.cookiesApi ?? getDefaultCookiesApi();
    if (cookiesApi) {
      try {
        const cookie = await cookiesApi.get({ url: DUOLINGO_ORIGIN, name: 'jwt_token' });
        if (cookie?.value) {
          const userId = extractUserIdFromJwt(cookie.value);
          if (userId) {
            return { userId, jwtToken: cookie.value.trim() };
          }
        }
      } catch {
        // Fall through to document.cookie or active tab messaging
      }
    }

    const doc = this.getDocument();
    if (doc) {
      const jwt = extractJwtFromCookieString(doc.cookie);
      if (jwt) {
        const userId = extractUserIdFromJwt(jwt);
        if (userId) {
          return { userId, jwtToken: jwt };
        }
      }
    }

    return null;
  }

  private async sendMessageToOpenDuolingoTab(
    request: DuolingoContentRequest,
  ): Promise<unknown | null> {
    const tabsApi = this.deps.tabsApi ?? getDefaultTabsApi();
    if (!tabsApi) {
      return null;
    }

    try {
      const tabs = await tabsApi.query({ url: DUOLINGO_TAB_PATTERN });
      const wordsTabs: typeof tabs[number][] = [];
      const otherTabs: typeof tabs[number][] = [];
      for (const tab of tabs) {
        if ((tab.url ?? '').includes('/practice-hub/words')) {
          wordsTabs.push(tab);
        } else {
          otherTabs.push(tab);
        }
      }
      const orderedTabs = [...wordsTabs, ...otherTabs];
      let fallbackResponse: DuolingoLexemesResponse | null = null;

      for (const tab of orderedTabs) {
        if (typeof tab.id !== 'number') {
          continue;
        }
        try {
          const outboundRequest: DuolingoContentRequest =
            request.type === 'DUOVOCAB_FETCH_LEXEMES' &&
            request.jwtToken &&
            !(tab.url ?? '').startsWith(`${DUOLINGO_ORIGIN}/`)
              ? {
                  type: 'DUOVOCAB_FETCH_LEXEMES',
                  fromLanguage: request.fromLanguage,
                  learningLanguage: request.learningLanguage,
                }
              : request;
          const response = await tabsApi.sendMessage(tab.id, outboundRequest);
          if (response === undefined || response === null) {
            continue;
          }
          if (request.type === 'DUOVOCAB_FETCH_LEXEMES') {
            if (!isDuolingoLexemesResponse(response)) {
              continue;
            }
            if (response.ok || !response.authenticated) {
              return response;
            }
            if (fallbackResponse === null) {
              fallbackResponse = response;
            }
            continue;
          }
          return response;
        } catch {
          // Try next open Duolingo tab if this one lacks a content script
        }
      }

      return fallbackResponse;
    } catch {
      return null;
    }
  }

  async checkAuthAndCourses(): Promise<DuolingoAuthResponse> {
    const auth = await this.resolveAuthFromCookies();
    if (auth) {
      return fetchUserAndCoursesDirect(auth.userId, this.deps.fetchFn, {
        jwtToken: auth.jwtToken,
      });
    }

    const tabResponse = await this.sendMessageToOpenDuolingoTab({ type: 'DUOVOCAB_CHECK_AUTH' });
    if (isDuolingoAuthResponse(tabResponse)) {
      return tabResponse;
    }

    return {
      authenticated: false,
      reason: 'logged_out',
      message: 'Please log in to Duolingo in your browser to sync vocabulary.',
    };
  }

  async fetchLearnedLexemes(
    fromLanguage: string,
    learningLanguage: string,
    opts?: FetchOptions,
  ): Promise<DuolingoLexemesResponse> {
    const auth = await this.resolveAuthFromCookies();
    if (auth) {
      throwIfOperationCancelled(opts?.signal);
      // Prefer an open same-origin duolingo.com tab when available so POST requests carry
      // Origin: https://www.duolingo.com (avoiding cross-origin 403 CSRF rejections in SW fetch).
      const canUseTabFirst = !opts?.fetchFn;
      if (canUseTabFirst) {
        const sameOriginTabResponse = await this.sendMessageToOpenDuolingoTab({
          type: 'DUOVOCAB_FETCH_LEXEMES',
          fromLanguage,
          learningLanguage,
          userId: auth.userId,
          jwtToken: auth.jwtToken,
        });
        if (isDuolingoLexemesResponse(sameOriginTabResponse)) {
          if (sameOriginTabResponse.ok) {
            return sameOriginTabResponse;
          }
          if (
            sameOriginTabResponse.authenticated &&
            sameOriginTabResponse.error.includes('does not match your active Duolingo course')
          ) {
            return sameOriginTabResponse;
          }
        }
      }

      const mergedOpts: FetchOptions = {
        ...opts,
        jwtToken: opts?.jwtToken ?? auth.jwtToken,
        fetchFn: opts?.fetchFn ?? this.deps.fetchFn,
        sleep: opts?.sleep ?? this.deps.sleep,
        random: opts?.random ?? this.deps.random,
      };

      let contextPair: { readonly fromLanguage: string; readonly learningLanguage: string } | null =
        null;
      let didSwitch = false;

      try {
        const autoResult = await fetchCourseLexemesAutoSwitch(
          auth.userId,
          fromLanguage,
          learningLanguage,
          {
            ...mergedOpts,
            onContext: (ctx) => {
              contextPair = ctx.currentCoursePair;
            },
          },
        );
        didSwitch = autoResult.switched;
        const { lexemes } = autoResult;

        if (lexemes.length === 0 && !didSwitch) {
          if (doesCoursePairMatch(contextPair, fromLanguage, learningLanguage)) {
            const doc = this.getDocument();
            if (doc && this.isPracticeHubWordsPage()) {
              const scraped = scrapePracticeHubDom(doc, fromLanguage, learningLanguage);
              if (scraped.length > 0) {
                return {
                  ok: true,
                  lexemes: scraped,
                  source: 'dom',
                };
              }
            }
            if (!canUseTabFirst) {
              const tabResponse = await this.sendMessageToOpenDuolingoTab({
                type: 'DUOVOCAB_FETCH_LEXEMES',
                fromLanguage,
                learningLanguage,
                userId: auth.userId,
                jwtToken: auth.jwtToken,
              });
              if (
                isDuolingoLexemesResponse(tabResponse) &&
                tabResponse.ok &&
                tabResponse.lexemes.length > 0
              ) {
                return tabResponse;
              }
            }
          } else if (contextPair !== null) {
            return {
              ok: false,
              authenticated: true,
              error: formatCourseMismatchError(fromLanguage, learningLanguage, contextPair),
            };
          }
        }
        return {
          ok: true,
          lexemes,
          source: 'api',
          ...(autoResult.warning !== undefined ? { warning: autoResult.warning } : {}),
        };
      } catch (err) {
        if (isOperationCancelledError(err) || opts?.signal?.aborted) {
          // Rethrow cancel and preserve real errors (e.g. course restore failure) without DOM fallback
          throw err;
        }
        if (err instanceof DuolingoAuthError) {
          if (!canUseTabFirst && !didSwitch) {
            const tabResponse = await this.sendMessageToOpenDuolingoTab({
              type: 'DUOVOCAB_FETCH_LEXEMES',
              fromLanguage,
              learningLanguage,
              userId: auth.userId,
              jwtToken: auth.jwtToken,
            });
            if (isDuolingoLexemesResponse(tabResponse) && tabResponse.ok) {
              return tabResponse;
            }
          }
          return {
            ok: false,
            authenticated: false,
            error: err.message,
          };
        }

        if (!didSwitch && doesCoursePairMatch(contextPair, fromLanguage, learningLanguage)) {
          const doc = this.getDocument();
          if (doc && this.isPracticeHubWordsPage()) {
            const scraped = scrapePracticeHubDom(doc, fromLanguage, learningLanguage);
            if (scraped.length > 0) {
              return {
                ok: true,
                lexemes: scraped,
                source: 'dom',
              };
            }
          }

          const tabResponse = await this.sendMessageToOpenDuolingoTab({
            type: 'DUOVOCAB_FETCH_LEXEMES',
            fromLanguage,
            learningLanguage,
            userId: auth.userId,
            jwtToken: auth.jwtToken,
          });
          if (isDuolingoLexemesResponse(tabResponse) && (tabResponse.ok || !tabResponse.authenticated)) {
            return tabResponse;
          }
        }

        return {
          ok: false,
          authenticated: true,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const tabResponse = await this.sendMessageToOpenDuolingoTab({
      type: 'DUOVOCAB_FETCH_LEXEMES',
      fromLanguage,
      learningLanguage,
    });
    if (isDuolingoLexemesResponse(tabResponse)) {
      return tabResponse;
    }

    return {
      ok: false,
      authenticated: false,
      error: 'Not logged in to Duolingo.',
    };
  }
}
