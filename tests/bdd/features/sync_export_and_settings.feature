Feature: Synchronization, exports, settings, and accessibility

  Scenario: Incremental sync isolates languages into named decks and avoids duplicate synonym errors
    Given AnkiConnect is connected with empty decks
    When the user syncs Korean words including two synonyms sharing the same translation
    And the user syncs German words sharing a translation with Korean
    Then Korean cards are stored in "Korean [Duovocab]"
    And German cards are stored in "German [Duovocab]"
    And both Korean synonyms are added without duplicate errors

  Scenario: Sync recovers missing cards if the target Anki deck was wiped
    Given Korean words were previously synced and cached
    And the target Anki deck now contains zero notes
    When the user clicks Sync again
    Then the missing cards are re-added to "Korean [Duovocab]"

  Scenario: Background sync continues to completion and hydrates state on popup reopen
    Given the user starts a sync job in the background
    When another sync request arrives while the first is running
    Then only one sync executes and active status is reported as running
    When the sync finishes and the popup queries active jobs
    Then the completed summary message is preserved

  Scenario: Exports generate CSV, XLSX, TSV, and APKG with language deck titles and manual filter
    Given Korean vocabulary includes both Duolingo and manual entries
    When the user exports CSV, XLSX, TSV, and APKG with manual words included
    Then filenames use "Korean [Duovocab]" and XLSX uses sheet "EN -> KO"
    And the APKG archive contains a deck named "Korean [Duovocab]"
    When the user exports CSV with manual words excluded
    Then manual rows are omitted from the CSV output

  Scenario: Korean romanization simplification applies all 8 rules only on next Sanitize or Sync
    Given Korean simplification is enabled
    When a sample word containing all 8 target vowels is romanized
    Then every vowel follows the simplified Korean mapping table

  Scenario: Popup tabs support keyboard navigation with accessible ARIA states
    Given Google Sheets is connected so all three tabs are visible
    When the user navigates tabs using ArrowRight, End, and Home keys
    Then focus and aria-selected move cleanly between Home, Sheets, and Settings
