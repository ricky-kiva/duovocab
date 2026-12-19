import {
  SettingsController,
  type SettingsState,
} from '../../controllers/settings.controller';
import type { ControllerContext, TabView } from '../../controllers/types';
import type { ExportOptionConfig } from '../../models/settings';
import type { ExportFormat } from '../../models/vocab';

const SVG_NS = 'http://www.w3.org/2000/svg';

function createArrowIcon(doc: Document, direction: 'up' | 'down'): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', direction === 'up' ? 'M3.5 10L8 5.5L12.5 10' : 'M3.5 6L8 10.5L12.5 6');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2.2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);

  return svg;
}

const FORMAT_LABELS: Readonly<Record<ExportFormat, string>> = {
  csv: 'CSV',
  xlsx: 'XLSX',
  apkg: 'APKG',
  tsv: 'TSV',
};

interface AccordionHandle {
  readonly id: string;
  readonly section: HTMLElement;
  readonly setExpanded: (expanded: boolean) => void;
  readonly cleanup: () => void;
}

function createAccordionSection(
  doc: Document,
  config: {
    readonly id: string;
    readonly panelId: string;
    readonly title: string;
    readonly onToggle: (id: string, expanded: boolean) => void;
  },
): { readonly handle: AccordionHandle; readonly panel: HTMLElement } {
  const section = doc.createElement('section');
  section.className = 'panel-section accordion';
  section.dataset.accordionId = config.id;

  const heading = doc.createElement('h2');
  heading.className = 'accordion-heading';

  const trigger = doc.createElement('button');
  trigger.type = 'button';
  trigger.className = 'accordion-trigger';
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', config.panelId);

  const titleSpan = doc.createElement('span');
  titleSpan.className = 'accordion-title';
  titleSpan.textContent = config.title;

  const chevronSpan = doc.createElement('span');
  chevronSpan.className = 'accordion-chevron';
  chevronSpan.setAttribute('aria-hidden', 'true');
  chevronSpan.textContent = '▾';

  trigger.appendChild(titleSpan);
  trigger.appendChild(chevronSpan);
  heading.appendChild(trigger);

  const panel = doc.createElement('div');
  panel.id = config.panelId;
  panel.className = 'accordion-panel';

  section.appendChild(heading);
  section.appendChild(panel);

  const setExpanded = (expanded: boolean): void => {
    trigger.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    panel.hidden = !expanded;
    section.classList.toggle('is-collapsed', !expanded);
  };

  const onClick = (): void => {
    const nextExpanded = trigger.getAttribute('aria-expanded') !== 'true';
    setExpanded(nextExpanded);
    config.onToggle(config.id, nextExpanded);
  };
  trigger.addEventListener('click', onClick);

  return {
    handle: {
      id: config.id,
      section,
      setExpanded,
      cleanup: () => trigger.removeEventListener('click', onClick),
    },
    panel,
  };
}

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
  private readonly ctx: ControllerContext;
  private readonly controller: SettingsController;
  private container: HTMLElement | null = null;
  private rootEl: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private cleanups: Array<() => void> = [];
  private mounted = false;
  private mountGeneration = 0;
  private renderedExportOptions: ExportOptionConfig[] | null = null;

  private statusBannerEl: HTMLElement | null = null;
  private romSectionEl: HTMLElement | null = null;
  private chkSimplifyEl: HTMLInputElement | null = null;
  private chkDisableEl: HTMLInputElement | null = null;
  private inputAnkiDeckEl: HTMLInputElement | null = null;
  private exportListEl: HTMLUListElement | null = null;
  private btnDisconnectGoogleEl: HTMLButtonElement | null = null;
  private btnDisconnectAnkiEl: HTMLButtonElement | null = null;
  private noAccountsEl: HTMLElement | null = null;

  constructor(ctx: ControllerContext) {
    this.ctx = ctx;
    this.controller = new SettingsController(ctx);
  }

  getController(): SettingsController {
    return this.controller;
  }

  refreshForCourse(): void {
    this.controller.refreshForCourse();
  }

  mount(container: HTMLElement): void {
    this.unmount();

    const doc = container.ownerDocument;
    this.container = container;
    this.mounted = true;
    const generation = ++this.mountGeneration;

    const toggledAccordions = new Set<string>();
    const accordions: AccordionHandle[] = [];
    const onAccordionToggle = (id: string, expanded: boolean): void => {
      toggledAccordions.add(id);
      void this.ctx.storageRepo.setAccordionState(id, expanded).catch(() => undefined);
    };

    const root = doc.createElement('div');
    root.className = 'settings-view';

    // Status / feedback banner (outside accordions so feedback stays visible)
    const statusBanner = doc.createElement('div');
    statusBanner.id = 'settings-status-banner';
    statusBanner.className = 'banner';
    statusBanner.setAttribute('role', 'status');
    setElementVisible(statusBanner, false);
    this.statusBannerEl = statusBanner;
    root.appendChild(statusBanner);

    // 1. Romanization accordion
    const romAccordion = createAccordionSection(doc, {
      id: 'settings.romanization',
      panelId: 'accordion-settings-romanization',
      title: 'Romanization',
      onToggle: onAccordionToggle,
    });
    accordions.push(romAccordion.handle);

    const simplifyLabel = doc.createElement('label');
    simplifyLabel.className = 'toggle-row';
    const chkSimplify = doc.createElement('input');
    chkSimplify.id = 'chk-simplify-romanization';
    chkSimplify.type = 'checkbox';
    chkSimplify.className = 'checkbox-input';
    const simplifyText = doc.createElement('span');
    simplifyText.textContent = 'Simplify romanization';
    simplifyLabel.appendChild(chkSimplify);
    simplifyLabel.appendChild(simplifyText);
    romAccordion.panel.appendChild(simplifyLabel);
    this.chkSimplifyEl = chkSimplify;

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
    romAccordion.panel.appendChild(disableLabel);
    this.chkDisableEl = chkDisable;

    const romNote = doc.createElement('p');
    romNote.className = 'hint-text';
    romNote.textContent = 'Applies on next Sanitize or Sync.';
    romAccordion.panel.appendChild(romNote);

    this.romSectionEl = romAccordion.handle.section;
    root.appendChild(romAccordion.handle.section);

    // 2. Anki accordion
    const ankiAccordion = createAccordionSection(doc, {
      id: 'settings.anki',
      panelId: 'accordion-settings-anki',
      title: 'Anki',
      onToggle: onAccordionToggle,
    });
    accordions.push(ankiAccordion.handle);

    const deckLabel = doc.createElement('label');
    deckLabel.className = 'field-label';
    deckLabel.htmlFor = 'input-anki-deck';
    deckLabel.textContent = 'Deck title';
    const inputDeck = doc.createElement('input');
    inputDeck.id = 'input-anki-deck';
    inputDeck.type = 'text';
    inputDeck.className = 'text-input';
    inputDeck.placeholder = 'Duovocab';
    deckLabel.appendChild(inputDeck);
    ankiAccordion.panel.appendChild(deckLabel);
    this.inputAnkiDeckEl = inputDeck;

    const deckHint = doc.createElement('p');
    deckHint.className = 'hint-text';
    deckHint.textContent = 'Used for sync and APKG export.';
    ankiAccordion.panel.appendChild(deckHint);

    root.appendChild(ankiAccordion.handle.section);

    // 3. Exports accordion
    const exportAccordion = createAccordionSection(doc, {
      id: 'settings.export',
      panelId: 'accordion-settings-export',
      title: 'Exports',
      onToggle: onAccordionToggle,
    });
    accordions.push(exportAccordion.handle);

    const exportListHint = doc.createElement('p');
    exportListHint.className = 'hint-text';
    exportListHint.textContent = 'Show and reorder Home export buttons.';
    exportAccordion.panel.appendChild(exportListHint);

    const exportList = doc.createElement('ul');
    exportList.id = 'export-options-list';
    exportList.className = 'export-options-list';
    exportAccordion.panel.appendChild(exportList);
    this.exportListEl = exportList;

    root.appendChild(exportAccordion.handle.section);

    // 4. Accounts accordion
    const accountsAccordion = createAccordionSection(doc, {
      id: 'settings.accounts',
      panelId: 'accordion-settings-accounts',
      title: 'Accounts',
      onToggle: onAccordionToggle,
    });
    accordions.push(accountsAccordion.handle);

    const accountActions = doc.createElement('div');
    accountActions.className = 'btn-group-col';

    const btnDisconnectGoogle = doc.createElement('button');
    btnDisconnectGoogle.id = 'btn-disconnect-google';
    btnDisconnectGoogle.type = 'button';
    btnDisconnectGoogle.className = 'btn-danger btn-title-case';
    btnDisconnectGoogle.textContent = 'Disconnect Google Sheets';
    setElementVisible(btnDisconnectGoogle, false);
    accountActions.appendChild(btnDisconnectGoogle);
    this.btnDisconnectGoogleEl = btnDisconnectGoogle;

    const btnDisconnectAnki = doc.createElement('button');
    btnDisconnectAnki.id = 'btn-disconnect-anki';
    btnDisconnectAnki.type = 'button';
    btnDisconnectAnki.className = 'btn-danger btn-title-case';
    btnDisconnectAnki.textContent = 'Disconnect Anki';
    setElementVisible(btnDisconnectAnki, false);
    accountActions.appendChild(btnDisconnectAnki);
    this.btnDisconnectAnkiEl = btnDisconnectAnki;

    const noAccounts = doc.createElement('p');
    noAccounts.className = 'hint-text';
    noAccounts.textContent = 'No accounts connected.';
    accountActions.appendChild(noAccounts);
    this.noAccountsEl = noAccounts;

    accountsAccordion.panel.appendChild(accountActions);
    root.appendChild(accountsAccordion.handle.section);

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

    chkSimplify.addEventListener('change', onSimplifyChange);
    chkDisable.addEventListener('change', onDisableChange);
    inputDeck.addEventListener('change', onDeckChange);
    btnDisconnectGoogle.addEventListener('click', onDisconnectGoogleClick);
    btnDisconnectAnki.addEventListener('click', onDisconnectAnkiClick);
    exportList.addEventListener('change', onExportListChange);
    exportList.addEventListener('click', onExportListClick);

    this.cleanups = [
      ...accordions.map((acc) => acc.cleanup),
      () => chkSimplify.removeEventListener('change', onSimplifyChange),
      () => chkDisable.removeEventListener('change', onDisableChange),
      () => inputDeck.removeEventListener('change', onDeckChange),
      () => btnDisconnectGoogle.removeEventListener('click', onDisconnectGoogleClick),
      () => btnDisconnectAnki.removeEventListener('click', onDisconnectAnkiClick),
      () => exportList.removeEventListener('change', onExportListChange),
      () => exportList.removeEventListener('click', onExportListClick),
    ];

    this.rootEl = root;
    container.appendChild(root);

    this.unsubscribe = this.controller.subscribe((nextState) => {
      this.renderState(nextState);
    });

    this.renderState(this.controller.getState());
    void this.controller.init();

    void this.ctx.storageRepo
      .getAccordionStates()
      .then((states) => {
        if (!this.mounted || this.mountGeneration !== generation) {
          return;
        }
        for (const acc of accordions) {
          if (toggledAccordions.has(acc.id)) {
            continue;
          }
          const persisted = states[acc.id];
          acc.setExpanded(typeof persisted === 'boolean' ? persisted : true);
        }
      })
      .catch(() => undefined);
  }

  unmount(): void {
    this.mounted = false;
    this.mountGeneration++;
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups = [];
    this.renderedExportOptions = null;
    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }
    this.rootEl = null;
    this.container = null;
    this.statusBannerEl = null;
    this.romSectionEl = null;
    this.chkSimplifyEl = null;
    this.chkDisableEl = null;
    this.inputAnkiDeckEl = null;
    this.exportListEl = null;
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

    if (this.romSectionEl) {
      setElementVisible(this.romSectionEl, state.isNonRomanCourse);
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
          btnUp.className = 'btn-secondary btn-sm export-order-btn';
          btnUp.dataset.action = 'move-up';
          btnUp.dataset.format = opt.format;
          const upLabel = `Move ${opt.format.toUpperCase()} up`;
          btnUp.setAttribute('aria-label', upLabel);
          btnUp.title = upLabel;
          btnUp.appendChild(createArrowIcon(doc, 'up'));

          const btnDown = doc.createElement('button');
          btnDown.type = 'button';
          btnDown.className = 'btn-secondary btn-sm export-order-btn';
          btnDown.dataset.action = 'move-down';
          btnDown.dataset.format = opt.format;
          const downLabel = `Move ${opt.format.toUpperCase()} down`;
          btnDown.setAttribute('aria-label', downLabel);
          btnDown.title = downLabel;
          btnDown.appendChild(createArrowIcon(doc, 'down'));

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

export function createSettingsView(ctx: ControllerContext): TabView {
  return new SettingsView(ctx);
}
