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
}

/**
 * Frozen Background <-> Popup runtime message protocol.
 */
export type BackgroundRequest =
  | { readonly type: 'DUOVOCAB_GOOGLE_AUTH'; readonly interactive: boolean; readonly clientId: string }
  | { readonly type: 'DUOVOCAB_CHECK_DUOLINGO_AUTH' }
  | { readonly type: 'DUOVOCAB_FETCH_DUOLINGO'; readonly fromLanguage: string; readonly learningLanguage: string };

export type BackgroundGoogleAuthResponse =
  | { readonly ok: true; readonly accessToken: string; readonly expiresAt: number }
  | { readonly ok: false; readonly error: string };
