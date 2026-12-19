import {
  doesCoursePairMatch,
  DuolingoAuthError,
  extractJwtFromCookieString,
  extractUserIdFromJwt,
  fetchCourseContextDirect,
  fetchCourseLexemesWithContext,
  fetchUserAndCoursesDirect,
  formatCourseMismatchError,
  scrapePracticeHubDom,
  type DuolingoAuthResponse,
  type DuolingoContentRequest,
  type DuolingoLexemesResponse,
} from '../repositories/duolingo.repo';

export interface ContentHandlerDeps {
  readonly cookieHeader?: string;
  readonly doc?: Document;
  readonly pathname?: string;
  readonly fetchFn?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isDuolingoContentRequest(message: unknown): message is DuolingoContentRequest {
  if (!isRecord(message) || typeof message.type !== 'string') {
    return false;
  }
  if (message.type === 'DUOVOCAB_CHECK_AUTH') {
    return true;
  }
  if (
    message.type === 'DUOVOCAB_FETCH_LEXEMES' &&
    typeof message.fromLanguage === 'string' &&
    typeof message.learningLanguage === 'string'
  ) {
    return true;
  }
  return false;
}

export async function handleDuolingoContentMessage(
  request: DuolingoContentRequest,
  deps: ContentHandlerDeps = {},
): Promise<DuolingoAuthResponse | DuolingoLexemesResponse> {
  const doc = deps.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const cookieHeader = deps.cookieHeader ?? doc?.cookie ?? '';
  const pathname =
    deps.pathname ??
    (typeof window !== 'undefined' && window.location ? window.location.pathname : '');

  const cookieJwtToken = extractJwtFromCookieString(cookieHeader);
  const cookieUserId = cookieJwtToken ? extractUserIdFromJwt(cookieJwtToken) : null;

  if (request.type === 'DUOVOCAB_CHECK_AUTH') {
    if (!cookieUserId || !cookieJwtToken) {
      return {
        authenticated: false,
        reason: 'logged_out',
        message: 'Duolingo jwt_token cookie is missing or expired.',
      };
    }
    return fetchUserAndCoursesDirect(cookieUserId, deps.fetchFn, { jwtToken: cookieJwtToken });
  }

  const forwardedJwt =
    typeof request.jwtToken === 'string' && request.jwtToken.trim().length > 0
      ? request.jwtToken.trim()
      : null;
  const forwardedUserId =
    typeof request.userId === 'string' && request.userId.trim().length > 0
      ? request.userId.trim()
      : forwardedJwt
        ? extractUserIdFromJwt(forwardedJwt)
        : null;

  const jwtToken = cookieJwtToken ?? forwardedJwt;
  const userId = cookieUserId ?? forwardedUserId;

  if (!userId || !jwtToken) {
    return {
      authenticated: false,
      ok: false,
      error: 'Duolingo jwt_token cookie is missing or expired.',
    };
  }

  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  let currentCoursePair: { readonly fromLanguage: string; readonly learningLanguage: string } | null =
    null;

  try {
    const context = await fetchCourseContextDirect(
      userId,
      request.fromLanguage,
      request.learningLanguage,
      {
        fetchFn,
        jwtToken,
      },
    );
    currentCoursePair = context.currentCoursePair;

    const { lexemes } = await fetchCourseLexemesWithContext(
      userId,
      request.fromLanguage,
      request.learningLanguage,
      {
        jwtToken,
        progressedSkills: context.skills,
        fetchFn: deps.fetchFn,
        sleep: deps.sleep,
        random: deps.random,
      },
    );
    if (lexemes.length === 0) {
      if (
        doc &&
        pathname.includes('/practice-hub/words') &&
        doesCoursePairMatch(currentCoursePair, request.fromLanguage, request.learningLanguage)
      ) {
        const scraped = scrapePracticeHubDom(doc, request.fromLanguage, request.learningLanguage);
        if (scraped.length > 0) {
          return {
            ok: true,
            lexemes: scraped,
            source: 'dom',
          };
        }
      }
      if (
        currentCoursePair !== null &&
        !doesCoursePairMatch(currentCoursePair, request.fromLanguage, request.learningLanguage)
      ) {
        return {
          ok: false,
          authenticated: true,
          error: formatCourseMismatchError(
            request.fromLanguage,
            request.learningLanguage,
            currentCoursePair,
          ),
        };
      }
    }
    return {
      ok: true,
      lexemes,
      source: 'api',
    };
  } catch (err) {
    if (err instanceof DuolingoAuthError) {
      return {
        ok: false,
        authenticated: false,
        error: err.message,
      };
    }

    if (
      doc &&
      pathname.includes('/practice-hub/words') &&
      doesCoursePairMatch(currentCoursePair, request.fromLanguage, request.learningLanguage)
    ) {
      const scraped = scrapePracticeHubDom(doc, request.fromLanguage, request.learningLanguage);
      if (scraped.length > 0) {
        return {
          ok: true,
          lexemes: scraped,
          source: 'dom',
        };
      }
    }

    return {
      ok: false,
      authenticated: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface ContentRuntimeGlobalShape {
  readonly browser?: {
    readonly runtime?: {
      readonly onMessage?: {
        addListener(
          listener: (message: unknown) => Promise<unknown> | void,
        ): void;
      };
    };
  };
  readonly chrome?: {
    readonly runtime?: {
      readonly onMessage?: {
        addListener(
          listener: (
            message: unknown,
            sender: unknown,
            sendResponse: (response?: unknown) => void,
          ) => boolean | void,
        ): void;
      };
    };
  };
}

export function registerDuolingoContentListener(deps: ContentHandlerDeps = {}): void {
  const g = globalThis as unknown as ContentRuntimeGlobalShape;

  if (g.browser?.runtime?.onMessage?.addListener) {
    g.browser.runtime.onMessage.addListener((message: unknown) => {
      if (!isDuolingoContentRequest(message)) {
        return undefined;
      }
      return handleDuolingoContentMessage(message, deps);
    });
    return;
  }

  if (g.chrome?.runtime?.onMessage?.addListener) {
    g.chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!isDuolingoContentRequest(message)) {
        return false;
      }
      handleDuolingoContentMessage(message, deps)
        .then((res) => sendResponse(res))
        .catch((err: unknown) => {
          const messageText = err instanceof Error ? err.message : String(err);
          if (message.type === 'DUOVOCAB_CHECK_AUTH') {
            sendResponse({
              authenticated: false,
              reason: 'network_error',
              message: messageText,
            } satisfies DuolingoAuthResponse);
          } else {
            sendResponse({
              ok: false,
              authenticated: true,
              error: messageText,
            } satisfies DuolingoLexemesResponse);
          }
        });
      return true;
    });
  }
}

registerDuolingoContentListener();
