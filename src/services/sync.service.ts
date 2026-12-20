import type { AppSettings, ConnectionState } from '../models/settings';
import { throwIfOperationCancelled, type CourseSyncCache, type SyncDiff, type SyncResult } from '../models/sync';
import {
  buildLanguageDeckTitle,
  computeEntryContentHash,
  deduplicateLexemes,
  deduplicateOrderedTags,
  normalizeTagToken,
  normalizeWordKey,
  type DuolingoLexeme,
  type VocabEntry,
  type VocabSource,
} from '../models/vocab';
import {
  AnkiConnectError,
  escapeAnkiQueryValue,
  extractWordFromAnkiBack,
  loadExistingDeckState,
  type AnkiNoteInfo,
  type AnkiNoteInput,
  type AnkiRepository,
} from '../repositories/anki.repo';
import {
  GoogleAuthError,
  type SheetMetadata,
  type SheetsRepository,
} from '../repositories/sheets.repo';
import type { StorageRepository } from '../repositories/storage.repo';
import {
  ANKI_CARD_CSS,
  ANKI_MODEL_NAME,
  buildAnkiCardContent,
} from './anki-card.service';
import {
  formatVocabRomanization,
  shouldIncludeRomanizationColumn,
} from './romanize.service';
import { parseSpreadsheetRows, toSheetRows } from './spreadsheet.service';

const LOGGED_OUT_SYNC_WARNING =
  'Duolingo session is logged out or unavailable; skipped pruning Duolingo-tagged rows.';

const DECK_MOVE_NOTE_ID_CHUNK_SIZE = 200;

function hasDuoTag(tags: readonly string[]): boolean {
  return tags.some((tag) => normalizeTagToken(tag) === 'duo');
}

function createVocabEntry(params: {
  readonly id?: string;
  readonly word: string;
  readonly translation: string;
  readonly romanization: string;
  readonly romanizationCustomized: boolean;
  readonly tags: readonly string[];
  readonly source: VocabSource;
}): VocabEntry {
  const word = params.word.trim();
  const translation = params.translation.trim();
  const romanization = params.romanization.trim();
  const tags = deduplicateOrderedTags(
    params.source === 'duolingo' ? ['duo', ...params.tags] : params.tags,
    params.source === 'duolingo',
  );

  return {
    id: params.id ?? normalizeWordKey(word),
    word,
    translation,
    romanization,
    romanizationCustomized: params.romanizationCustomized,
    tags,
    source: params.source,
    contentHash: computeEntryContentHash({
      word,
      translation,
      romanization,
      tags,
    }),
  };
}

function isAnkiNoteNotFoundError(err: unknown): boolean {
  if (!(err instanceof AnkiConnectError || err instanceof Error)) {
    return false;
  }
  return /not\s*found|invalid\s*note|does\s*not\s*exist/i.test(err.message);
}

export interface BuildMergedEntriesParams {
  readonly duolingoLexemes: readonly DuolingoLexeme[];
  readonly sheetEntries: readonly VocabEntry[] | null;
  readonly cache: CourseSyncCache;
  readonly settings: AppSettings;
  readonly learningLanguage?: string;
  readonly duolingoCheckSkipped?: boolean;
}

export function buildMergedEntriesAndDiff(params: BuildMergedEntriesParams): {
  readonly mergedEntries: readonly VocabEntry[];
  readonly sheetEntriesToWrite: readonly VocabEntry[] | null;
  readonly diff: SyncDiff;
  readonly newDuolingoCount: number;
} {
  const {
    duolingoLexemes,
    sheetEntries,
    cache,
    settings,
    learningLanguage,
    duolingoCheckSkipped = false,
  } = params;

  const dedupedLexemes = deduplicateLexemes(duolingoLexemes);
  const isDuoSkipped = duolingoCheckSkipped && dedupedLexemes.length === 0;

  const knownDuoSet = new Set(cache.knownDuolingoKeys);
  const customRomanizedSet = new Set(cache.customRomanizedKeys ?? []);
  const duoMap = new Map<string, DuolingoLexeme>();

  let newDuolingoCount = 0;
  for (const lexeme of dedupedLexemes) {
    const key = normalizeWordKey(lexeme.word);
    if (!key || lexeme.translation.trim().length === 0) {
      continue;
    }
    duoMap.set(key, lexeme);
    if (!isDuoSkipped && !knownDuoSet.has(key)) {
      newDuolingoCount += 1;
    }
  }

  let mergedEntries: VocabEntry[];
  let sheetEntriesToWrite: VocabEntry[] | null;

  if (sheetEntries === null) {
    mergedEntries = [];
    for (const [key, lexeme] of duoMap.entries()) {
      const word = lexeme.word.trim();
      const translation = lexeme.translation.trim();
      const romanization = settings.disableRomanization
        ? ''
        : formatVocabRomanization(word, settings, learningLanguage);
      mergedEntries.push(
        createVocabEntry({
          id: key,
          word,
          translation,
          romanization,
          romanizationCustomized: false,
          tags: ['duo'],
          source: 'duolingo',
        }),
      );
    }
    sheetEntriesToWrite = null;
  } else {
    const duoBucket: VocabEntry[] = [];
    const manualBucket: VocabEntry[] = [];
    const seenDuoKeys = new Set<string>();
    const seenManualKeys = new Set<string>();

    for (const sheetEntry of sheetEntries) {
      const word = sheetEntry.word.trim();
      const translation = sheetEntry.translation.trim();
      if (word.length === 0 || translation.length === 0) {
        continue;
      }

      const key = normalizeWordKey(word);
      const sheetHasDuo = sheetEntry.source === 'duolingo' || hasDuoTag(sheetEntry.tags);
      const lexeme = duoMap.get(key);

      if (lexeme || (isDuoSkipped && sheetHasDuo)) {
        if (seenDuoKeys.has(key)) {
          continue;
        }
        seenDuoKeys.add(key);

        const finalWord = lexeme ? lexeme.word.trim() : word;
        const finalTranslation = lexeme ? lexeme.translation.trim() : translation;
        const trimmedSheetRom = sheetEntry.romanization.trim();
        const isRomCustomized =
          !settings.disableRomanization &&
          trimmedSheetRom.length > 0 &&
          (sheetEntry.romanizationCustomized || customRomanizedSet.has(key));

        const finalRomanization = settings.disableRomanization
          ? ''
          : isRomCustomized
            ? trimmedSheetRom
            : formatVocabRomanization(finalWord, settings, learningLanguage);

        duoBucket.push(
          createVocabEntry({
            id: key,
            word: finalWord,
            translation: finalTranslation,
            romanization: finalRomanization,
            romanizationCustomized: isRomCustomized,
            tags: sheetEntry.tags,
            source: 'duolingo',
          }),
        );
        continue;
      }

      if (sheetHasDuo) {
        // Stale Duolingo row that is no longer present in active Duolingo lexemes
        continue;
      }

      if (seenManualKeys.has(key)) {
        continue;
      }
      seenManualKeys.add(key);

      const trimmedSheetRom = sheetEntry.romanization.trim();
      const isRomCustomized =
        !settings.disableRomanization &&
        trimmedSheetRom.length > 0 &&
        (sheetEntry.romanizationCustomized || customRomanizedSet.has(key));

      manualBucket.push(
        createVocabEntry({
          id: key,
          word,
          translation,
          romanization: settings.disableRomanization ? '' : trimmedSheetRom,
          romanizationCustomized: isRomCustomized,
          tags: sheetEntry.tags,
          source: 'manual',
        }),
      );
    }

    for (const [key, lexeme] of duoMap.entries()) {
      if (seenDuoKeys.has(key)) {
        continue;
      }
      const word = lexeme.word.trim();
      const translation = lexeme.translation.trim();
      const romanization = settings.disableRomanization
        ? ''
        : formatVocabRomanization(word, settings, learningLanguage);
      duoBucket.push(
        createVocabEntry({
          id: key,
          word,
          translation,
          romanization,
          romanizationCustomized: false,
          tags: ['duo'],
          source: 'duolingo',
        }),
      );
    }

    mergedEntries = [...duoBucket, ...manualBucket];
    sheetEntriesToWrite = mergedEntries;
  }

  const toAdd: VocabEntry[] = [];
  const toUpdate: Array<{ readonly entry: VocabEntry; readonly noteId?: number }> = [];
  let unchangedCount = 0;
  let skippedNonDuolingoCount = 0;

  for (const entry of mergedEntries) {
    if (entry.source === 'manual' && !settings.includeNonDuolingoWords) {
      skippedNonDuolingoCount += 1;
      continue;
    }

    const prevHash = cache.syncedNoteHashes[entry.id];
    const noteId = cache.syncedNoteIds[entry.id];

    if (prevHash === undefined) {
      toAdd.push(entry);
    } else if (prevHash === entry.contentHash) {
      unchangedCount += 1;
    } else {
      toUpdate.push({
        entry,
        ...(noteId !== undefined ? { noteId } : {}),
      });
    }
  }

  return {
    mergedEntries,
    sheetEntriesToWrite,
    diff: {
      toAdd,
      toUpdate,
      unchangedCount,
      skippedNonDuolingoCount,
    },
    newDuolingoCount,
  };
}

export interface SyncDependencies {
  readonly storageRepo: StorageRepository;
  readonly sheetsRepo: SheetsRepository;
  readonly ankiRepo: AnkiRepository;
}

export interface SyncParams {
  readonly courseKey: string;
  readonly learningLanguage: string;
  readonly duolingoLexemes: readonly DuolingoLexeme[];
  readonly settings: AppSettings;
  readonly connections: ConnectionState;
  readonly duolingoCheckSkipped?: boolean;
  readonly duolingoSkipReason?: string;
  readonly signal?: AbortSignal;
}

export class SyncService {
  private readonly deps: SyncDependencies;

  constructor(deps: SyncDependencies) {
    this.deps = deps;
  }

  /**
   * Synchronizes course vocabulary across Duolingo, Google Sheets (if connected),
   * and AnkiConnect (if connected), persisting incremental sync state in StorageRepository.
   *
   * On GoogleAuthError (HTTP 401), clears the stale Google OAuth token via
   * `storageRepo.clearGoogleTokenOnly()` and rethrows so the caller can prompt reconnect.
   */
  async sync(params: SyncParams): Promise<SyncResult> {
    const {
      courseKey,
      learningLanguage,
      duolingoLexemes,
      settings,
      connections,
      duolingoCheckSkipped = false,
      duolingoSkipReason,
      signal,
    } = params;

    throwIfOperationCancelled(signal);
    const cache = await this.deps.storageRepo.getCourseSyncCache(courseKey);
    throwIfOperationCancelled(signal);
    const customRomanizedSet = new Set(cache.customRomanizedKeys ?? []);
    const warnings: string[] = [];

    let sheetMeta: SheetMetadata | null = null;
    let sheetEntries: VocabEntry[] | null = null;

    if (connections.googleSheetsConnected) {
      const accessToken = connections.googleAccessToken ?? '';
      try {
        sheetMeta = connections.googleSpreadsheetId
          ? await this.deps.sheetsRepo.ensureCourseSheetTab(
              accessToken,
              connections.googleSpreadsheetId,
              connections.googleSpreadsheetUrl ?? '',
              courseKey,
            )
          : await this.deps.sheetsRepo.ensureDuovocabSpreadsheet(accessToken, courseKey);

        if (
          connections.googleSpreadsheetId !== sheetMeta.spreadsheetId ||
          connections.googleSheetTabs?.[courseKey] !== sheetMeta.sheetId
        ) {
          await this.deps.storageRepo.saveConnectionState({
            googleSpreadsheetId: sheetMeta.spreadsheetId,
            googleSpreadsheetUrl: sheetMeta.spreadsheetUrl,
            googleSheetTabs: {
              ...(connections.googleSheetTabs ?? {}),
              [courseKey]: sheetMeta.sheetId,
            },
          });
        }

        if (
          this.deps.sheetsRepo.deleteUnusedDefaultSheet1 &&
          (!connections.googleSpreadsheetId || !cache.lastSyncedAt)
        ) {
          try {
            await this.deps.sheetsRepo.deleteUnusedDefaultSheet1(
              accessToken,
              sheetMeta.spreadsheetId,
            );
          } catch (cleanupErr) {
            const msg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
            warnings.push(`Could not remove unused default Sheet1: ${msg}`);
          }
        }

        const { rows } = await this.deps.sheetsRepo.readAllRows(
          accessToken,
          sheetMeta.spreadsheetId,
          sheetMeta.sheetTitle,
        );
        throwIfOperationCancelled(signal);
        sheetEntries = parseSpreadsheetRows(rows, {
          learningLanguage,
          customRomanizedKeys: customRomanizedSet,
        });
      } catch (err) {
        if (err instanceof GoogleAuthError) {
          await this.deps.storageRepo.clearGoogleTokenOnly();
        }
        throw err;
      }
    }

    const isSuspiciousEmptyFetch =
      !duolingoCheckSkipped &&
      duolingoLexemes.length === 0 &&
      cache.knownDuolingoKeys.length > 0;
    const effectiveCheckSkipped = duolingoCheckSkipped || isSuspiciousEmptyFetch;
    const isDuoSkipped = effectiveCheckSkipped && duolingoLexemes.length === 0;
    if (duolingoCheckSkipped && duolingoLexemes.length === 0) {
      const cleanReason = duolingoSkipReason?.trim();
      warnings.push(
        cleanReason
          ? `Duolingo session is logged out or unavailable (${cleanReason}); skipped pruning Duolingo-tagged rows.`
          : LOGGED_OUT_SYNC_WARNING,
      );
    } else if (isSuspiciousEmptyFetch) {
      warnings.push(
        `Duolingo returned 0 learned words (previously synced ${cache.knownDuolingoKeys.length}); skipped pruning Duolingo-tagged rows.`,
      );
    }

    const { mergedEntries, sheetEntriesToWrite, diff, newDuolingoCount } =
      buildMergedEntriesAndDiff({
        duolingoLexemes,
        sheetEntries,
        cache,
        settings,
        learningLanguage,
        duolingoCheckSkipped: effectiveCheckSkipped,
      });

    let sheetSynced = false;
    const includeRomanizationColumn = shouldIncludeRomanizationColumn(
      learningLanguage,
      settings.disableRomanization,
    );
    if (connections.googleSheetsConnected && sheetMeta && sheetEntriesToWrite !== null) {
      throwIfOperationCancelled(signal);
      const accessToken = connections.googleAccessToken ?? '';
      try {
        await this.deps.sheetsRepo.writeSanitizedSheet(
          accessToken,
          sheetMeta,
          toSheetRows(sheetEntriesToWrite),
          { includeRomanizationColumn },
        );
        sheetSynced = true;
      } catch (err) {
        if (err instanceof GoogleAuthError) {
          await this.deps.storageRepo.clearGoogleTokenOnly();
        }
        throw err;
      }
    }

    let addedCount = 0;
    let updatedCount = 0;
    let duplicateUnchangedCount = 0;
    let verifiedUnchangedCount = diff.unchangedCount;
    let ankiSynced = false;

    const nextHashes: Record<string, string> = { ...cache.syncedNoteHashes };
    const nextNoteIds: Record<string, number> = { ...cache.syncedNoteIds };

    if (connections.ankiConnectConnected) {
      throwIfOperationCancelled(signal);
      const baseUrl = connections.ankiConnectUrl;
      const deckName = buildLanguageDeckTitle(settings.ankiDeckTitle, learningLanguage);
      const escapedDeck = escapeAnkiQueryValue(deckName);

      await this.deps.ankiRepo.ensureDeck(deckName, baseUrl);
      await this.deps.ankiRepo.ensureBasicReversedModel(ANKI_CARD_CSS, baseUrl);

      // Move any tracked cards belonging to another deck when deck title changed
      const trackedNoteIds = Array.from(
        new Set(
          Object.values(cache.syncedNoteIds).filter(
            (id): id is number => typeof id === 'number' && Number.isFinite(id),
          ),
        ),
      );
      if (trackedNoteIds.length > 0) {
        for (let i = 0; i < trackedNoteIds.length; i += DECK_MOVE_NOTE_ID_CHUNK_SIZE) {
          throwIfOperationCancelled(signal);
          const chunk = trackedNoteIds.slice(i, i + DECK_MOVE_NOTE_ID_CHUNK_SIZE);
          const cardsToMove = await this.deps.ankiRepo.findCards(
            `nid:${chunk.join(',')} -deck:"${escapedDeck}"`,
            baseUrl,
          );
          if (cardsToMove.length > 0) {
            await this.deps.ankiRepo.changeDeck(cardsToMove, deckName, baseUrl);
          }
        }
      }

      // Inspect the actual target deck once per sync so stale cache entries
      // (deleted deck, deleted notes, fresh Anki profile) are re-added cleanly
      // and pre-existing words are never duplicated.
      const deckState = await loadExistingDeckState(this.deps.ankiRepo, deckName, baseUrl);

      const entriesToAdd: VocabEntry[] = [...diff.toAdd];
      const updateKeys = new Set(diff.toUpdate.map((item) => item.entry.id));
      const addKeys = new Set(diff.toAdd.map((entry) => entry.id));

      // Re-verify entries marked unchanged in cache still exist in the target deck.
      verifiedUnchangedCount = 0;
      for (const entry of mergedEntries) {
        if (entry.source === 'manual' && !settings.includeNonDuolingoWords) {
          continue;
        }
        if (addKeys.has(entry.id) || updateKeys.has(entry.id)) {
          continue;
        }

        const cachedNoteId = cache.syncedNoteIds[entry.id];
        if (cachedNoteId !== undefined && deckState.noteIds.has(cachedNoteId)) {
          verifiedUnchangedCount += 1;
          continue;
        }

        const existingInfo = deckState.byWord.get(entry.id);
        if (existingInfo) {
          nextNoteIds[entry.id] = existingInfo.noteId;
          nextHashes[entry.id] = entry.contentHash;
          verifiedUnchangedCount += 1;
          continue;
        }

        // Cached note is missing from the target deck — drop stale metadata and re-add.
        delete nextNoteIds[entry.id];
        delete nextHashes[entry.id];
        entriesToAdd.push(entry);
      }

      for (const item of diff.toUpdate) {
        throwIfOperationCancelled(signal);
        const { entry, noteId } = item;
        const resolvedNoteId =
          noteId !== undefined && deckState.noteIds.has(noteId)
            ? noteId
            : deckState.byWord.get(entry.id)?.noteId;

        if (resolvedNoteId === undefined) {
          delete nextNoteIds[entry.id];
          delete nextHashes[entry.id];
          entriesToAdd.push(entry);
          continue;
        }

        const card = buildAnkiCardContent(entry);
        try {
          await this.deps.ankiRepo.updateNoteFields(
            resolvedNoteId,
            { Front: card.front, Back: card.back },
            baseUrl,
          );
          await this.deps.ankiRepo.updateNoteTags(resolvedNoteId, card.tags, baseUrl);
          nextNoteIds[entry.id] = resolvedNoteId;
          nextHashes[entry.id] = entry.contentHash;
          updatedCount += 1;
        } catch (err) {
          if (isAnkiNoteNotFoundError(err)) {
            delete nextNoteIds[entry.id];
            delete nextHashes[entry.id];
            entriesToAdd.push(entry);
          } else {
            throw err;
          }
        }
      }

      if (entriesToAdd.length > 0) {
        // Pre-insert dedup strictly scoped to the target deck so repeated syncs
        // never create duplicates or fail on duplicate-note errors even without cache.
        const filteredEntriesToAdd: VocabEntry[] = [];
        for (const entry of entriesToAdd) {
          const existingInfo = deckState.byWord.get(entry.id);
          if (existingInfo) {
            nextNoteIds[entry.id] = existingInfo.noteId;
            nextHashes[entry.id] = entry.contentHash;
            duplicateUnchangedCount += 1;
            continue;
          }
          filteredEntriesToAdd.push(entry);
        }

        if (filteredEntriesToAdd.length > 0) {
          throwIfOperationCancelled(signal);
          const cardsToAdd = filteredEntriesToAdd.map((entry) => buildAnkiCardContent(entry));
          const noteInputs: AnkiNoteInput[] = cardsToAdd.map((card) => ({
            deckName,
            modelName: ANKI_MODEL_NAME,
            fields: {
              Front: card.front,
              Back: card.back,
            },
            tags: card.tags,
            options: {
              allowDuplicate: true,
              duplicateScope: 'deck',
            },
          }));

          const addedIds = await this.deps.ankiRepo.addNotes(noteInputs, baseUrl);

          for (let i = 0; i < filteredEntriesToAdd.length; i++) {
            const entry = filteredEntriesToAdd[i]!;
            const card = cardsToAdd[i]!;
            const createdId = addedIds[i] ?? null;

            if (typeof createdId === 'number' && Number.isFinite(createdId)) {
              nextNoteIds[entry.id] = createdId;
              nextHashes[entry.id] = entry.contentHash;
              addedCount += 1;
              continue;
            }

            // Duplicate recovery: locate pre-existing note matching this exact word
            // so we never overwrite a different word or another language's card.
            const escapedFront = escapeAnkiQueryValue(card.front);
            const deckFoundIds = await this.deps.ankiRepo.findNotes(
              `deck:"${escapedDeck}" Front:"${escapedFront}"`,
              baseUrl,
            );
            let matchedFromGlobal = false;
            let candidateIds: readonly number[] = deckFoundIds;
            if (candidateIds.length === 0) {
              candidateIds = await this.deps.ankiRepo.findNotes(
                `Front:"${escapedFront}"`,
                baseUrl,
              );
              matchedFromGlobal = candidateIds.length > 0;
            }
            if (candidateIds.length === 0 && card.front !== entry.word) {
              const escapedWord = escapeAnkiQueryValue(entry.word);
              candidateIds = await this.deps.ankiRepo.findNotes(
                `deck:"${escapedDeck}" Front:"${escapedWord}"`,
                baseUrl,
              );
              matchedFromGlobal = false;
            }

            let existingId: number | undefined;
            let existingInfo: AnkiNoteInfo | undefined;

            if (candidateIds.length > 0) {
              const infoList = await this.deps.ankiRepo.notesInfo(candidateIds, baseUrl);
              const matchingInfo = infoList.find(
                (info) =>
                  normalizeWordKey(extractWordFromAnkiBack(info.fields.Back?.value ?? '')) ===
                  entry.id,
              );
              if (matchingInfo) {
                existingId = matchingInfo.noteId;
                existingInfo = matchingInfo;
              } else if (!matchedFromGlobal && infoList.length === 0) {
                existingId = candidateIds[0];
              }
            }

            if (existingId !== undefined) {
              if (matchedFromGlobal) {
                const cardsToMove = await this.deps.ankiRepo.findCards(
                  `nid:${existingId} -deck:"${escapedDeck}"`,
                  baseUrl,
                );
                if (cardsToMove.length > 0) {
                  await this.deps.ankiRepo.changeDeck(cardsToMove, deckName, baseUrl);
                }
              }

              if (existingInfo) {
                const fieldsMatch =
                  existingInfo.fields.Front?.value === card.front &&
                  existingInfo.fields.Back?.value === card.back;
                const existingTags = new Set(existingInfo.tags);
                const tagsMatch =
                  existingTags.size === card.tags.length &&
                  card.tags.every((tag) => existingTags.has(tag));

                if (fieldsMatch && tagsMatch) {
                  nextNoteIds[entry.id] = existingId;
                  nextHashes[entry.id] = entry.contentHash;
                  duplicateUnchangedCount += 1;
                  continue;
                }
                if (!fieldsMatch) {
                  await this.deps.ankiRepo.updateNoteFields(
                    existingId,
                    { Front: card.front, Back: card.back },
                    baseUrl,
                  );
                }
                if (!tagsMatch) {
                  await this.deps.ankiRepo.updateNoteTags(existingId, card.tags, baseUrl);
                }
              } else {
                await this.deps.ankiRepo.updateNoteFields(
                  existingId,
                  { Front: card.front, Back: card.back },
                  baseUrl,
                );
                await this.deps.ankiRepo.updateNoteTags(existingId, card.tags, baseUrl);
              }

              nextNoteIds[entry.id] = existingId;
              nextHashes[entry.id] = entry.contentHash;
              updatedCount += 1;
            } else {
              warnings.push(
                `Could not locate pre-existing Anki note for duplicate entry "${entry.word}".`,
              );
            }
          }
        }
      }

      ankiSynced = true;
    }

    const nextKnownDuolingoKeys = isDuoSkipped
      ? [...cache.knownDuolingoKeys]
      : mergedEntries.filter((e) => e.source === 'duolingo').map((e) => e.id);

    const nextCustomRomanizedKeys =
      sheetEntries === null
        ? [...(cache.customRomanizedKeys ?? [])]
        : settings.disableRomanization
          ? [...(cache.customRomanizedKeys ?? [])]
          : mergedEntries.filter((e) => e.romanizationCustomized).map((e) => e.id);

    const updatedCache: CourseSyncCache = {
      courseKey,
      knownDuolingoKeys: nextKnownDuolingoKeys,
      customRomanizedKeys: nextCustomRomanizedKeys,
      syncedNoteHashes: ankiSynced ? nextHashes : cache.syncedNoteHashes,
      syncedNoteIds: ankiSynced ? nextNoteIds : cache.syncedNoteIds,
      lastSyncedAt: Date.now(),
    };

    await this.deps.storageRepo.saveCourseSyncCache(updatedCache);

    return {
      addedCount,
      updatedCount,
      unchangedCount: ankiSynced ? verifiedUnchangedCount + duplicateUnchangedCount : 0,
      duolingoNewWordsCount: newDuolingoCount,
      sheetSynced,
      ankiSynced,
      warnings,
    };
  }
}
