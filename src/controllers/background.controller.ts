import {
  DEFAULT_GOOGLE_CLIENT_ID,
  detectPlatform,
  type ConnectionState,
} from '../models/settings';
import {
  GOOGLE_OAUTH_TAB_OPENED_MESSAGE_TYPE,
  GOOGLE_SESSION_EXPIRED_MESSAGE,
  isOperationCancelledError,
  OperationCancelledError,
  toFriendlyGoogleAuthError,
  type BackgroundCancelJobResponse,
  type BackgroundCancelTarget,
  type BackgroundGoogleAuthResponse,
  type BackgroundJobKind,
  type BackgroundJobResponse,
  type BackgroundJobState,
  type BackgroundJobStateMap,
  type BackgroundJobsStatusResponse,
  type BackgroundRequest,
} from '../models/sync';
import { formatCoursePairLabel, type DuolingoLexeme } from '../models/vocab';
import { DefaultAnkiRepository, type AnkiRepository } from '../repositories/anki.repo';
import {
  DefaultDuolingoRepository,
  DuolingoAuthError,
  type DuolingoAuthResponse,
  type DuolingoLexemesResponse,
  type DuolingoRepository,
} from '../repositories/duolingo.repo';
import {
  DefaultSheetsRepository,
  GoogleAuthError,
  type SheetsRepository,
} from '../repositories/sheets.repo';
import { StorageRepository } from '../repositories/storage.repo';
import { shouldIncludeRomanizationColumn } from '../services/romanize.service';
import {
  parseSpreadsheetRows,
  sanitizeEntries,
  toSheetRows,
} from '../services/spreadsheet.service';
import { SyncService } from '../services/sync.service';

export type BackgroundResponse =
  | BackgroundGoogleAuthResponse
  | DuolingoAuthResponse
  | DuolingoLexemesResponse
  | BackgroundJobResponse
  | BackgroundCancelJobResponse
  | BackgroundJobsStatusResponse;

export interface IdentityApiLike {
  getRedirectURL(path?: string): string;
  launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
}

export interface TabsOAuthTab {
  readonly id?: number;
  readonly url?: string;
}

export interface TabsOAuthChangeInfo {
  readonly url?: string;
  readonly status?: string;
}

export interface TabsOAuthApiLike {
  create(props: { url: string; active?: boolean }): Promise<TabsOAuthTab>;
  remove(tabId: number): Promise<void>;
  addOnUpdatedListener(
    listener: (tabId: number, changeInfo: TabsOAuthChangeInfo, tab: TabsOAuthTab) => void,
  ): void;
  removeOnUpdatedListener(
    listener: (tabId: number, changeInfo: TabsOAuthChangeInfo, tab: TabsOAuthTab) => void,
  ): void;
  addOnRemovedListener(listener: (tabId: number) => void): void;
  removeOnRemovedListener(listener: (tabId: number) => void): void;
}

export interface BackgroundHandlerDeps {
  readonly identityApi?: IdentityApiLike;
  readonly tabsOAuthApi?: TabsOAuthApiLike;
  readonly oauthTabTimeoutMs?: number;
  readonly senderTabId?: number;
  readonly onOAuthTabOpened?: () => void;
  readonly duolingoRepo?: DuolingoRepository;
  readonly storageRepo?: StorageRepository;
  readonly sheetsRepo?: SheetsRepository;
  readonly ankiRepo?: AnkiRepository;
  readonly syncService?: SyncService;
  readonly now?: () => number;
  readonly defaultClientId?: string;
  readonly userAgent?: string;
}

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_TOKEN_EXPIRY_SECONDS = 3600;
const DEFAULT_OAUTH_TAB_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Deterministic Firefox `identity.getRedirectURL()` equivalent for `manifest.json`
 * `browser_specific_settings.gecko.id` (`duovocab@duovocab.ext`).
 * Used only when `browser.identity` is unavailable (e.g. Firefox for Android).
 */
export const FIREFOX_OAUTH_REDIRECT_URI =
  'https://557c32d1290419f2a84605690c463df0af89b537.extensions.allizom.org/';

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

interface BrowserTabsEventLike<T extends (...args: never[]) => void> {
  readonly addListener?: (listener: T) => void;
  readonly removeListener?: (listener: T) => void;
}

interface BrowserTabsLike {
  readonly create?: (props: { url: string; active?: boolean }) => Promise<TabsOAuthTab> | void;
  readonly remove?: (tabId: number) => Promise<void> | void;
  readonly onUpdated?: BrowserTabsEventLike<
    (tabId: number, changeInfo: TabsOAuthChangeInfo, tab: TabsOAuthTab) => void
  >;
  readonly onRemoved?: BrowserTabsEventLike<(tabId: number) => void>;
}

interface BackgroundGlobalShape {
  readonly browser?: {
    readonly declarativeNetRequest?: DeclarativeNetRequestApiLike;
    readonly identity?: {
      getRedirectURL?: (path?: string) => string;
      launchWebAuthFlow?: (details: { url: string; interactive: boolean }) => Promise<string | undefined>;
    };
    readonly tabs?: BrowserTabsLike;
    readonly runtime?: {
      readonly sendMessage?: (message: unknown) => Promise<unknown> | void;
      readonly onMessage?: {
        addListener(listener: (message: unknown, sender?: unknown) => Promise<unknown> | void): void;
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
    readonly tabs?: BrowserTabsLike;
    readonly runtime?: {
      readonly lastError?: { readonly message?: string };
      readonly sendMessage?: (message: unknown) => Promise<unknown> | void;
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

function getDefaultTabsOAuthApi(): TabsOAuthApiLike | null {
  const g = globalThis as unknown as BackgroundGlobalShape;
  const tabs = g.browser?.tabs ?? g.chrome?.tabs;
  if (
    !tabs ||
    typeof tabs.create !== 'function' ||
    typeof tabs.remove !== 'function' ||
    typeof tabs.onUpdated?.addListener !== 'function' ||
    typeof tabs.onUpdated?.removeListener !== 'function' ||
    typeof tabs.onRemoved?.addListener !== 'function' ||
    typeof tabs.onRemoved?.removeListener !== 'function'
  ) {
    return null;
  }

  return {
    create: (props) => Promise.resolve(tabs.create!(props) ?? {}),
    remove: (tabId) => Promise.resolve(tabs.remove!(tabId)),
    addOnUpdatedListener: (listener) => tabs.onUpdated!.addListener!(listener),
    removeOnUpdatedListener: (listener) => tabs.onUpdated!.removeListener!(listener),
    addOnRemovedListener: (listener) => tabs.onRemoved!.addListener!(listener),
    removeOnRemovedListener: (listener) => tabs.onRemoved!.removeListener!(listener),
  };
}

function generateOAuthState(): string {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Secure random generator is unavailable in this environment.');
  }
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function matchesOAuthRedirectUri(candidateUrl: string, expectedRedirectUri: string): boolean {
  try {
    const candidate = new URL(candidateUrl);
    const expected = new URL(expectedRedirectUri);
    return candidate.origin === expected.origin && candidate.pathname === expected.pathname;
  } catch {
    return false;
  }
}

export function extractExtensionSenderTabId(sender: unknown): number | undefined {
  if (!isRecord(sender) || !isRecord(sender.tab)) {
    return undefined;
  }
  const tabId = sender.tab.id;
  if (typeof tabId !== 'number' || !Number.isFinite(tabId)) {
    return undefined;
  }
  const senderUrl =
    typeof sender.url === 'string'
      ? sender.url
      : typeof sender.tab.url === 'string'
        ? sender.tab.url
        : '';
  if (!senderUrl.startsWith('moz-extension://') && !senderUrl.startsWith('chrome-extension://')) {
    return undefined;
  }
  return tabId;
}

function notifyOAuthTabOpened(override?: () => void): void {
  if (override) {
    try {
      override();
    } catch {
      // Non-fatal; caller notification must not abort OAuth flow
    }
    return;
  }
  const g = globalThis as unknown as BackgroundGlobalShape;
  const msg = { type: GOOGLE_OAUTH_TAB_OPENED_MESSAGE_TYPE };
  try {
    const sendFn = g.browser?.runtime?.sendMessage ?? g.chrome?.runtime?.sendMessage;
    const maybePromise = sendFn?.(msg);
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      (maybePromise as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    // Non-fatal when no popup listener is open
  }
}

async function launchTabOAuthFlow(params: {
  readonly tabsApi: TabsOAuthApiLike;
  readonly authUrl: string;
  readonly redirectUri: string;
  readonly timeoutMs: number;
  readonly senderTabId?: number;
  readonly onOAuthTabOpened?: () => void;
}): Promise<string | undefined> {
  const { tabsApi, authUrl, redirectUri, timeoutMs, senderTabId, onOAuthTabOpened } = params;

  return new Promise<string | undefined>((resolve, reject) => {
    let targetTabId: number | null = null;
    let settled = false;
    const earlyRedirects = new Map<number, string>();
    const earlyRemoved = new Set<number>();

    const cleanup = (): void => {
      clearTimeout(timeoutId);
      tabsApi.removeOnUpdatedListener(onUpdated);
      tabsApi.removeOnRemovedListener(onRemoved);
      earlyRedirects.clear();
      earlyRemoved.clear();
    };

    const closeTabBestEffort = (tabId: number | null): void => {
      if (tabId === null) {
        return;
      }
      void tabsApi.remove(tabId).catch(() => undefined);
    };

    const settleResolve = (value: string | undefined, shouldCloseTab: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      const tabToClose = targetTabId;
      cleanup();
      if (shouldCloseTab) {
        closeTabBestEffort(tabToClose);
      }
      resolve(value);
    };

    const settleReject = (err: Error, shouldCloseTab: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      const tabToClose = targetTabId;
      cleanup();
      if (shouldCloseTab) {
        closeTabBestEffort(tabToClose);
      }
      reject(err);
    };

    const onUpdated = (tabId: number, changeInfo: TabsOAuthChangeInfo, tab: TabsOAuthTab): void => {
      const candidateUrl = changeInfo.url ?? tab.url;
      if (!candidateUrl || !matchesOAuthRedirectUri(candidateUrl, redirectUri)) {
        return;
      }
      if (targetTabId === null) {
        earlyRedirects.set(tabId, candidateUrl);
        return;
      }
      if (tabId === targetTabId) {
        settleResolve(candidateUrl, true);
      }
    };

    const onRemoved = (tabId: number): void => {
      if (targetTabId === null) {
        earlyRemoved.add(tabId);
        return;
      }
      if (tabId === targetTabId) {
        settleResolve(undefined, false);
      }
    };

    const timeoutId = setTimeout(() => {
      settleReject(new Error('Google OAuth sign-in timed out. Please try again.'), true);
    }, timeoutMs);

    tabsApi.addOnUpdatedListener(onUpdated);
    tabsApi.addOnRemovedListener(onRemoved);

    tabsApi.create({ url: authUrl, active: true }).then(
      (created) => {
        if (settled) {
          return;
        }
        if (typeof created.id !== 'number') {
          settleReject(new Error('Failed to open Google sign-in tab.'), false);
          return;
        }
        targetTabId = created.id;
        notifyOAuthTabOpened(onOAuthTabOpened);
        if (typeof senderTabId === 'number' && senderTabId !== targetTabId) {
          closeTabBestEffort(senderTabId);
        }
        const earlyUrl = earlyRedirects.get(targetTabId);
        if (earlyUrl) {
          settleResolve(earlyUrl, true);
          return;
        }
        if (created.url && matchesOAuthRedirectUri(created.url, redirectUri)) {
          settleResolve(created.url, true);
          return;
        }
        if (earlyRemoved.has(targetTabId)) {
          settleResolve(undefined, false);
          return;
        }
        earlyRedirects.clear();
        earlyRemoved.clear();
      },
      (err: unknown) => {
        settleReject(
          err instanceof Error ? err : new Error('Failed to open Google sign-in tab.'),
          false,
        );
      },
    );
  });
}

const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const activeBackgroundJobs = new Map<BackgroundJobKind, Promise<BackgroundJobResponse>>();
const activeJobControllers = new Map<BackgroundJobKind, AbortController>();
const activeDuolingoFetchControllers = new Set<AbortController>();

const VALID_CANCEL_TARGETS = new Set<string>([
  'sync',
  'sanitize',
  'connect_google',
  'connect_anki',
  'duolingo_fetch',
]);

function cancelActiveTargets(kind?: BackgroundCancelTarget): boolean {
  let cancelled = false;
  if (kind === undefined || kind === 'duolingo_fetch') {
    for (const controller of activeDuolingoFetchControllers) {
      if (!controller.signal.aborted) {
        controller.abort(new OperationCancelledError());
        cancelled = true;
      }
    }
  }
  if (kind === 'duolingo_fetch') {
    return cancelled;
  }
  if (kind !== undefined) {
    const controller = activeJobControllers.get(kind);
    if (controller && !controller.signal.aborted) {
      controller.abort(new OperationCancelledError());
      cancelled = true;
    }
    return cancelled;
  }
  for (const controller of activeJobControllers.values()) {
    if (!controller.signal.aborted) {
      controller.abort(new OperationCancelledError());
      cancelled = true;
    }
  }
  return cancelled;
}

export function isBackgroundRequest(message: unknown): message is BackgroundRequest {
  if (!isRecord(message) || typeof message.type !== 'string') {
    return false;
  }

  if (
    message.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH' ||
    message.type === 'DUOVOCAB_CONNECT_ANKI' ||
    message.type === 'DUOVOCAB_GET_ACTIVE_JOBS'
  ) {
    return true;
  }

  if (
    message.type === 'DUOVOCAB_CANCEL_JOB' &&
    (message.kind === undefined ||
      (typeof message.kind === 'string' && VALID_CANCEL_TARGETS.has(message.kind)))
  ) {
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

  if (
    (message.type === 'DUOVOCAB_RUN_SYNC' || message.type === 'DUOVOCAB_RUN_SANITIZE') &&
    typeof message.courseKey === 'string'
  ) {
    return true;
  }

  if (
    message.type === 'DUOVOCAB_CONNECT_GOOGLE' &&
    typeof message.clientId === 'string' &&
    typeof message.courseKey === 'string'
  ) {
    return true;
  }

  return false;
}

export function buildGoogleOAuthUrl(params: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly interactive: boolean;
  readonly state?: string;
}): string {
  const baseQuery =
    `${GOOGLE_AUTH_ENDPOINT}` +
    `?client_id=${encodeURIComponent(params.clientId)}` +
    `&redirect_uri=${encodeURIComponent(params.redirectUri)}` +
    `&response_type=token` +
    `&scope=${encodeURIComponent(GOOGLE_OAUTH_SCOPES)}` +
    (params.state ? `&state=${encodeURIComponent(params.state)}` : '');

  return params.interactive ? `${baseQuery}&prompt=consent` : baseQuery;
}

export function parseGoogleOAuthHashResponse(
  redirectResponseUrl: string,
  nowMs = Date.now(),
  expectedState?: string,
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
  if (expectedState !== undefined) {
    const returnedState = params.get('state') ?? '';
    if (!returnedState || !constantTimeEqual(returnedState, expectedState)) {
      return {
        ok: false,
        error: 'Google OAuth state mismatch. Please try connecting again.',
      };
    }
  }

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
    const tabsApi = deps.tabsOAuthApi ?? getDefaultTabsOAuthApi();
    if (!tabsApi) {
      return {
        ok: false,
        error: 'Browser identity API is unavailable in this environment.',
      };
    }

    if (!request.interactive) {
      return {
        ok: false,
        error: GOOGLE_SESSION_EXPIRED_MESSAGE,
      };
    }

    let state: string;
    try {
      state = generateOAuthState();
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Secure random generator is unavailable.',
      };
    }

    const authUrl = buildGoogleOAuthUrl({
      clientId: effectiveClientId,
      redirectUri: FIREFOX_OAUTH_REDIRECT_URI,
      interactive: true,
      state,
    });

    try {
      const responseUrl = await launchTabOAuthFlow({
        tabsApi,
        authUrl,
        redirectUri: FIREFOX_OAUTH_REDIRECT_URI,
        timeoutMs: deps.oauthTabTimeoutMs ?? DEFAULT_OAUTH_TAB_TIMEOUT_MS,
        ...(deps.senderTabId !== undefined ? { senderTabId: deps.senderTabId } : {}),
        ...(deps.onOAuthTabOpened !== undefined ? { onOAuthTabOpened: deps.onOAuthTabOpened } : {}),
      });
      if (!responseUrl) {
        return {
          ok: false,
          error: 'Google OAuth flow was cancelled or returned no response.',
        };
      }
      const parsed = parseGoogleOAuthHashResponse(
        responseUrl,
        (deps.now ?? Date.now)(),
        state,
      );
      if (!parsed.ok) {
        return {
          ok: false,
          error: toFriendlyGoogleAuthError(parsed.error),
        };
      }
      return parsed;
    } catch (err) {
      return {
        ok: false,
        error: toFriendlyGoogleAuthError(err),
      };
    }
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
        error: request.interactive
          ? 'Google OAuth flow was cancelled or returned no response.'
          : GOOGLE_SESSION_EXPIRED_MESSAGE,
      };
    }
    const parsed = parseGoogleOAuthHashResponse(responseUrl, (deps.now ?? Date.now)());
    if (!parsed.ok) {
      return {
        ok: false,
        error: toFriendlyGoogleAuthError(parsed.error),
      };
    }
    return parsed;
  } catch (err) {
    return {
      ok: false,
      error: toFriendlyGoogleAuthError(err),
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

async function ensureFreshGoogleConnectionInBackground(
  connections: ConnectionState,
  storageRepo: StorageRepository,
  deps: BackgroundHandlerDeps,
): Promise<ConnectionState> {
  if (!connections.googleSheetsConnected) {
    return connections;
  }
  const now = (deps.now ?? Date.now)();
  const expiresAt = connections.googleTokenExpiresAt;
  const isExpired =
    !connections.googleAccessToken ||
    (typeof expiresAt === 'number' && expiresAt - TOKEN_EXPIRY_BUFFER_MS <= now);
  if (!isExpired) {
    return connections;
  }

  const refreshRes = await handleGoogleAuthRequest(
    {
      type: 'DUOVOCAB_GOOGLE_AUTH',
      interactive: false,
      clientId: deps.defaultClientId ?? DEFAULT_GOOGLE_CLIENT_ID,
    },
    deps,
  );
  if (refreshRes.ok) {
    return storageRepo.saveConnectionState({
      googleSheetsConnected: true,
      googleAccessToken: refreshRes.accessToken,
      googleTokenExpiresAt: refreshRes.expiresAt,
    });
  }

  await storageRepo.clearGoogleTokenOnly();
  throw new GoogleAuthError(401, toFriendlyGoogleAuthError(refreshRes.error, GOOGLE_SESSION_EXPIRED_MESSAGE));
}

async function fetchDuolingoLexemesInBackground(
  fromLanguage: string | undefined,
  learningLanguage: string | undefined,
  duolingoRepo: DuolingoRepository,
  signal?: AbortSignal,
): Promise<{
  readonly lexemes: readonly DuolingoLexeme[];
  readonly duolingoCheckSkipped: boolean;
  readonly skipReason?: string;
  readonly warning?: string;
}> {
  if (!fromLanguage || !learningLanguage) {
    return { lexemes: [], duolingoCheckSkipped: true };
  }
  try {
    await ensureDuolingoOriginHeaderRule();
    const res = await duolingoRepo.fetchLearnedLexemes(
      fromLanguage,
      learningLanguage,
      signal ? { signal } : undefined,
    );
    if (res.ok) {
      return {
        lexemes: res.lexemes,
        duolingoCheckSkipped: false,
        ...(res.warning !== undefined ? { warning: res.warning } : {}),
      };
    }
    if (res.cancelled) {
      throw new OperationCancelledError();
    }
    if (!res.authenticated) {
      return {
        lexemes: [],
        duolingoCheckSkipped: true,
        ...(res.error ? { skipReason: res.error } : {}),
      };
    }
    throw new Error(res.error || 'Failed to fetch Duolingo learned vocabulary.');
  } catch (err) {
    if (isOperationCancelledError(err)) {
      throw err;
    }
    if (err instanceof DuolingoAuthError) {
      return {
        lexemes: [],
        duolingoCheckSkipped: true,
        skipReason: err.message,
      };
    }
    throw err;
  }
}

async function runTrackedBackgroundJob(
  kind: BackgroundJobKind,
  courseKey: string | undefined,
  storageRepo: StorageRepository,
  nowFn: () => number,
  executor: (signal: AbortSignal) => Promise<Omit<BackgroundJobState, 'kind' | 'startedAt' | 'finishedAt'>>,
): Promise<BackgroundJobResponse> {
  const existing = activeBackgroundJobs.get(kind);
  if (existing) {
    return existing;
  }

  const abortController = new AbortController();
  activeJobControllers.set(kind, abortController);

  const startedAt = nowFn();
  const runningState: BackgroundJobState = {
    kind,
    status: 'running',
    startedAt,
    ...(courseKey !== undefined ? { courseKey } : {}),
  };

  const jobPromise = (async (): Promise<BackgroundJobResponse> => {
    try {
      await storageRepo.saveBackgroundJob(runningState);
    } catch {
      // Non-fatal; proceed with job execution even if status write fails
    }

    try {
      const outcome = await executor(abortController.signal);
      const finishedState: BackgroundJobState = {
        kind,
        startedAt,
        finishedAt: nowFn(),
        ...(courseKey !== undefined ? { courseKey } : {}),
        ...outcome,
      };
      try {
        await storageRepo.saveBackgroundJob(finishedState);
      } catch {
        // Non-fatal
      }
      return {
        ok: finishedState.status === 'succeeded',
        ...(finishedState.status === 'cancelled' ? { cancelled: true } : {}),
        job: finishedState,
        ...(finishedState.error !== undefined ? { error: finishedState.error } : {}),
      };
    } catch (err) {
      if (isOperationCancelledError(err)) {
        const cancelledState: BackgroundJobState = {
          kind,
          status: 'cancelled',
          startedAt,
          finishedAt: nowFn(),
          ...(courseKey !== undefined ? { courseKey } : {}),
        };
        try {
          await storageRepo.saveBackgroundJob(cancelledState);
        } catch {
          // Non-fatal
        }
        return {
          ok: false,
          cancelled: true,
          job: cancelledState,
        };
      }
      const errorText =
        err instanceof GoogleAuthError
          ? toFriendlyGoogleAuthError(err, GOOGLE_SESSION_EXPIRED_MESSAGE)
          : err instanceof Error
            ? err.message
            : String(err);
      const failedState: BackgroundJobState = {
        kind,
        status: 'failed',
        startedAt,
        finishedAt: nowFn(),
        ...(courseKey !== undefined ? { courseKey } : {}),
        error: errorText,
      };
      try {
        await storageRepo.saveBackgroundJob(failedState);
      } catch {
        // Non-fatal
      }
      return {
        ok: false,
        job: failedState,
        error: errorText,
      };
    } finally {
      activeBackgroundJobs.delete(kind);
      if (activeJobControllers.get(kind) === abortController) {
        activeJobControllers.delete(kind);
      }
    }
  })();

  activeBackgroundJobs.set(kind, jobPromise);
  return jobPromise;
}

export async function handleBackgroundRequest(
  request: BackgroundRequest,
  deps: BackgroundHandlerDeps = {},
): Promise<BackgroundResponse> {
  if (request.type === 'DUOVOCAB_GOOGLE_AUTH') {
    return handleGoogleAuthRequest(request, deps);
  }

  const nowFn = deps.now ?? Date.now;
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

  if (request.type === 'DUOVOCAB_CANCEL_JOB') {
    const cancelled = cancelActiveTargets(request.kind);
    return { ok: true, cancelled };
  }

  if (request.type === 'DUOVOCAB_FETCH_DUOLINGO') {
    const fetchController = new AbortController();
    activeDuolingoFetchControllers.add(fetchController);
    try {
      await ensureDuolingoOriginHeaderRule();
      return await duolingoRepo.fetchLearnedLexemes(
        request.fromLanguage,
        request.learningLanguage,
        { signal: fetchController.signal },
      );
    } catch (err) {
      if (isOperationCancelledError(err)) {
        return {
          ok: false,
          authenticated: true,
          cancelled: true,
          error: '',
        };
      }
      return {
        ok: false,
        authenticated: !(err instanceof DuolingoAuthError),
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      activeDuolingoFetchControllers.delete(fetchController);
    }
  }

  const storageRepo = deps.storageRepo ?? new StorageRepository();
  const sheetsRepo = deps.sheetsRepo ?? new DefaultSheetsRepository();
  const ankiRepo = deps.ankiRepo ?? new DefaultAnkiRepository();

  if (request.type === 'DUOVOCAB_GET_ACTIVE_JOBS') {
    let jobs: BackgroundJobStateMap = {};
    try {
      jobs = await storageRepo.getBackgroundJobs();
    } catch {
      jobs = {};
    }
    const merged: Partial<Record<BackgroundJobKind, BackgroundJobState>> = { ...jobs };
    for (const [kind] of activeBackgroundJobs.entries()) {
      const existing = merged[kind];
      if (!existing || existing.status !== 'running') {
        merged[kind] = {
          kind,
          status: 'running',
          startedAt: existing?.startedAt ?? nowFn(),
          ...(existing?.courseKey !== undefined ? { courseKey: existing.courseKey } : {}),
        };
      }
    }
    return { ok: true, jobs: merged };
  }

  if (request.type === 'DUOVOCAB_CONNECT_GOOGLE') {
    return runTrackedBackgroundJob('connect_google', request.courseKey, storageRepo, nowFn, async () => {
      const authRes = await handleGoogleAuthRequest(
        {
          type: 'DUOVOCAB_GOOGLE_AUTH',
          interactive: true,
          clientId: request.clientId,
        },
        deps,
      );
      if (!authRes.ok) {
        return {
          status: 'failed',
          error: toFriendlyGoogleAuthError(authRes.error),
        };
      }
      const meta = await sheetsRepo.ensureDuovocabSpreadsheet(
        authRes.accessToken,
        request.courseKey,
      );
      const currentConnections = await storageRepo.getConnectionState();
      await storageRepo.saveConnectionState({
        googleSheetsConnected: true,
        googleAccessToken: authRes.accessToken,
        googleTokenExpiresAt: authRes.expiresAt,
        googleSpreadsheetId: meta.spreadsheetId,
        googleSpreadsheetUrl: meta.spreadsheetUrl,
        googleSheetTabs: {
          ...(currentConnections.googleSheetTabs ?? {}),
          [request.courseKey]: meta.sheetId,
        },
      });
      return {
        status: 'succeeded',
        message: 'Google Sheets connected.',
      };
    });
  }

  if (request.type === 'DUOVOCAB_CONNECT_ANKI') {
    return runTrackedBackgroundJob('connect_anki', undefined, storageRepo, nowFn, async () => {
      const connections = await storageRepo.getConnectionState();
      const platform = detectPlatform(deps.userAgent);
      if (platform.isFirefoxMobile && !platform.isIos) {
        if (connections.ankiConnectConnected) {
          await storageRepo.saveConnectionState({ ankiConnectConnected: false });
        }
        return {
          status: 'failed',
          error: 'Automatic Anki sync is not available on Firefox Mobile. Export as APKG instead.',
        };
      }
      const version = await ankiRepo.checkConnection(connections.ankiConnectUrl);
      if (version !== null) {
        await storageRepo.saveConnectionState({ ankiConnectConnected: true });
        return {
          status: 'succeeded',
          ankiVersion: version,
          message: `Connected to AnkiConnect (v${version}).`,
        };
      }
      if (connections.ankiConnectConnected) {
        await storageRepo.saveConnectionState({ ankiConnectConnected: false });
      }
      return {
        status: 'failed',
        error: `Could not reach AnkiConnect at ${connections.ankiConnectUrl}.`,
      };
    });
  }

  if (request.type === 'DUOVOCAB_RUN_SYNC') {
    return runTrackedBackgroundJob('sync', request.courseKey, storageRepo, nowFn, async (signal) => {
      const settings = await storageRepo.getSettings();
      let connections = await storageRepo.getConnectionState();
      const platform = detectPlatform(deps.userAgent);
      const isFirefoxAndroid = platform.isFirefoxMobile && !platform.isIos;
      const ankiEnabled = !isFirefoxAndroid && connections.ankiConnectConnected;
      if (!connections.googleSheetsConnected && !ankiEnabled) {
        return {
          status: 'failed',
          error: isFirefoxAndroid
            ? 'Connect Google Sheets before syncing.'
            : 'Connect Google Sheets or AnkiConnect before syncing.',
        };
      }
      connections = await ensureFreshGoogleConnectionInBackground(connections, storageRepo, deps);
      const effectiveConnections =
        ankiEnabled === connections.ankiConnectConnected
          ? connections
          : { ...connections, ankiConnectConnected: false };
      const fromLanguage = request.fromLanguage ?? settings.selectedFromLanguage;
      const learningLanguage = request.learningLanguage ?? settings.selectedLearningLanguage ?? '';
      const { lexemes, duolingoCheckSkipped, skipReason, warning: fetchWarning } =
        await fetchDuolingoLexemesInBackground(fromLanguage, learningLanguage, duolingoRepo, signal);

      const syncService =
        deps.syncService ?? new SyncService({ storageRepo, sheetsRepo, ankiRepo });
      const result = await syncService.sync({
        courseKey: request.courseKey,
        learningLanguage,
        duolingoLexemes: lexemes,
        settings,
        connections: effectiveConnections,
        duolingoCheckSkipped,
        ...(skipReason ? { duolingoSkipReason: skipReason } : {}),
        signal,
      });

      const parts: string[] = [];
      if (result.sheetSynced) {
        parts.push('Google Sheets updated');
      }
      if (result.ankiSynced) {
        parts.push(
          `Anki: ${result.addedCount} added, ${result.updatedCount} updated, ${result.unchangedCount} unchanged`,
        );
      }
      const message = parts.length > 0 ? `${parts.join(' · ')}.` : 'Sync completed.';
      const warnings = fetchWarning ? [fetchWarning, ...result.warnings] : result.warnings;
      return {
        status: 'succeeded',
        message,
        warnings,
        syncResult: result,
      };
    });
  }

  // DUOVOCAB_RUN_SANITIZE
  return runTrackedBackgroundJob('sanitize', request.courseKey, storageRepo, nowFn, async () => {
    const settings = await storageRepo.getSettings();
    let connections = await storageRepo.getConnectionState();
    if (!connections.googleSheetsConnected) {
      return {
        status: 'failed',
        error: 'Google Sheets is not connected.',
      };
    }
    connections = await ensureFreshGoogleConnectionInBackground(connections, storageRepo, deps);
    const accessToken = connections.googleAccessToken ?? '';
    const meta = connections.googleSpreadsheetId
      ? await sheetsRepo.ensureCourseSheetTab(
          accessToken,
          connections.googleSpreadsheetId,
          connections.googleSpreadsheetUrl ?? '',
          request.courseKey,
        )
      : await sheetsRepo.ensureDuovocabSpreadsheet(accessToken, request.courseKey);

    if (
      connections.googleSpreadsheetId !== meta.spreadsheetId ||
      connections.googleSheetTabs?.[request.courseKey] !== meta.sheetId
    ) {
      await storageRepo.saveConnectionState({
        googleSpreadsheetId: meta.spreadsheetId,
        googleSpreadsheetUrl: meta.spreadsheetUrl,
        googleSheetTabs: {
          ...(connections.googleSheetTabs ?? {}),
          [request.courseKey]: meta.sheetId,
        },
      });
    }

    const fromLanguage = request.fromLanguage ?? settings.selectedFromLanguage;
    const learningLanguage = request.learningLanguage ?? settings.selectedLearningLanguage;
    const cache = await storageRepo.getCourseSyncCache(request.courseKey);
    const { rows } = await sheetsRepo.readAllRows(accessToken, meta.spreadsheetId, meta.sheetTitle);
    const baseEntries = parseSpreadsheetRows(rows, {
      learningLanguage,
      customRomanizedKeys: new Set(cache.customRomanizedKeys ?? []),
    });

    const { lexemes, duolingoCheckSkipped } = await fetchDuolingoLexemesInBackground(
      fromLanguage,
      learningLanguage,
      duolingoRepo,
    );
    const sanitizeResult = sanitizeEntries(
      baseEntries,
      duolingoCheckSkipped ? null : lexemes,
      settings,
      learningLanguage,
    );
    const includeRomanizationColumn = shouldIncludeRomanizationColumn(
      learningLanguage,
      settings.disableRomanization,
    );
    await sheetsRepo.writeSanitizedSheet(
      accessToken,
      meta,
      toSheetRows(sanitizeResult.entries),
      { includeRomanizationColumn },
    );

    const warnings: string[] = [];
    if (sanitizeResult.warning !== undefined) {
      warnings.push(sanitizeResult.warning);
    }
    let removedSheetTitles: readonly string[] = [];
    if (typeof sheetsRepo.cleanupDuovocabSheets === 'function') {
      try {
        const courseLabel =
          fromLanguage && learningLanguage
            ? formatCoursePairLabel(fromLanguage, learningLanguage)
            : meta.sheetTitle;
        const keepSet = new Set<string>([meta.sheetTitle, courseLabel]);
        for (const trackedKey of Object.keys(connections.googleSheetTabs ?? {})) {
          const trimmedKey = trackedKey.trim();
          if (!trimmedKey) {
            continue;
          }
          keepSet.add(trimmedKey);
          const pairMatch = /^([a-z]{2,3})\s*(?:->|→)\s*([a-z]{2,3})$/i.exec(trimmedKey);
          if (pairMatch && pairMatch[1] && pairMatch[2]) {
            keepSet.add(formatCoursePairLabel(pairMatch[1], pairMatch[2]));
          }
        }
        removedSheetTitles = await sheetsRepo.cleanupDuovocabSheets(
          accessToken,
          meta.spreadsheetId,
          { keepSheetTitles: Array.from(keepSet) },
        );
      } catch (cleanupErr) {
        const msg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        warnings.push(`Could not remove unused sheets: ${msg}.`);
      }
    }

    const nextKnownDuolingoKeys = sanitizeResult.duolingoCheckSkipped
      ? [...cache.knownDuolingoKeys]
      : sanitizeResult.entries.filter((e) => e.source === 'duolingo').map((e) => e.id);
    const nextCustomRomanizedKeys = !includeRomanizationColumn
      ? [...(cache.customRomanizedKeys ?? [])]
      : sanitizeResult.entries.filter((e) => e.romanizationCustomized).map((e) => e.id);
    await storageRepo.saveCourseSyncCache({
      ...cache,
      knownDuolingoKeys: nextKnownDuolingoKeys,
      customRomanizedKeys: nextCustomRomanizedKeys,
    });

    const baseStatus = sanitizeResult.duolingoCheckSkipped
      ? `Sanitized ${sanitizeResult.entries.length} row(s) (removed ${sanitizeResult.removedIncompleteCount} incomplete).`
      : `Sanitized ${sanitizeResult.entries.length} row(s): removed ${sanitizeResult.removedIncompleteCount} incomplete, ${sanitizeResult.removedStaleDuoCount} stale, re-inserted ${sanitizeResult.reinsertedDuoCount} Duolingo row(s).`;
    const message =
      removedSheetTitles.length > 0
        ? `${baseStatus} Removed unused sheet(s): ${removedSheetTitles.join(', ')}.`
        : baseStatus;
    const warning = warnings.length > 0 ? warnings.join(' ') : undefined;

    return {
      status: 'succeeded',
      message,
      ...(warning !== undefined ? { warning } : {}),
    };
  });
}

export function registerBackgroundMessageListener(deps: BackgroundHandlerDeps = {}): void {
  const g = globalThis as unknown as BackgroundGlobalShape;

  if (g.browser?.runtime?.onMessage?.addListener) {
    g.browser.runtime.onMessage.addListener((message: unknown, sender?: unknown) => {
      if (!isBackgroundRequest(message)) {
        return undefined;
      }
      const senderTabId = extractExtensionSenderTabId(sender);
      return handleBackgroundRequest(
        message,
        senderTabId !== undefined ? { ...deps, senderTabId } : deps,
      );
    });
    return;
  }

  if (g.chrome?.runtime?.onMessage?.addListener) {
    g.chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!isBackgroundRequest(message)) {
        return false;
      }
      const senderTabId = extractExtensionSenderTabId(sender);
      handleBackgroundRequest(
        message,
        senderTabId !== undefined ? { ...deps, senderTabId } : deps,
      )
        .then((res) => sendResponse(res))
        .catch((err: unknown) => {
          const messageText = err instanceof Error ? err.message : String(err);
          if (message.type === 'DUOVOCAB_GOOGLE_AUTH') {
            sendResponse({
              ok: false,
              error: toFriendlyGoogleAuthError(messageText),
            } satisfies BackgroundGoogleAuthResponse);
          } else if (message.type === 'DUOVOCAB_CHECK_DUOLINGO_AUTH') {
            sendResponse({
              authenticated: false,
              reason: 'network_error',
              message: messageText,
            } satisfies DuolingoAuthResponse);
          } else if (message.type === 'DUOVOCAB_FETCH_DUOLINGO') {
            sendResponse({
              ok: false,
              authenticated: false,
              error: messageText,
            } satisfies DuolingoLexemesResponse);
          } else if (message.type === 'DUOVOCAB_GET_ACTIVE_JOBS') {
            sendResponse({ ok: true, jobs: {} } satisfies BackgroundJobsStatusResponse);
          } else if (message.type === 'DUOVOCAB_CANCEL_JOB') {
            sendResponse({ ok: false, cancelled: false, error: messageText } satisfies BackgroundCancelJobResponse);
          } else {
            const kind: BackgroundJobKind =
              message.type === 'DUOVOCAB_RUN_SYNC'
                ? 'sync'
                : message.type === 'DUOVOCAB_RUN_SANITIZE'
                  ? 'sanitize'
                  : message.type === 'DUOVOCAB_CONNECT_GOOGLE'
                    ? 'connect_google'
                    : 'connect_anki';
            sendResponse({
              ok: false,
              job: {
                kind,
                status: 'failed',
                startedAt: Date.now(),
                finishedAt: Date.now(),
                error: messageText,
              },
              error: messageText,
            } satisfies BackgroundJobResponse);
          }
        });
      return true;
    });
  }
}

void ensureDuolingoOriginHeaderRule();
registerBackgroundMessageListener();
