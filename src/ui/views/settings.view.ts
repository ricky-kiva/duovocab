import {
  SettingsController,
  type SettingsControllerDeps,
  type SettingsState,
} from '../../controllers/settings.controller';
import type { ControllerContext, TabView } from '../../controllers/types';
import type { ExportOptionConfig } from '../../models/settings';
import type { ExportFormat } from '../../models/vocab';

const FORMAT_LABELS: Readonly<Record<ExportFormat, string>> = {
  apkg: 'APKG (Anki Package)',
  csv: 'CSV (Comma-Separated)',
  xlsx: 'XLSX (Excel)',
  tsv: 'TSV (Tab-Separated)',
};

function setElementVisible(el: HTMLElement, visible: boolean): void {
  el.hidden = !visible;
  el.classList.toggle('is-hidden', !visible);
}

function areExportOptionsEqual(
  a: readonly ExportOptionConfig[] | null,
  b: readonly ExportOptionConfig[],
): boolean {
  if (!a || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.format !== b[i]!.format || a[i]!.visible !== b[i]!.visible) {
      return false;
    }
  }
  return true;
}

export class SettingsView implements TabView {
  private readonly controller: SettingsController;
  private container: HTMLElement | null = null;
  private rootEl: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private cleanups: Array<() => void> = [];
  private mounted = false;
  private renderedExportOptions: ExportOptionConfig[] | null = null;
  private renderedConnSignature: string | null = null;

  private statusBannerEl: HTMLElement | null = null;
  private chkSimplifyEl: HTMLInputElement | null = null;
  private chkDisableEl: HTMLInputElement | null = null;
  private inputAnkiDeckEl: HTMLInputElement | null = null;
  private exportListEl: HTMLUListElement | null = null;
  private chkHideHomeEl: HTMLInputElement | null = null;
  private settingsConnectionsEl: HTMLElement | null = null;
  private inputClientIdEl: HTMLInputElement | null = null;
  private redirectUrlEl: HTMLElement | null = null;
  private btnDisconnectGoogleEl: HTMLButtonElement | null = null;
  private btnDisconnectAnkiEl: HTMLButtonElement | null = null;
  private noAccountsEl: HTMLElement | null = null;

  constructor(ctx: ControllerContext, deps: SettingsControllerDeps = {}) {
    this.controller = new SettingsController(ctx, deps);
  }

  getController(): SettingsController {
    return this.controller;
  }

  mount(container: HTMLElement): void {
    this.unmount();

    const doc = container.ownerDocument;
    this.container = container;
    this.mounted = true;

    const root = doc.createElement('div');
    root.className = 'settings-view';

    // Status / feedback banner
    const statusBanner = doc.createElement('div');
    statusBanner.id = 'settings-status-banner';
    statusBanner.className = 'banner';
    statusBanner.setAttribute('role', 'status');
    setElementVisible(statusBanner, false);
    this.statusBannerEl = statusBanner;
    root.appendChild(statusBanner);

    // 1. Romanization section
    const romSection = doc.createElement('section');
    romSection.className = 'panel-section';

    const romHeading = doc.createElement('h2');
    romHeading.className = 'section-heading-green';
    romHeading.textContent = 'Romanization';
    romSection.appendChild(romHeading);

    const simplifyLabel = doc.createElement('label');
    simplifyLabel.className = 'toggle-row';
    const chkSimplify = doc.createElement('input');
    chkSimplify.id = 'chk-simplify-romanization';
    chkSimplify.type = 'checkbox';
    chkSimplify.className = 'checkbox-input';
    const simplifyText = doc.createElement('span');
    simplifyText.textContent = 'Simplify Korean romanization';
    simplifyLabel.appendChild(chkSimplify);
    simplifyLabel.appendChild(simplifyText);
    romSection.appendChild(simplifyLabel);
    this.chkSimplifyEl = chkSimplify;

    const simplifyNote = doc.createElement('p');
    simplifyNote.className = 'hint-text';
    simplifyNote.textContent =
      'Takes effect on next Sanitize or Sync. Existing Sheet and Anki entries are not retroactively rewritten.';
    romSection.appendChild(simplifyNote);

    const disableLabel = doc.createElement('label');
    disableLabel.className = 'toggle-row';
    const chkDisable = doc.createElement('input');
    chkDisable.id = 'chk-disable-romanization';
    chkDisable.type = 'checkbox';
    chkDisable.className = 'checkbox-input';
    const disableText = doc.createElement('span');
    disableText.textContent = 'Disable romanization';
    disableLabel.appendChild(chkDisable);
    disableLabel.appendChild(disableText);
    romSection.appendChild(disableLabel);
    this.chkDisableEl = chkDisable;

    const disableNote = doc.createElement('p');
    disableNote.className = 'hint-text';
    disableNote.textContent =
      'Words in Roman-script languages (such as Spanish, French, or German) omit romanization automatically.';
    romSection.appendChild(disableNote);

    root.appendChild(romSection);

    // 2. Anki & Export Options section
    const exportSection = doc.createElement('section');
    exportSection.className = 'panel-section';

    const exportHeading = doc.createElement('h2');
    exportHeading.className = 'section-heading';
    exportHeading.textContent = 'Anki & Export';
    exportSection.appendChild(exportHeading);

    const deckLabel = doc.createElement('label');
    deckLabel.className = 'field-label';
    deckLabel.htmlFor = 'input-anki-deck';
    deckLabel.textContent = 'Anki Deck Title';
    const inputDeck = doc.createElement('input');
    inputDeck.id = 'input-anki-deck';
    inputDeck.type = 'text';
    inputDeck.className = 'text-input';
    inputDeck.placeholder = 'Duovocab';
    deckLabel.appendChild(inputDeck);
    exportSection.appendChild(deckLabel);
    this.inputAnkiDeckEl = inputDeck;

    const exportListHeading = doc.createElement('h3');
    exportListHeading.className = 'subsection-heading';
    exportListHeading.textContent = 'Export Formats & Order';
    exportSection.appendChild(exportListHeading);

    const exportListHint = doc.createElement('p');
    exportListHint.className = 'hint-text';
    exportListHint.textContent =
      'Choose which export buttons appear on Home and reorder them. TSV is hidden by default.';
    exportSection.appendChild(exportListHint);

    const exportList = doc.createElement('ul');
    exportList.id = 'export-options-list';
    exportList.className = 'export-options-list';
    exportSection.appendChild(exportList);
    this.exportListEl = exportList;

    root.appendChild(exportSection);

    // 3. Connections Display section
    const connDisplaySection = doc.createElement('section');
    connDisplaySection.className = 'panel-section';

    const connDisplayHeading = doc.createElement('h2');
    connDisplayHeading.className = 'section-heading';
    connDisplayHeading.textContent = 'Connections Display';
    connDisplaySection.appendChild(connDisplayHeading);

    const hideHomeLabel = doc.createElement('label');
    hideHomeLabel.className = 'toggle-row';
    const chkHideHome = doc.createElement('input');
    chkHideHome.id = 'chk-hide-home-connections';
    chkHideHome.type = 'checkbox';
    chkHideHome.className = 'checkbox-input';
    const hideHomeText = doc.createElement('span');
    hideHomeText.textContent = 'Hide connection buttons on Home';
    hideHomeLabel.appendChild(chkHideHome);
    hideHomeLabel.appendChild(hideHomeText);
    connDisplaySection.appendChild(hideHomeLabel);
    this.chkHideHomeEl = chkHideHome;

    const settingsConnections = doc.createElement('div');
    settingsConnections.id = 'settings-connections';
    settingsConnections.className = 'btn-group-col';
    setElementVisible(settingsConnections, false);
    connDisplaySection.appendChild(settingsConnections);
    this.settingsConnectionsEl = settingsConnections;

    root.appendChild(connDisplaySection);

    // 4. Google OAuth Configuration section
    const oauthSection = doc.createElement('section');
    oauthSection.className = 'panel-section';

    const oauthHeading = doc.createElement('h2');
    oauthHeading.className = 'section-heading';
    oauthHeading.textContent = 'Google OAuth Configuration';
    oauthSection.appendChild(oauthHeading);

    const clientIdLabel = doc.createElement('label');
    clientIdLabel.className = 'field-label';
    clientIdLabel.htmlFor = 'input-google-client-id';
    clientIdLabel.textContent = 'Google OAuth Client ID';
    const inputClientId = doc.createElement('input');
    inputClientId.id = 'input-google-client-id';
    inputClientId.type = 'text';
    inputClientId.className = 'text-input';
    inputClientId.placeholder = 'Enter Google OAuth 2.0 Client ID';
    clientIdLabel.appendChild(inputClientId);
    oauthSection.appendChild(clientIdLabel);
    this.inputClientIdEl = inputClientId;

    const oauthNote = doc.createElement('p');
    oauthNote.className = 'hint-text';
    oauthNote.textContent =
      'Used for implicit browser OAuth2 sign-in. No client secret is required or stored.';
    oauthSection.appendChild(oauthNote);

    const redirectLabel = doc.createElement('div');
    redirectLabel.className = 'field-label';
    redirectLabel.textContent = 'Authorized Redirect URL';
    oauthSection.appendChild(redirectLabel);

    const redirectBox = doc.createElement('div');
    redirectBox.id = 'google-redirect-url';
    redirectBox.className = 'redirect-url-box';
    oauthSection.appendChild(redirectBox);
    this.redirectUrlEl = redirectBox;

    root.appendChild(oauthSection);

    // 5. Account Management section
    const accountSection = doc.createElement('section');
    accountSection.className = 'panel-section';

    const accountHeading = doc.createElement('h2');
    accountHeading.className = 'section-heading';
    accountHeading.textContent = 'Account Management';
    accountSection.appendChild(accountHeading);

    const accountActions = doc.createElement('div');
    accountActions.className = 'btn-group-col';

    const btnDisconnectGoogle = doc.createElement('button');
    btnDisconnectGoogle.id = 'btn-disconnect-google';
    btnDisconnectGoogle.type = 'button';
    btnDisconnectGoogle.className = 'btn-danger';
    btnDisconnectGoogle.textContent = 'Disconnect Google Sheets';
    setElementVisible(btnDisconnectGoogle, false);
    accountActions.appendChild(btnDisconnectGoogle);
    this.btnDisconnectGoogleEl = btnDisconnectGoogle;

    const btnDisconnectAnki = doc.createElement('button');
    btnDisconnectAnki.id = 'btn-disconnect-anki';
    btnDisconnectAnki.type = 'button';
    btnDisconnectAnki.className = 'btn-danger';
    btnDisconnectAnki.textContent = 'Disconnect AnkiConnect';
    setElementVisible(btnDisconnectAnki, false);
    accountActions.appendChild(btnDisconnectAnki);
    this.btnDisconnectAnkiEl = btnDisconnectAnki;

    const noAccounts = doc.createElement('p');
    noAccounts.className = 'hint-text';
    noAccounts.textContent = 'No connected accounts.';
    accountActions.appendChild(noAccounts);
    this.noAccountsEl = noAccounts;

    accountSection.appendChild(accountActions);
    root.appendChild(accountSection);

    // Wire events
    const onSimplifyChange = (): void => {
      void this.controller.updateSetting({ simplifyRomanization: chkSimplify.checked });
    };
    const onDisableChange = (): void => {
      void this.controller.updateSetting({ disableRomanization: chkDisable.checked });
    };
    const onDeckChange = (): void => {
      void this.controller.updateSetting({ ankiDeckTitle: inputDeck.value });
    };
    const onHideHomeChange = (): void => {
      void this.controller.updateSetting({ hideHomeConnections: chkHideHome.checked });
    };
    const onClientIdChange = (): void => {
      void this.controller.updateSetting({ googleClientId: inputClientId.value });
    };
    const onDisconnectGoogleClick = (): void => {
      void this.controller.disconnectGoogle();
    };
    const onDisconnectAnkiClick = (): void => {
      void this.controller.disconnectAnki();
    };
    const onExportListChange = (event: Event): void => {
      const target = event.target;
      if (!target || (target as Element).tagName !== 'INPUT') {
        return;
      }
      const input = target as HTMLInputElement;
      const format = input.dataset.format as ExportFormat | undefined;
      if (input.type === 'checkbox' && format) {
        void this.controller.toggleExportVisibility(format);
      }
    };
    const onExportListClick = (event: Event): void => {
      const target = event.target;
      if (!target || typeof (target as Element).closest !== 'function') {
        return;
      }
      const button = (target as Element).closest('button[data-action][data-format]') as HTMLButtonElement | null;
      if (!button || !exportList.contains(button)) {
        return;
      }
      const format = button.dataset.format as ExportFormat | undefined;
      const action = button.dataset.action;
      if (!format) {
        return;
      }
      if (action === 'move-up') {
        void this.controller.reorderExport(format, 'up');
      } else if (action === 'move-down') {
        void this.controller.reorderExport(format, 'down');
      }
    };
    const onSettingsConnectionsClick = (event: Event): void => {
      const target = event.target;
      if (!target || typeof (target as Element).closest !== 'function') {
        return;
      }
      const button = (target as Element).closest('button') as HTMLButtonElement | null;
      if (!button || !settingsConnections.contains(button)) {
        return;
      }
      if (button.id === 'btn-settings-connect-google') {
        void this.controller.connectGoogle();
      } else if (button.id === 'btn-settings-connect-anki') {
        void this.controller.connectAnki();
      }
    };

    chkSimplify.addEventListener('change', onSimplifyChange);
    chkDisable.addEventListener('change', onDisableChange);
    inputDeck.addEventListener('change', onDeckChange);
    chkHideHome.addEventListener('change', onHideHomeChange);
    inputClientId.addEventListener('change', onClientIdChange);
    btnDisconnectGoogle.addEventListener('click', onDisconnectGoogleClick);
    btnDisconnectAnki.addEventListener('click', onDisconnectAnkiClick);
    exportList.addEventListener('change', onExportListChange);
    exportList.addEventListener('click', onExportListClick);
    settingsConnections.addEventListener('click', onSettingsConnectionsClick);

    this.cleanups = [
      () => chkSimplify.removeEventListener('change', onSimplifyChange),
      () => chkDisable.removeEventListener('change', onDisableChange),
      () => inputDeck.removeEventListener('change', onDeckChange),
      () => chkHideHome.removeEventListener('change', onHideHomeChange),
      () => inputClientId.removeEventListener('change', onClientIdChange),
      () => btnDisconnectGoogle.removeEventListener('click', onDisconnectGoogleClick),
      () => btnDisconnectAnki.removeEventListener('click', onDisconnectAnkiClick),
      () => exportList.removeEventListener('change', onExportListChange),
      () => exportList.removeEventListener('click', onExportListClick),
      () => settingsConnections.removeEventListener('click', onSettingsConnectionsClick),
    ];

    this.rootEl = root;
    container.appendChild(root);

    this.unsubscribe = this.controller.subscribe((nextState) => {
      this.renderState(nextState);
    });

    this.renderState(this.controller.getState());
    void this.controller.init();
  }

  unmount(): void {
    this.mounted = false;
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups = [];
    this.renderedExportOptions = null;
    this.renderedConnSignature = null;
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
    this.rootEl = null;
    this.container = null;
    this.statusBannerEl = null;
    this.chkSimplifyEl = null;
    this.chkDisableEl = null;
    this.inputAnkiDeckEl = null;
    this.exportListEl = null;
    this.chkHideHomeEl = null;
    this.settingsConnectionsEl = null;
    this.inputClientIdEl = null;
    this.redirectUrlEl = null;
    this.btnDisconnectGoogleEl = null;
    this.btnDisconnectAnkiEl = null;
    this.noAccountsEl = null;
  }

  private renderState(state: SettingsState): void {
    if (!this.mounted || !this.container) {
      return;
    }
    const doc = this.container.ownerDocument;

    if (this.statusBannerEl) {
      if (state.errorMessage) {
        this.statusBannerEl.className = 'banner banner-error';
        this.statusBannerEl.setAttribute('role', 'alert');
        this.statusBannerEl.textContent = state.errorMessage;
        setElementVisible(this.statusBannerEl, true);
      } else if (state.statusMessage) {
        this.statusBannerEl.className = 'banner banner-success';
        this.statusBannerEl.setAttribute('role', 'status');
        this.statusBannerEl.textContent = state.statusMessage;
        setElementVisible(this.statusBannerEl, true);
      } else {
        this.statusBannerEl.textContent = '';
        setElementVisible(this.statusBannerEl, false);
      }
    }

    if (this.chkSimplifyEl) {
      this.chkSimplifyEl.checked = state.settings.simplifyRomanization;
    }

    if (this.chkDisableEl) {
      this.chkDisableEl.checked = state.settings.disableRomanization;
    }

    if (this.inputAnkiDeckEl) {
      this.inputAnkiDeckEl.value = state.settings.ankiDeckTitle;
    }

    if (this.chkHideHomeEl) {
      this.chkHideHomeEl.checked = state.settings.hideHomeConnections;
    }

    if (this.inputClientIdEl) {
      this.inputClientIdEl.value = state.settings.googleClientId ?? '';
      this.inputClientIdEl.placeholder = state.defaultGoogleClientId
        ? 'Using build default (override optional)'
        : 'Enter Google OAuth 2.0 Client ID';
    }

    if (this.redirectUrlEl) {
      this.redirectUrlEl.textContent = state.redirectUrl;
    }

    if (this.exportListEl && !areExportOptionsEqual(this.renderedExportOptions, state.settings.exportOptions)) {
      const options = state.settings.exportOptions;
      const activeEl = doc.activeElement;
      let focusedControl:
        | { readonly format: string; readonly kind: 'checkbox' | 'move-up' | 'move-down' }
        | null = null;
      if (activeEl instanceof HTMLElement && this.exportListEl.contains(activeEl)) {
        const format = activeEl.dataset.format;
        const action = activeEl.dataset.action;
        if (format) {
          if (action === 'move-up' || action === 'move-down') {
            focusedControl = { format, kind: action };
          } else if (activeEl.tagName === 'INPUT') {
            focusedControl = { format, kind: 'checkbox' };
          }
        }
      }

      const existingItems = new Map<ExportFormat, HTMLLIElement>();
      for (const child of Array.from(this.exportListEl.children)) {
        if (child instanceof HTMLLIElement && child.dataset.format) {
          existingItems.set(child.dataset.format as ExportFormat, child);
        }
      }

      const orderChanged =
        existingItems.size !== options.length ||
        Array.from(this.exportListEl.children).some(
          (child, i) => (child as HTMLElement).dataset.format !== options[i]?.format,
        );

      options.forEach((opt, idx) => {
        let li = existingItems.get(opt.format);
        if (!li) {
          li = doc.createElement('li');
          li.className = 'export-option-item';
          li.dataset.format = opt.format;

          const label = doc.createElement('label');
          label.className = 'toggle-row';

          const chk = doc.createElement('input');
          chk.type = 'checkbox';
          chk.className = 'checkbox-input';
          chk.dataset.format = opt.format;

          const textSpan = doc.createElement('span');
          textSpan.textContent = FORMAT_LABELS[opt.format];

          label.appendChild(chk);
          label.appendChild(textSpan);
          li.appendChild(label);

          const controls = doc.createElement('div');
          controls.className = 'export-option-controls';

          const btnUp = doc.createElement('button');
          btnUp.type = 'button';
          btnUp.className = 'btn-secondary btn-sm';
          btnUp.textContent = 'Up';
          btnUp.dataset.action = 'move-up';
          btnUp.dataset.format = opt.format;
          btnUp.setAttribute('aria-label', `Move ${opt.format.toUpperCase()} up`);

          const btnDown = doc.createElement('button');
          btnDown.type = 'button';
          btnDown.className = 'btn-secondary btn-sm';
          btnDown.textContent = 'Down';
          btnDown.dataset.action = 'move-down';
          btnDown.dataset.format = opt.format;
          btnDown.setAttribute('aria-label', `Move ${opt.format.toUpperCase()} down`);

          controls.appendChild(btnUp);
          controls.appendChild(btnDown);
          li.appendChild(controls);
          this.exportListEl!.appendChild(li);
        } else if (orderChanged) {
          this.exportListEl!.appendChild(li);
        }

        const chk = li.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
        if (chk) {
          chk.checked = opt.visible;
        }
        const btnUp = li.querySelector('button[data-action="move-up"]') as HTMLButtonElement | null;
        if (btnUp) {
          btnUp.disabled = idx === 0;
        }
        const btnDown = li.querySelector('button[data-action="move-down"]') as HTMLButtonElement | null;
        if (btnDown) {
          btnDown.disabled = idx === options.length - 1;
        }
      });

      if (focusedControl) {
        const selector =
          focusedControl.kind === 'checkbox'
            ? `input[type="checkbox"][data-format="${focusedControl.format}"]`
            : `button[data-action="${focusedControl.kind}"][data-format="${focusedControl.format}"]`;
        let targetEl = this.exportListEl.querySelector(selector) as HTMLElement | null;
        if (targetEl instanceof HTMLButtonElement && targetEl.disabled) {
          const fallbackKind = focusedControl.kind === 'move-up' ? 'move-down' : 'move-up';
          targetEl = this.exportListEl.querySelector(
            `button[data-action="${fallbackKind}"][data-format="${focusedControl.format}"]`,
          ) as HTMLElement | null;
        }
        if (targetEl && doc.activeElement !== targetEl) {
          targetEl.focus();
        }
      }

      this.renderedExportOptions = options.map((o) => ({ ...o }));
    }

    const connSignature = `${state.settings.hideHomeConnections}:${state.connections.googleSheetsConnected}:${state.connections.ankiConnectConnected}`;
    if (this.settingsConnectionsEl && this.renderedConnSignature !== connSignature) {
      this.renderedConnSignature = connSignature;
      this.settingsConnectionsEl.replaceChildren();
      if (state.settings.hideHomeConnections) {
        setElementVisible(this.settingsConnectionsEl, true);

        const hasDisconnectedGoogle = !state.connections.googleSheetsConnected;
        const hasDisconnectedAnki = !state.connections.ankiConnectConnected;

        if (hasDisconnectedGoogle) {
          const btnGoogle = doc.createElement('button');
          btnGoogle.id = 'btn-settings-connect-google';
          btnGoogle.type = 'button';
          btnGoogle.className = 'btn-secondary';
          btnGoogle.textContent = 'Connect Google Sheets';
          this.settingsConnectionsEl.appendChild(btnGoogle);
        }

        if (hasDisconnectedAnki) {
          const btnAnki = doc.createElement('button');
          btnAnki.id = 'btn-settings-connect-anki';
          btnAnki.type = 'button';
          btnAnki.className = 'btn-secondary';
          btnAnki.textContent = 'Connect AnkiConnect';
          this.settingsConnectionsEl.appendChild(btnAnki);
        }

        if (!hasDisconnectedGoogle && !hasDisconnectedAnki) {
          const allConnectedNote = doc.createElement('p');
          allConnectedNote.className = 'hint-text';
          allConnectedNote.textContent = 'All services are connected.';
          this.settingsConnectionsEl.appendChild(allConnectedNote);
        }
      } else {
        setElementVisible(this.settingsConnectionsEl, false);
      }
    }

    const googleConnected = state.connections.googleSheetsConnected;
    const ankiConnected = state.connections.ankiConnectConnected;

    if (this.btnDisconnectGoogleEl) {
      setElementVisible(this.btnDisconnectGoogleEl, googleConnected);
    }

    if (this.btnDisconnectAnkiEl) {
      setElementVisible(this.btnDisconnectAnkiEl, ankiConnected);
    }

    if (this.noAccountsEl) {
      setElementVisible(this.noAccountsEl, !googleConnected && !ankiConnected);
    }
  }
}

export function createSettingsView(
  ctx: ControllerContext,
  deps: SettingsControllerDeps = {},
): TabView {
  return new SettingsView(ctx, deps);
}
