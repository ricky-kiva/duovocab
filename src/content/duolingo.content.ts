import {
  DuolingoAuthError,
  extractJwtFromCookieString,
  extractUserIdFromJwt,
  fetchCourseLexemesDirect,
  fetchUserAndCoursesDirect,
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

  const jwtToken = extractJwtFromCookieString(cookieHeader);
  const userId = jwtToken ? extractUserIdFromJwt(jwtToken) : null;

  if (request.type === 'DUOVOCAB_CHECK_AUTH') {
    if (!userId || !jwtToken) {
      return {
        authenticated: false,
        reason: 'logged_out',
        message: 'Duolingo jwt_token cookie is missing or expired.',
      };
    }
    return fetchUserAndCoursesDirect(userId, deps.fetchFn, { jwtToken });
  }

  if (!userId || !jwtToken) {
    return {
      authenticated: false,
      ok: false,
      error: 'Duolingo jwt_token cookie is missing or expired.',
    };
  }

  try {
    const lexemes = await fetchCourseLexemesDirect(
      userId,
      request.fromLanguage,
      request.learningLanguage,
      {
        jwtToken,
        fetchFn: deps.fetchFn,
        sleep: deps.sleep,
        random: deps.random,
      },
    );
    if (lexemes.length === 0 && doc && pathname.includes('/practice-hub/words')) {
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

    if (doc && pathname.includes('/practice-hub/words')) {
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
