import type { ExportFormat } from '../../models/vocab';
import {
  HomeController,
  type HomeControllerOptions,
  type HomeState,
} from '../../controllers/home.controller';
import type { ControllerContext, TabView } from '../../controllers/types';

export interface HomeView extends TabView {
  readonly controller: HomeController;
}

export interface HomeViewOptions extends HomeControllerOptions {
  readonly controller?: HomeController;
}

const EXPORT_FORMAT_LABELS: Readonly<Record<ExportFormat, string>> = {
  apkg: 'Export APKG',
  csv: 'Export CSV',
  xlsx: 'Export XLSX',
  tsv: 'Export TSV',
};

function setElementVisible(el: HTMLElement | null, visible: boolean): void {
  if (!el) {
    return;
  }
  el.hidden = !visible;
  el.classList.toggle('is-hidden', !visible);
}

export function createHomeView(
  ctx: ControllerContext,
  options: HomeViewOptions = {},
): HomeView {
  const controller = options.controller ?? new HomeController(ctx, options);

  let rootEl: HTMLElement | null = null;
  let unsubscribe: (() => void) | null = null;
  let cleanupListeners: Array<() => void> = [];

  // Stable section & control references
  let languageChooserEl: HTMLElement | null = null;
  let languageChipsRowEl: HTMLElement | null = null;
  let loggedOutBannerEl: HTMLElement | null = null;

  let connectionsSectionEl: HTMLElement | null = null;
  let connectionButtonsRowEl: HTMLElement | null = null;
  let ankiGuideEl: HTMLElement | null = null;
  let ankiStepsListEl: HTMLOListElement | null = null;
  let ankiStatusEl: HTMLElement | null = null;
  let firefoxMobileNoticeEl: HTMLElement | null = null;

  let syncSectionEl: HTMLElement | null = null;
  let syncButtonEl: HTMLButtonElement | null = null;
  let syncStatusEl: HTMLElement | null = null;
  let syncWarningsEl: HTMLElement | null = null;

  let exportSectionEl: HTMLElement | null = null;
  let exportButtonsEl: HTMLElement | null = null;
  let spreadsheetTagsNoticeEl: HTMLElement | null = null;
  let includeNonDuoWrapEl: HTMLLabelElement | null = null;
  let includeNonDuoInputEl: HTMLInputElement | null = null;

  const renderState = (state: HomeState): void => {
    if (!rootEl) {
      return;
    }

    // 1. Top: Language Chooser & Logged-out Banner
    const showCourses = state.authenticated && state.courses.length > 0;
    setElementVisible(languageChooserEl, showCourses);
    if (languageChipsRowEl) {
      const chips: HTMLButtonElement[] = [];
      for (const course of state.courses) {
        const doc = languageChipsRowEl.ownerDocument;
        const btn = doc.createElement('button');
        btn.type = 'button';
        const isActive = state.activeCourse?.id === course.id;
        btn.className = isActive ? 'language-chip language-chip-active' : 'language-chip';
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        btn.dataset.courseId = course.id;
        btn.textContent = `${course.title} (${course.learningLanguage})`;
        btn.disabled = state.loading;
        btn.addEventListener('click', () => {
          void controller.selectCourse(course.id);
        });
        chips.push(btn);
      }
      languageChipsRowEl.replaceChildren(...chips);
    }

    setElementVisible(loggedOutBannerEl, state.initialized && !state.authenticated);
    if (loggedOutBannerEl) {
      loggedOutBannerEl.textContent =
        'You are currently logged out of Duolingo. Log into duolingo.com in this browser, then reopen Duovocab to load your courses and vocabulary.';
    }

    // 2. Connections Section
    const googleConnected = state.connections.googleSheetsConnected;
    const ankiConnected = state.connections.ankiConnectConnected;
    const allConnected = googleConnected && ankiConnected;
    const showConnections =
      state.initialized && !state.settings.hideHomeConnections && !allConnected;

    setElementVisible(connectionsSectionEl, showConnections);
    if (connectionButtonsRowEl) {
      const doc = connectionButtonsRowEl.ownerDocument;
      const buttons: HTMLButtonElement[] = [];

      if (!googleConnected) {
        const googleBtn = doc.createElement('button');
        googleBtn.id = 'btn-connect-google';
        googleBtn.type = 'button';
        googleBtn.className = 'btn-secondary';
        googleBtn.textContent = 'Connect Google Sheets';
        googleBtn.disabled = state.loading;
        googleBtn.addEventListener('click', () => {
          void controller.connectGoogle();
        });
        buttons.push(googleBtn);
      }

      if (!ankiConnected) {
        const ankiBtn = doc.createElement('button');
        ankiBtn.id = 'btn-connect-anki';
        ankiBtn.type = 'button';
        ankiBtn.className = 'btn-secondary';
        ankiBtn.textContent = 'Connect Anki';
        ankiBtn.disabled = state.loading;
        ankiBtn.addEventListener('click', () => {
          void controller.checkAnki();
        });
        buttons.push(ankiBtn);
      }

      connectionButtonsRowEl.replaceChildren(...buttons);
    }

    const showAnkiGuide = showConnections && !ankiConnected;
    setElementVisible(ankiGuideEl, showAnkiGuide);
    if (ankiStepsListEl) {
      const doc = ankiStepsListEl.ownerDocument;
      const steps: string[] = [
        'Desktop: Open Anki with the AnkiConnect add-on (code 2055492159) installed.',
      ];
      if (!state.platform.isIos) {
        steps.push('Android: Install and run the AnkiConnectDroid APK on your device.');
      }
      steps.push('Tap "Connect Anki" above to run a live connection check.');

      const items = steps.map((text) => {
        const li = doc.createElement('li');
        li.textContent = text;
        return li;
      });
      ankiStepsListEl.replaceChildren(...items);
    }

    if (ankiStatusEl) {
      const hasStatus = Boolean(state.ankiStatusMessage && state.ankiStatusMessage.trim().length > 0);
      setElementVisible(ankiStatusEl, showAnkiGuide && hasStatus);
      ankiStatusEl.textContent = state.ankiStatusMessage ?? '';
    }

    const showFirefoxNotice =
      showAnkiGuide &&
      state.platform.isFirefoxMobile &&
      !state.platform.isIos &&
      state.showAnkiGuide;
    setElementVisible(firefoxMobileNoticeEl, showFirefoxNotice);
    if (firefoxMobileNoticeEl) {
      firefoxMobileNoticeEl.textContent = showFirefoxNotice
        ? 'Firefox Mobile: Automatic Anki import requires the AnkiConnectDroid APK. Alternatively, use the .apkg export below for semi-automatic import into AnkiDroid.'
        : '';
    }

    // 3. Sync Section
    const anyConnected = state.initialized && (googleConnected || ankiConnected);
    setElementVisible(syncSectionEl, anyConnected);
    if (syncButtonEl) {
      syncButtonEl.disabled = state.loading;
    }
    if (syncStatusEl) {
      const hasSyncStatus = Boolean(state.syncStatusMessage && state.syncStatusMessage.trim().length > 0);
      setElementVisible(syncStatusEl, anyConnected && hasSyncStatus);
      syncStatusEl.textContent = state.syncStatusMessage ?? '';
    }
    if (syncWarningsEl) {
      const hasWarnings = state.warnings.length > 0;
      setElementVisible(syncWarningsEl, anyConnected && hasWarnings);
      syncWarningsEl.textContent = state.warnings.join(' ');
    }

    // 4. Export Section
    setElementVisible(exportSectionEl, state.initialized);
    if (exportButtonsEl) {
      const doc = exportButtonsEl.ownerDocument;
      const exportButtons: HTMLButtonElement[] = [];

      for (const option of state.settings.exportOptions) {
        if (!option.visible) {
          continue;
        }
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-secondary';
        btn.dataset.format = option.format;
        btn.textContent = EXPORT_FORMAT_LABELS[option.format];
        btn.disabled = state.loading;
        btn.addEventListener('click', () => {
          void controller.exportFormat(option.format);
        });
        exportButtons.push(btn);
      }

      exportButtonsEl.replaceChildren(...exportButtons);
    }

    setElementVisible(spreadsheetTagsNoticeEl, !googleConnected);
    setElementVisible(includeNonDuoWrapEl, googleConnected);
    setElementVisible(includeNonDuoInputEl, googleConnected);
    if (includeNonDuoInputEl) {
      includeNonDuoInputEl.checked = state.settings.includeNonDuolingoWords;
      includeNonDuoInputEl.disabled = state.loading;
    }
  };

  return {
    controller,

    mount(container: HTMLElement): void {
      const doc = container.ownerDocument;
      cleanupListeners = [];

      const root = doc.createElement('div');
      root.className = 'tab-panel home-view';

      // 1. Language Chooser & Logged-out Banner
      const langSection = doc.createElement('section');
      langSection.id = 'language-chooser';
      langSection.className = 'panel-section';
      langSection.hidden = true;

      const langHeading = doc.createElement('h2');
      langHeading.className = 'section-heading';
      langHeading.textContent = 'Course';

      const chipsRow = doc.createElement('div');
      chipsRow.className = 'language-chips-row';

      langSection.appendChild(langHeading);
      langSection.appendChild(chipsRow);

      const loggedOutBanner = doc.createElement('div');
      loggedOutBanner.id = 'logged-out-banner';
      loggedOutBanner.className = 'banner banner-warning is-hidden';
      loggedOutBanner.setAttribute('role', 'alert');
      loggedOutBanner.hidden = true;

      // 2. Connections Section
      const connectionsSection = doc.createElement('section');
      connectionsSection.id = 'home-connections';
      connectionsSection.className = 'panel-section is-hidden';
      connectionsSection.hidden = true;

      const connHeading = doc.createElement('h2');
      connHeading.className = 'section-heading';
      connHeading.textContent = 'Connections';

      const connBtnRow = doc.createElement('div');
      connBtnRow.className = 'btn-group-col';

      const ankiGuide = doc.createElement('div');
      ankiGuide.id = 'anki-guide';
      ankiGuide.className = 'panel-section';

      const ankiGuideTitle = doc.createElement('h3');
      ankiGuideTitle.className = 'subsection-heading';
      ankiGuideTitle.textContent = 'AnkiConnect Setup Guide';

      const ankiStepsList = doc.createElement('ol');
      ankiStepsList.className = 'caption-text';

      const ankiStatus = doc.createElement('p');
      ankiStatus.className = 'hint-text is-hidden';
      ankiStatus.hidden = true;

      const firefoxNotice = doc.createElement('div');
      firefoxNotice.id = 'firefox-mobile-notice';
      firefoxNotice.className = 'banner banner-info is-hidden';
      firefoxNotice.hidden = true;

      ankiGuide.appendChild(ankiGuideTitle);
      ankiGuide.appendChild(ankiStepsList);
      ankiGuide.appendChild(ankiStatus);
      ankiGuide.appendChild(firefoxNotice);

      connectionsSection.appendChild(connHeading);
      connectionsSection.appendChild(connBtnRow);
      connectionsSection.appendChild(ankiGuide);

      // 3. Sync Section
      const syncSection = doc.createElement('section');
      syncSection.id = 'home-sync-section';
      syncSection.className = 'panel-section is-hidden';
      syncSection.hidden = true;

      const syncHeading = doc.createElement('h2');
      syncHeading.className = 'section-heading-green';
      syncHeading.textContent = 'Sync';

      const syncButton = doc.createElement('button');
      syncButton.id = 'btn-sync';
      syncButton.type = 'button';
      syncButton.className = 'btn-primary';
      syncButton.textContent = 'Sync Vocabulary';
      const onSyncClick = (): void => {
        void controller.sync();
      };
      syncButton.addEventListener('click', onSyncClick);
      cleanupListeners.push(() => {
        syncButton.removeEventListener('click', onSyncClick);
      });

      const syncStatus = doc.createElement('p');
      syncStatus.className = 'caption-text is-hidden';
      syncStatus.hidden = true;

      const syncWarnings = doc.createElement('div');
      syncWarnings.className = 'banner banner-warning is-hidden';
      syncWarnings.hidden = true;

      syncSection.appendChild(syncHeading);
      syncSection.appendChild(syncButton);
      syncSection.appendChild(syncStatus);
      syncSection.appendChild(syncWarnings);

      // 4. Export Section
      const exportSection = doc.createElement('section');
      exportSection.className = 'panel-section is-hidden';
      exportSection.hidden = true;

      const exportHeading = doc.createElement('h2');
      exportHeading.className = 'section-heading';
      exportHeading.textContent = 'Export';

      const exportButtons = doc.createElement('div');
      exportButtons.id = 'export-buttons';
      exportButtons.className = 'btn-group-row';

      const tagsNotice = doc.createElement('div');
      tagsNotice.id = 'spreadsheet-tags-notice';
      tagsNotice.className = 'banner banner-info';
      tagsNotice.textContent = 'Connect Google Spreadsheet to add custom Anki tags.';

      const toggleWrap = doc.createElement('label');
      toggleWrap.id = 'toggle-include-non-duo-wrap';
      toggleWrap.className = 'toggle-row is-hidden';
      toggleWrap.hidden = true;

      const toggleInput = doc.createElement('input');
      toggleInput.id = 'toggle-include-non-duo';
      toggleInput.type = 'checkbox';
      toggleInput.className = 'checkbox-input is-hidden';
      toggleInput.hidden = true;

      const onToggleChange = (): void => {
        void controller.toggleIncludeNonDuolingo(toggleInput.checked);
      };
      toggleInput.addEventListener('change', onToggleChange);
      cleanupListeners.push(() => {
        toggleInput.removeEventListener('change', onToggleChange);
      });

      const toggleLabelText = doc.createElement('span');
      toggleLabelText.textContent = 'Also export non-Duolingo words';

      toggleWrap.appendChild(toggleInput);
      toggleWrap.appendChild(toggleLabelText);

      exportSection.appendChild(exportHeading);
      exportSection.appendChild(exportButtons);
      exportSection.appendChild(tagsNotice);
      exportSection.appendChild(toggleWrap);

      root.appendChild(langSection);
      root.appendChild(loggedOutBanner);
      root.appendChild(connectionsSection);
      root.appendChild(syncSection);
      root.appendChild(exportSection);

      rootEl = root;
      languageChooserEl = langSection;
      languageChipsRowEl = chipsRow;
      loggedOutBannerEl = loggedOutBanner;
      connectionsSectionEl = connectionsSection;
      connectionButtonsRowEl = connBtnRow;
      ankiGuideEl = ankiGuide;
      ankiStepsListEl = ankiStepsList;
      ankiStatusEl = ankiStatus;
      firefoxMobileNoticeEl = firefoxNotice;
      syncSectionEl = syncSection;
      syncButtonEl = syncButton;
      syncStatusEl = syncStatus;
      syncWarningsEl = syncWarnings;
      exportSectionEl = exportSection;
      exportButtonsEl = exportButtons;
      spreadsheetTagsNoticeEl = tagsNotice;
      includeNonDuoWrapEl = toggleWrap;
      includeNonDuoInputEl = toggleInput;

      container.appendChild(root);

      unsubscribe = controller.subscribe(renderState);
      renderState(controller.getState());
      void controller.init();
    },

    unmount(): void {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      for (const cleanup of cleanupListeners) {
        cleanup();
      }
      cleanupListeners = [];

      if (rootEl && rootEl.parentNode) {
        rootEl.parentNode.removeChild(rootEl);
      }

      rootEl = null;
      languageChooserEl = null;
      languageChipsRowEl = null;
      loggedOutBannerEl = null;
      connectionsSectionEl = null;
      connectionButtonsRowEl = null;
      ankiGuideEl = null;
      ankiStepsListEl = null;
      ankiStatusEl = null;
      firefoxMobileNoticeEl = null;
      syncSectionEl = null;
      syncButtonEl = null;
      syncStatusEl = null;
      syncWarningsEl = null;
      exportSectionEl = null;
      exportButtonsEl = null;
      spreadsheetTagsNoticeEl = null;
      includeNonDuoWrapEl = null;
      includeNonDuoInputEl = null;
    },
  };
}
