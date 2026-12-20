Feature: Google Sheets management, bulk tagging, sanitization, and import

  Scenario: Sheets tab exposes OPEN action and protects the single read-only duo tag
    Given the user has connected Google Sheets with Korean vocabulary
    When the user opens the Sheets tab
    Then the Actions row ends with a white OPEN button
    And the row displays exactly one read-only yellow duo tag chip
    And editing row tags cannot remove the duo tag

  Scenario: Bulk tagging handles ascending and descending ranges and protects duo on removal
    Given the course sheet contains 4 entries starting at row 2
    When the user assigns tags "unit1, core" using descending row range 4 to 2
    Then entries on rows 2 through 4 receive "unit1" and "core"
    When the user attempts to remove "duo, unit1" from row range 2 to 4
    Then "unit1" is removed while "duo" remains protected with a warning

  Scenario: Sanitize cleans incomplete rows safely and preserves user sheets
    Given the sheet contains incomplete rows, a stale duo row, and a valid manual word
    When the user runs Sanitize while logged into Duolingo
    Then incomplete rows and stale duo rows are removed
    And valid manual words without tags are preserved
    And duo-tagged rows stay at the top with "duo" first
    When the user runs Sanitize while logged out of Duolingo
    Then duo-tagged rows are not pruned and a warning is returned

  Scenario: Romanization controls react automatically when switching between non-Roman and Roman courses
    Given the active course is Korean
    When the user views the Settings and Sheets tabs
    Then the Romanization section and Fill Romanization button are visible
    When the user switches the active course to German
    Then the Romanization section, Fill Romanization button, and Romanization column are hidden

  Scenario: Import validates CSV headers, strictly inspects Excel sheets, and provides templates
    Given the user downloads both CSV and XLSX templates for Korean
    Then the XLSX template contains a worksheet named "EN -> KO"
    When the user imports a CSV with mismatched headers for German
    Then zero entries are imported and a warning is returned
    When the user imports an XLSX with valid "EN -> KO" and invalid "Notes" worksheets
    Then only the "EN -> KO" worksheet is imported and "Notes" is reported as skipped
