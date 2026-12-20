Feature: Extension boot, Duolingo session, and service connections

  Scenario: Extension manifest and packaging assets satisfy MV3 store requirements
    Given the project manifest and build assets exist
    When I validate the release metadata and CSP configuration
    Then the manifest declares MV3 version "1.0.0" with local WASM CSP
    And Firefox declares zero required data collection permissions
    And required 48x48 and 128x128 icons exist

  Scenario: Logged-out Duolingo user sees a login prompt without auto-opening tabs
    Given the user is logged out of Duolingo
    When the user opens the Duovocab popup
    Then the popup displays a login warning with a clickable link to "https://www.duolingo.com/"
    And no Duolingo tab is automatically opened

  Scenario: Logged-in user selects a course and the selection persists across reopen
    Given the user is logged into Duolingo with Korean and German courses
    When the user selects the German course and reopens the popup
    Then the active course remains German

  Scenario: Google Sheets connection provisions the spreadsheet and reveals the Sheets tab
    Given the user is disconnected from Google Sheets
    When the user connects Google Sheets in the background
    Then Google Sheets is marked connected with a Duovocab spreadsheet
    And the Sheets tab becomes visible in the popup

  Scenario: Expired Google OAuth session shows a friendly message without technical flags
    Given Google OAuth returns a technical "User interaction required" error
    When the background auth handler processes the failure
    Then the user sees a friendly session-expired message
    And internal launchWebAuthFlow flag names are hidden

  Scenario: Anki setup guide adapts cleanly to desktop, Firefox Android, and iOS
    Given AnkiConnect is unreachable
    When the user checks Anki connectivity on Desktop
    Then the setup guide shows AnkiConnect code "2055492159"
    When the user checks Anki connectivity on Firefox Android
    Then AnkiConnectDroid and automatic Anki sync are disabled on Firefox Android
    When the user checks Anki connectivity on iOS
    Then AnkiConnectDroid is not required for mobile import
