import { DEFAULT_GOOGLE_CLIENT_ID } from '../models/settings';
import type { BackgroundGoogleAuthResponse, BackgroundRequest } from '../models/sync';
import {
  DefaultDuolingoRepository,
  DuolingoAuthError,
  type DuolingoAuthResponse,
  type DuolingoLexemesResponse,
  type DuolingoRepository,
} from '../repositories/duolingo.repo';

export type BackgroundResponse =
  | BackgroundGoogleAuthResponse
  | DuolingoAuthResponse
  | DuolingoLexemesResponse;

export interface IdentityApiLike {
  getRedirectURL(path?: string): string;
  launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
}

export interface BackgroundHandlerDeps {
  readonly identityApi?: IdentityApiLike;
  readonly duolingoRepo?: DuolingoRepository;
  readonly now?: () => number;
  readonly defaultClientId?: string;
}

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_TOKEN_EXPIRY_SECONDS = 3600;

const DUOLINGO_DNR_RULE_ID = 1;
const DUOLINGO_DNR_PATCH_RULE_ID = 2;
const DUOLINGO_LEXEMES_URL_FILTER =
  '||www.duolingo.com/2017-06-30/users/*/courses/*/*/learned-lexemes*';
const DUOLINGO_USERS_URL_FILTER = '||www.duolingo.com/2017-06-30/users/*';

interface DeclarativeNetRequestApiLike {
  updateSessionRules(options: {
    readonly removeRuleIds?: readonly number[];
    readonly addRules?: readonly Record<string, unknown>[];
  }): Promise<void> | void;
}

interface BackgroundGlobalShape {
  readonly browser?: {
    readonly declarativeNetRequest?: DeclarativeNetRequestApiLike;
    readonly identity?: {
      getRedirectURL?: (path?: string) => string;
      launchWebAuthFlow?: (details: { url: string; interactive: boolean }) => Promise<string | undefined>;
    };
    readonly runtime?: {
      readonly onMessage?: {
        addListener(listener: (message: unknown) => Promise<unknown> | void): void;
      };
    };
  };
  readonly chrome?: {
    readonly declarativeNetRequest?: {
      updateSessionRules?: (
        options: {
          readonly removeRuleIds?: readonly number[];
          readonly addRules?: readonly Record<string, unknown>[];
        },
        callback?: () => void,
      ) => Promise<void> | void;
    };
    readonly identity?: {
      getRedirectURL?: (path?: string) => string;
      launchWebAuthFlow?: (
        details: { url: string; interactive: boolean },
        callback?: (responseUrl?: string) => void,
      ) => Promise<string | undefined> | void;
    };
    readonly runtime?: {
      readonly lastError?: { readonly message?: string };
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getDefaultIdentityApi(): IdentityApiLike | null {
  const g = globalThis as unknown as BackgroundGlobalShape;
  const browserIdentity = g.browser?.identity;
  if (
    browserIdentity &&
    typeof browserIdentity.getRedirectURL === 'function' &&
    typeof browserIdentity.launchWebAuthFlow === 'function'
  ) {
    return {
      getRedirectURL: (path?: string) => browserIdentity.getRedirectURL!(path),
      launchWebAuthFlow: (details) => browserIdentity.launchWebAuthFlow!(details),
    };
  }

  const chromeIdentity = g.chrome?.identity;
  if (
    chromeIdentity &&
    typeof chromeIdentity.getRedirectURL === 'function' &&
    typeof chromeIdentity.launchWebAuthFlow === 'function'
  ) {
    return {
      getRedirectURL: (path?: string) => chromeIdentity.getRedirectURL!(path),
      launchWebAuthFlow: (details) =>
        new Promise<string | undefined>((resolve, reject) => {
          try {
            let settled = false;
            const settle = (fn: () => void): void => {
              if (!settled) {
                settled = true;
                fn();
              }
            };
            const maybePromise = chromeIdentity.launchWebAuthFlow!(details, (responseUrl?: string) => {
              const err = g.chrome?.runtime?.lastError;
              if (err) {
                settle(() => reject(new Error(err.message ?? 'Google authentication failed.')));
              } else {
                settle(() => resolve(responseUrl));
              }
            });
            if (maybePromise && typeof (maybePromise as Promise<string | undefined>).then === 'function') {
              (maybePromise as Promise<string | undefined>).then(
                (url) => settle(() => resolve(url)),
                (err: unknown) => settle(() => reject(err instanceof Error ? err : new Error(String(err)))),
              );
            }
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        }),
    };
  }

  return null;
}

export function isBackgroundRequest(message: unknown): message is BackgroundRequest {
  if (!isRecord(message) || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
    return true;
  }

  if (
    message.type === 'DUOVOCAB_FETCH_DUOLINGO' &&
    typeof message.fromLanguage === 'string' &&
    typeof message.learningLanguage === 'string'
  ) {
    return true;
  }

  if (
    message.type === 'DUOVOCAB_GOOGLE_AUTH' &&
    typeof message.interactive === 'boolean' &&
    typeof message.clientId === 'string'
  ) {
    return true;
  }

  return false;
}

export function buildGoogleOAuthUrl(params: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly interactive: boolean;
}): string {
  const baseQuery =
    `${GOOGLE_AUTH_ENDPOINT}` +
    `?client_id=${encodeURIComponent(params.clientId)}` +
    `&redirect_uri=${encodeURIComponent(params.redirectUri)}` +
    `&response_type=token` +
    `&scope=${encodeURIComponent(GOOGLE_OAUTH_SCOPES)}`;

  return params.interactive ? `${baseQuery}&prompt=consent` : baseQuery;
}

export function parseGoogleOAuthHashResponse(
  redirectResponseUrl: string,
  nowMs = Date.now(),
): BackgroundGoogleAuthResponse {
  const trimmed = redirectResponseUrl.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Google OAuth flow returned an empty redirect URL.',
    };
  }

  const hashIndex = trimmed.indexOf('#');
  const queryIndex = trimmed.indexOf('?');
  const rawParams =
    hashIndex !== -1
      ? trimmed.slice(hashIndex + 1)
      : queryIndex !== -1
        ? trimmed.slice(queryIndex + 1)
        : '';

  const params = new URLSearchParams(rawParams);
  const oauthError = params.get('error');
  if (oauthError) {
    const description = params.get('error_description');
    return {
      ok: false,
      error: description ? `${oauthError}: ${description}` : oauthError,
    };
  }

  const accessToken = params.get('access_token')?.trim() ?? '';
  if (!accessToken) {
    return {
      ok: false,
      error: 'Google OAuth response did not include an access_token.',
    };
  }

  const expiresInRaw = Number(params.get('expires_in'));
  const expiresInSec =
    Number.isFinite(expiresInRaw) && expiresInRaw > 0 ? expiresInRaw : DEFAULT_TOKEN_EXPIRY_SECONDS;

  return {
    ok: true,
    accessToken,
    expiresAt: nowMs + Math.round(expiresInSec * 1000),
  };
}

async function handleGoogleAuthRequest(
  request: Extract<BackgroundRequest, { readonly type: 'DUOVOCAB_GOOGLE_AUTH' }>,
  deps: BackgroundHandlerDeps,
): Promise<BackgroundGoogleAuthResponse> {
  const fallbackClientId =
    deps.defaultClientId !== undefined ? deps.defaultClientId.trim() : DEFAULT_GOOGLE_CLIENT_ID;
  const effectiveClientId = request.clientId.trim() || fallbackClientId;
  if (!effectiveClientId) {
    return {
      ok: false,
      error: 'Google OAuth Client ID is not configured.',
    };
  }

  const identityApi = deps.identityApi ?? getDefaultIdentityApi();
  if (!identityApi) {
    return {
      ok: false,
      error: 'Browser identity API is unavailable in this environment.',
    };
  }

  let redirectUri: string;
  try {
    redirectUri = identityApi.getRedirectURL();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to resolve extension redirect URI.',
    };
  }

  if (!redirectUri) {
    return {
      ok: false,
      error: 'Extension redirect URI is empty.',
    };
  }

  const authUrl = buildGoogleOAuthUrl({
    clientId: effectiveClientId,
    redirectUri,
    interactive: request.interactive,
  });

  try {
    const responseUrl = await identityApi.launchWebAuthFlow({
      url: authUrl,
      interactive: request.interactive,
    });
    if (!responseUrl) {
      return {
        ok: false,
        error: 'Google OAuth flow was cancelled or returned no response.',
      };
    }
    return parseGoogleOAuthHashResponse(responseUrl, (deps.now ?? Date.now)());
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function ensureDuolingoOriginHeaderRule(): Promise<void> {
  const g = globalThis as unknown as BackgroundGlobalShape;
  const rules = [
    {
      id: DUOLINGO_DNR_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          {
            header: 'Origin',
            operation: 'set',
            value: 'https://www.duolingo.com',
          },
          {
            header: 'Referer',
            operation: 'set',
            value: 'https://www.duolingo.com/practice-hub/words',
          },
        ],
      },
      condition: {
        urlFilter: DUOLINGO_LEXEMES_URL_FILTER,
        requestMethods: ['post'],
        resourceTypes: ['xmlhttprequest'],
      },
    },
    {
      id: DUOLINGO_DNR_PATCH_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          {
            header: 'Origin',
            operation: 'set',
            value: 'https://www.duolingo.com',
          },
          {
            header: 'Referer',
            operation: 'set',
            value: 'https://www.duolingo.com/learn',
          },
        ],
      },
      condition: {
        urlFilter: DUOLINGO_USERS_URL_FILTER,
        requestMethods: ['patch'],
        resourceTypes: ['xmlhttprequest'],
      },
    },
  ];
  const payload = {
    removeRuleIds: [DUOLINGO_DNR_RULE_ID, DUOLINGO_DNR_PATCH_RULE_ID],
    addRules: rules,
  };

  try {
    if (g.browser?.declarativeNetRequest?.updateSessionRules) {
      await g.browser.declarativeNetRequest.updateSessionRules(payload);
      return;
    }
    const chromeUpdate = g.chrome?.declarativeNetRequest?.updateSessionRules;
    if (chromeUpdate) {
      await new Promise<void>((resolve) => {
        try {
          const maybePromise = chromeUpdate(payload, () => resolve());
          if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
            (maybePromise as Promise<void>).then(() => resolve(), () => resolve());
          }
        } catch {
          resolve();
        }
      });
    }
  } catch {
    // Non-fatal in environments without DNR support (e.g. unit tests)
  }
}

export async function handleBackgroundRequest(
  request: BackgroundRequest,
  deps: BackgroundHandlerDeps = {},
): Promise<BackgroundResponse> {
  if (request.type === 'DUOVOCAB_GOOGLE_AUTH') {
    return handleGoogleAuthRequest(request, deps);
  }

  const duolingoRepo = deps.duolingoRepo ?? new DefaultDuolingoRepository();

  if (request.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
    try {
      return await duolingoRepo.checkAuthAndCourses();
    } catch (err) {
      return {
        authenticated: false,
        reason: 'network_error',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  try {
    await ensureDuolingoOriginHeaderRule();
    return await duolingoRepo.fetchLearnedLexemes(
      request.fromLanguage,
      request.learningLanguage,
    );
  } catch (err) {
    return {
      ok: false,
      authenticated: !(err instanceof DuolingoAuthError),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function registerBackgroundMessageListener(deps: BackgroundHandlerDeps = {}): void {
  const g = globalThis as unknown as BackgroundGlobalShape;

  if (g.browser?.runtime?.onMessage?.addListener) {
    g.browser.runtime.onMessage.addListener((message: unknown) => {
      if (!isBackgroundRequest(message)) {
        return undefined;
      }
      return handleBackgroundRequest(message, deps);
    });
    return;
  }

  if (g.chrome?.runtime?.onMessage?.addListener) {
    g.chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!isBackgroundRequest(message)) {
        return false;
      }
      handleBackgroundRequest(message, deps)
        .then((res) => sendResponse(res))
        .catch((err: unknown) => {
          const messageText = err instanceof Error ? err.message : String(err);
          if (message.type === 'DUOVOCAB_GOOGLE_AUTH') {
            sendResponse({ ok: false, error: messageText } satisfies BackgroundGoogleAuthResponse);
          } else if (message.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
            sendResponse({
              authenticated: false,
              reason: 'network_error',
              message: messageText,
            } satisfies DuolingoAuthResponse);
          } else {
            sendResponse({
              ok: false,
              authenticated: false,
              error: messageText,
            } satisfies DuolingoLexemesResponse);
          }
        });
      return true;
    });
  }
}

void ensureDuolingoOriginHeaderRule();
registerBackgroundMessageListener();
