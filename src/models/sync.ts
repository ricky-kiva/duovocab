import type { VocabEntry } from './vocab';

export interface CourseSyncCache {
  readonly courseKey: string; // `${fromLanguage}->${learningLanguage}`
  readonly knownDuolingoKeys: readonly string[];
  readonly customRomanizedKeys?: readonly string[];             // normalized keys with explicit user-edited romanization
  readonly syncedNoteHashes: Readonly<Record<string, string>>; // entryKey -> contentHash
  readonly syncedNoteIds: Readonly<Record<string, number>>;    // entryKey -> Anki noteId
  readonly lastSyncedAt?: number;
}

export interface SyncDiff {
  readonly toAdd: readonly VocabEntry[];
  readonly toUpdate: readonly { readonly entry: VocabEntry; readonly noteId?: number }[];
  readonly unchangedCount: number;
  readonly skippedNonDuolingoCount: number;
}

export interface SyncResult {
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly duolingoNewWordsCount: number;
  readonly sheetSynced: boolean;
  readonly ankiSynced: boolean;
  readonly warnings: readonly string[];
}

export interface OperationStatus {
  readonly loading: boolean;
  readonly label?: string;
  readonly error?: string;
  readonly cancellable?: boolean;
  readonly onCancel?: () => void;
}

export class OperationCancelledError extends Error {
  constructor(message = 'Operation cancelled.') {
    super(message);
    this.name = 'OperationCancelledError';
  }
}

export function isOperationCancelledError(err: unknown): boolean {
  if (err instanceof OperationCancelledError) {
    return true;
  }
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = (err as { readonly name?: unknown }).name;
    return name === 'OperationCancelledError' || name === 'AbortError';
  }
  return false;
}

export function throwIfOperationCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const reason: unknown = signal.reason;
    if (isOperationCancelledError(reason)) {
      throw reason;
    }
    throw new OperationCancelledError();
  }
}

export const GOOGLE_OAUTH_TAB_OPENED_MESSAGE_TYPE = 'DUOVOCAB_OAUTH_TAB_OPENED';

export const GOOGLE_SESSION_EXPIRED_MESSAGE =
  "Your Google Sheets session has expired or you've been logged out. Please log in again.";

const GOOGLE_INTERACTION_REQUIRED_RE =
  /user interaction required|abortOnLoadForNonInteractive|timeoutMsForNonInteractive|interaction_required|login_required|consent_required|session expired|authorization expired/i;

/**
 * Converts low-level browser identity / OAuth session errors into a minimal,
 * user-friendly message without leaking internal API flag names.
 */
export function toFriendlyGoogleAuthError(raw: unknown, fallback?: string): string {
  const message = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : '';
  const trimmed = message.trim();
  if (!trimmed) {
    return fallback ?? GOOGLE_SESSION_EXPIRED_MESSAGE;
  }
  if (GOOGLE_INTERACTION_REQUIRED_RE.test(trimmed)) {
    return GOOGLE_SESSION_EXPIRED_MESSAGE;
  }
  return trimmed;
}

export type BackgroundJobKind = 'sync' | 'sanitize' | 'connect_google' | 'connect_anki';

export type BackgroundCancelTarget = BackgroundJobKind | 'duolingo_fetch';

export type BackgroundJobStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface BackgroundJobState {
  readonly kind: BackgroundJobKind;
  readonly status: BackgroundJobStatus;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly courseKey?: string;
  readonly message?: string;
  readonly warning?: string;
  readonly warnings?: readonly string[];
  readonly error?: string;
  readonly syncResult?: SyncResult;
  readonly ankiVersion?: number;
}

export type BackgroundJobStateMap = Readonly<Partial<Record<BackgroundJobKind, BackgroundJobState>>>;

export interface BackgroundJobResponse {
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly job: BackgroundJobState;
  readonly error?: string;
}

export interface BackgroundCancelJobResponse {
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly error?: string;
}

export interface BackgroundJobsStatusResponse {
  readonly ok: true;
  readonly jobs: BackgroundJobStateMap;
}

/**
 * Background <-> Popup runtime message protocol.
 */
export type BackgroundRequest =
  | { readonly type: 'DUOVOCAB_GOOGLE_AUTH'; readonly interactive: boolean; readonly clientId: string }
  | { readonly type: 'DUOVOCAB_CHECK_DUOLINGO_AUTH' }
  | { readonly type: 'DUOVOCAB_FETCH_DUOLINGO'; readonly fromLanguage: string; readonly learningLanguage: string }
  | {
      readonly type: 'DUOVOCAB_RUN_SYNC';
      readonly courseKey: string;
      readonly fromLanguage?: string;
      readonly learningLanguage?: string;
    }
  | {
      readonly type: 'DUOVOCAB_RUN_SANITIZE';
      readonly courseKey: string;
      readonly fromLanguage?: string;
      readonly learningLanguage?: string;
    }
  | {
      readonly type: 'DUOVOCAB_CONNECT_GOOGLE';
      readonly clientId: string;
      readonly courseKey: string;
    }
  | { readonly type: 'DUOVOCAB_CONNECT_ANKI' }
  | { readonly type: 'DUOVOCAB_GET_ACTIVE_JOBS' }
  | { readonly type: 'DUOVOCAB_CANCEL_JOB'; readonly kind?: BackgroundCancelTarget };

export type BackgroundGoogleAuthResponse =
  | { readonly ok: true; readonly accessToken: string; readonly expiresAt: number }
  | { readonly ok: false; readonly error: string };
