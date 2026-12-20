import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describeFeature, loadFeature } from '@amiceli/vitest-cucumber';
import { expect, vi } from 'vitest';
import { handleBackgroundRequest } from '../../src/controllers/background.controller';
import { HomeController } from '../../src/controllers/home.controller';
import {
  GOOGLE_SESSION_EXPIRED_MESSAGE,
  type BackgroundJobResponse,
} from '../../src/models/sync';
import type { DuolingoCourse } from '../../src/models/vocab';
import type { AnkiRepository } from '../../src/repositories/anki.repo';
import type { DuolingoRepository } from '../../src/repositories/duolingo.repo';
import { SyncService } from '../../src/services/sync.service';
import { initPopupShell } from '../../src/ui/popup';
import {
  createMemoryStorageRepo,
  createMockAnkiRepo,
  createMockSheetsRepo,
  POPUP_HTML_FIXTURE,
} from './helpers';

const feature = await loadFeature('tests/bdd/features/auth_and_connections.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('Extension manifest and packaging assets satisfy MV3 store requirements', ({ Given, When, Then, And }) => {
    let manifest: Record<string, unknown> = {};
    let icon48Exists = false;
    let icon128Exists = false;

    Given('the project manifest and build assets exist', () => {
      const root = process.cwd();
      manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8')) as Record<string, unknown>;
      icon48Exists = existsSync(resolve(root, 'public/icons/icon-48.png'));
      icon128Exists = existsSync(resolve(root, 'public/icons/icon-128.png'));
    });

    When('I validate the release metadata and CSP configuration', () => {
      expect(manifest.manifest_version).toBe(3);
    });

    Then('the manifest declares MV3 version "1.0.0" with local WASM CSP', () => {
      expect(manifest.version).toBe('1.0.0');
      const csp = manifest.content_security_policy as { extension_pages?: string };
      expect(csp.extension_pages).toBe("script-src 'self' 'wasm-unsafe-eval'; object-src 'self';");
    });

    And('Firefox declares zero required data collection permissions', () => {
      const settings = manifest.browser_specific_settings as {
        gecko?: { data_collection_permissions?: { required?: string[] } };
      };
      expect(settings.gecko?.data_collection_permissions?.required).toEqual(['none']);
    });

    And('required 48x48 and 128x128 icons exist', () => {
      expect(icon48Exists).toBe(true);
      expect(icon128Exists).toBe(true);
    });
  });

  Scenario('Logged-out Duolingo user sees a login prompt without auto-opening tabs', ({ Given, When, Then, And }) => {
    let shell: Awaited<ReturnType<typeof initPopupShell>> | null = null;
    const tabsCreateSpy = vi.fn();

    Given('the user is logged out of Duolingo', () => {
      document.body.innerHTML = POPUP_HTML_FIXTURE;
      (globalThis as Record<string, unknown>).chrome = {
        tabs: { create: tabsCreateSpy },
      };
    });

    When('the user opens the Duovocab popup', async () => {
      const storageRepo = createMemoryStorageRepo();
      const sheets = createMockSheetsRepo();
      const anki = createMockAnkiRepo();
      shell = await initPopupShell(document, {
        storageRepo,
        sheetsRepo: sheets.repo,
        ankiRepo: anki.repo,
        duolingoRepo: {} as DuolingoRepository,
        syncService: new SyncService({ storageRepo, sheetsRepo: sheets.repo, ankiRepo: anki.repo }),
        sendBackgroundMessage: async <T,>() =>
          ({ authenticated: false, reason: 'logged_out', message: 'Logged out' }) as T,
      });
      await vi.waitFor(() => {
        expect(document.querySelector('#logged-out-banner')).not.toBeNull();
      });
    });

    Then('the popup displays a login warning with a clickable link to "https://www.duolingo.com/"', () => {
      const banner = document.querySelector('#logged-out-banner') as HTMLElement;
      expect(banner.hidden).toBe(false);
      const link = banner.querySelector('a') as HTMLAnchorElement | null;
      expect(link?.href).toBe('https://www.duolingo.com/');
      expect(link?.textContent?.toLowerCase()).toBe('log in');
    });

    And('no Duolingo tab is automatically opened', () => {
      expect(tabsCreateSpy).not.toHaveBeenCalled();
      shell?.destroy();
      delete (globalThis as Record<string, unknown>).chrome;
    });
  });

  Scenario('Logged-in user selects a course and the selection persists across reopen', ({ Given, When, Then }) => {
    const courses: DuolingoCourse[] = [
      { id: 'DUOLINGO_KO_EN', title: 'Korean', fromLanguage: 'en', learningLanguage: 'ko' },
      { id: 'DUOLINGO_DE_EN', title: 'German', fromLanguage: 'en', learningLanguage: 'de' },
    ];
    let storageRepo = createMemoryStorageRepo();
    let activeCourseAfterReopen: DuolingoCourse | null = null;

    Given('the user is logged into Duolingo with Korean and German courses', () => {
      storageRepo = createMemoryStorageRepo();
    });

    When('the user selects the German course and reopens the popup', async () => {
      const sheets = createMockSheetsRepo();
      const anki = createMockAnkiRepo();
      const makeCtx = () => ({
        storageRepo,
        sheetsRepo: sheets.repo,
        ankiRepo: anki.repo,
        duolingoRepo: {} as DuolingoRepository,
        syncService: new SyncService({ storageRepo, sheetsRepo: sheets.repo, ankiRepo: anki.repo }),
        sendBackgroundMessage: async <T,>() => ({ authenticated: true, courses }) as T,
        onLoadingChange: () => undefined,
        onConnectionsChanged: () => undefined,
      });

      const firstCtrl = new HomeController(makeCtx());
      await firstCtrl.init();
      await firstCtrl.selectCourse('DUOLINGO_DE_EN');

      const reopenedCtrl = new HomeController(makeCtx());
      const state = await reopenedCtrl.init();
      activeCourseAfterReopen = state.activeCourse;
    });

    Then('the active course remains German', () => {
      expect(activeCourseAfterReopen?.id).toBe('DUOLINGO_DE_EN');
      expect(activeCourseAfterReopen?.learningLanguage).toBe('de');
    });
  });

  Scenario('Google Sheets connection provisions the spreadsheet and reveals the Sheets tab', ({ Given, When, Then, And }) => {
    let storageRepo = createMemoryStorageRepo();
    let shell: Awaited<ReturnType<typeof initPopupShell>> | null = null;

    Given('the user is disconnected from Google Sheets', () => {
      document.body.innerHTML = POPUP_HTML_FIXTURE;
      storageRepo = createMemoryStorageRepo({
        duovocab_connections: {
          googleSheetsConnected: false,
          ankiConnectConnected: false,
          ankiConnectUrl: 'http://127.0.0.1:8765',
        },
      });
    });

    When('the user connects Google Sheets in the background', async () => {
      const sheets = createMockSheetsRepo();
      const anki = createMockAnkiRepo();
      const jobRes = (await handleBackgroundRequest(
        { type: 'DUOVOCAB_CONNECT_GOOGLE', clientId: 'client-bdd', courseKey: 'en->ko' },
        {
          storageRepo,
          sheetsRepo: sheets.repo,
          ankiRepo: anki.repo,
          identityApi: {
            getRedirectURL: () => 'https://ext.chromiumapp.org/',
            launchWebAuthFlow: async () =>
              'https://ext.chromiumapp.org/#access_token=tok-bdd&expires_in=3600',
          },
        },
      )) as BackgroundJobResponse;
      expect(jobRes.ok).toBe(true);

      shell = await initPopupShell(document, {
        storageRepo,
        sheetsRepo: sheets.repo,
        ankiRepo: anki.repo,
        duolingoRepo: {} as DuolingoRepository,
        syncService: new SyncService({ storageRepo, sheetsRepo: sheets.repo, ankiRepo: anki.repo }),
        sendBackgroundMessage: async <T,>() => ({ authenticated: false, reason: 'logged_out', message: '' }) as T,
      });
    });

    Then('Google Sheets is marked connected with a Duovocab spreadsheet', async () => {
      const conn = await storageRepo.getConnectionState();
      expect(conn.googleSheetsConnected).toBe(true);
      expect(conn.googleSpreadsheetId).toBe('bdd-sheet-1');
    });

    And('the Sheets tab becomes visible in the popup', () => {
      const sheetsTab = document.querySelector('#tab-spreadsheet') as HTMLButtonElement;
      expect(sheetsTab.hidden).toBe(false);
      shell?.destroy();
    });
  });

  Scenario('Expired Google OAuth session shows a friendly message without technical flags', ({ Given, When, Then, And }) => {
    let rawError = '';
    let errorMessage = '';

    Given('Google OAuth returns a technical "User interaction required" error', () => {
      rawError =
        'User interaction required. Try setting `abortOnLoadForNonInteractive` and `timeoutMsForNonInteractive` if multiple navigations are required.';
    });

    When('the background auth handler processes the failure', async () => {
      const res = (await handleBackgroundRequest(
        { type: 'DUOVOCAB_GOOGLE_AUTH', interactive: false, clientId: 'client-bdd' },
        {
          identityApi: {
            getRedirectURL: () => 'https://ext.chromiumapp.org/',
            launchWebAuthFlow: async () => {
              throw new Error(rawError);
            },
          },
        },
      )) as { ok: false; error: string };
      errorMessage = res.error;
    });

    Then('the user sees a friendly session-expired message', () => {
      expect(errorMessage).toBe(GOOGLE_SESSION_EXPIRED_MESSAGE);
    });

    And('internal launchWebAuthFlow flag names are hidden', () => {
      expect(errorMessage).not.toContain('abortOnLoadForNonInteractive');
      expect(errorMessage).not.toContain('timeoutMsForNonInteractive');
    });
  });

  Scenario('Anki setup guide adapts cleanly to desktop, Firefox Android, and iOS', ({ Given, When, Then }) => {
    let desktopGuide = '';
    let androidGuideHidden = false;
    let iosState = false;

    const runCheckForUa = async (userAgent: string) => {
      const storageRepo = createMemoryStorageRepo();
      const sheets = createMockSheetsRepo();
      const anki = createMockAnkiRepo({ checkConnection: vi.fn(async () => null) });
      const ctrl = new HomeController(
        {
          storageRepo,
          sheetsRepo: sheets.repo,
          ankiRepo: anki.repo as AnkiRepository,
          duolingoRepo: {} as DuolingoRepository,
          syncService: new SyncService({ storageRepo, sheetsRepo: sheets.repo, ankiRepo: anki.repo }),
          sendBackgroundMessage: async <T,>() => ({ authenticated: false, reason: 'logged_out', message: '' }) as T,
          onLoadingChange: () => undefined,
          onConnectionsChanged: () => undefined,
        },
        { userAgent },
      );
      await ctrl.checkAnki();
      return ctrl.getState();
    };

    Given('AnkiConnect is unreachable', () => {
      // Handled by mock checkConnection returning null
    });

    When('the user checks Anki connectivity on Desktop', async () => {
      desktopGuide = (await runCheckForUa('Mozilla/5.0 Chrome/130.0.0.0')).ankiStatusMessage ?? '';
    });

    Then('the setup guide shows AnkiConnect code "2055492159"', () => {
      expect(desktopGuide).toContain('2055492159');
    });

    When('the user checks Anki connectivity on Firefox Android', async () => {
      const st = await runCheckForUa('Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0');
      androidGuideHidden = !st.showAnkiGuide && !st.ankiStatusMessage && !st.connections.ankiConnectConnected;
    });

    Then('AnkiConnectDroid and automatic Anki sync are disabled on Firefox Android', () => {
      expect(androidGuideHidden).toBe(true);
    });

    When('the user checks Anki connectivity on iOS', async () => {
      const st = await runCheckForUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) FxiOS/142.0');
      iosState = st.platform.isIos && !st.ankiStatusMessage?.includes('AnkiConnectDroid');
    });

    Then('AnkiConnectDroid is not required for mobile import', () => {
      expect(iosState).toBe(true);
    });
  });
});
