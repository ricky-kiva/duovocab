import {
  SettingsController,
  type SettingsState,
} from '../../controllers/settings.controller';
import type { ControllerContext, TabView } from '../../controllers/types';
import type { ExportOptionConfig } from '../../models/settings';
import type { ExportFormat } from '../../models/vocab';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SETTINGS_EXTERNAL_LINKS = {
  feedback: 'https://github.com/ricky-kiva/duovocab/issues/new',
  github: 'https://github.com/ricky-kiva/',
  linkedin: 'https://www.linkedin.com/in/ricky-fadel/',
  instagram: 'https://www.instagram.com/r.ckyslash/',
  coffee: 'https://ko-fi.com/rickyslash',
  author: 'https://rickyslash.my.id/',
} as const;

type IconName = 'github' | 'linkedin' | 'instagram' | 'coffee' | 'heart' | 'feedback';

function createExternalLink(doc: Document, href: string, className: string): HTMLAnchorElement {
  const link = doc.createElement('a');
  link.href = href;
  link.className = className;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function createIcon(doc: Document, name: IconName, size: number): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const addPath = (
    d: string,
    mode: 'fill' | 'stroke',
    strokeWidth = '2',
  ): void => {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    if (mode === 'fill') {
      path.setAttribute('fill', 'currentColor');
    } else {
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', strokeWidth);
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
    }
    svg.appendChild(path);
  };

  switch (name) {
    case 'github':
      addPath(
        'M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z',
        'fill',
      );
      break;
    case 'linkedin':
      addPath(
        'M19 3a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h14zM8.34 10.17H5.67V18h2.67v-7.83zM7 6.13a1.55 1.55 0 100 3.1 1.55 1.55 0 000-3.1zM18.33 13.4c0-2.46-1.31-3.6-3.06-3.6a2.65 2.65 0 00-2.39 1.32V10.17h-2.66V18h2.66v-4.21c0-1.11.21-2.18 1.58-2.18 1.35 0 1.37 1.26 1.37 2.25V18h2.5v-4.6z',
        'fill',
      );
      break;
    case 'instagram': {
      const rect = doc.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', '3');
      rect.setAttribute('y', '3');
      rect.setAttribute('width', '18');
      rect.setAttribute('height', '18');
      rect.setAttribute('rx', '5');
      rect.setAttribute('stroke', 'currentColor');
      rect.setAttribute('stroke-width', '2');
      svg.appendChild(rect);

      const lens = doc.createElementNS(SVG_NS, 'circle');
      lens.setAttribute('cx', '12');
      lens.setAttribute('cy', '12');
      lens.setAttribute('r', '4');
      lens.setAttribute('stroke', 'currentColor');
      lens.setAttribute('stroke-width', '2');
      svg.appendChild(lens);

      const dot = doc.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', '17.5');
      dot.setAttribute('cy', '6.5');
      dot.setAttribute('r', '1.15');
      dot.setAttribute('fill', 'currentColor');
      svg.appendChild(dot);
      break;
    }
    case 'coffee':
      addPath('M17 9h1a3 3 0 010 6h-1', 'stroke');
      addPath('M4 9h13v6a4 4 0 01-4 4H8a4 4 0 01-4-4V9z', 'stroke');
      addPath('M7 5v1.5M10.5 4v2.5M14 5v1.5', 'stroke', '1.8');
      break;
    case 'heart':
      addPath(
        'M12 20.6l-1.45-1.32C5.4 14.62 2 11.54 2 7.75 2 4.66 4.42 2.25 7.5 2.25c1.74 0 3.41.81 4.5 2.09a5.99 5.99 0 014.5-2.09C19.58 2.25 22 4.66 22 7.75c0 3.79-3.4 6.87-8.55 11.54L12 20.6z',
        'fill',
      );
      break;
    case 'feedback':
      addPath(
        'M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z',
        'stroke',
      );
      break;
  }

  return svg;
}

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

    // 5. Feedback & Support accordion
    const feedbackAccordion = createAccordionSection(doc, {
      id: 'settings.feedback',
      panelId: 'accordion-settings-feedback',
      title: 'Feedback & Support',
      onToggle: onAccordionToggle,
    });
    accordions.push(feedbackAccordion.handle);

    const feedbackLink = createExternalLink(
      doc,
      SETTINGS_EXTERNAL_LINKS.feedback,
      'btn-secondary btn-title-case feedback-link',
    );
    feedbackLink.id = 'btn-send-feedback';
    feedbackLink.appendChild(createIcon(doc, 'feedback', 16));
    const feedbackLabel = doc.createElement('span');
    feedbackLabel.textContent = 'Send Feedback';
    feedbackLink.appendChild(feedbackLabel);
    feedbackAccordion.panel.appendChild(feedbackLink);
    root.appendChild(feedbackAccordion.handle.section);

    // 6. Attribution accordion
    const attributionAccordion = createAccordionSection(doc, {
      id: 'settings.attribution',
      panelId: 'accordion-settings-attribution',
      title: 'Attribution',
      onToggle: onAccordionToggle,
    });
    accordions.push(attributionAccordion.handle);

    const attributionLayout = doc.createElement('div');
    attributionLayout.className = 'attribution-layout';

    const attributionActions = doc.createElement('div');
    attributionActions.className = 'attribution-actions';

    const socialsRow = doc.createElement('div');
    socialsRow.className = 'attribution-socials';
    const socialItems: ReadonlyArray<{
      readonly name: 'github' | 'linkedin' | 'instagram';
      readonly label: string;
      readonly href: string;
    }> = [
      { name: 'github', label: 'GitHub', href: SETTINGS_EXTERNAL_LINKS.github },
      { name: 'linkedin', label: 'LinkedIn', href: SETTINGS_EXTERNAL_LINKS.linkedin },
      { name: 'instagram', label: 'Instagram', href: SETTINGS_EXTERNAL_LINKS.instagram },
    ];
    for (const item of socialItems) {
      const iconLink = createExternalLink(doc, item.href, 'attribution-icon-link');
      iconLink.setAttribute('aria-label', item.label);
      iconLink.title = item.label;
      iconLink.appendChild(createIcon(doc, item.name, 18));
      socialsRow.appendChild(iconLink);
    }

    const divider = doc.createElement('span');
    divider.className = 'attribution-divider';
    divider.setAttribute('aria-hidden', 'true');

    const coffeeLink = createExternalLink(
      doc,
      SETTINGS_EXTERNAL_LINKS.coffee,
      'attribution-coffee-link',
    );
    coffeeLink.setAttribute('aria-label', 'Buy me a coffee on Ko-fi');
    coffeeLink.title = 'Buy me a coffee on Ko-fi';
    const coffeeText = doc.createElement('span');
    coffeeText.textContent = 'Buy me a';
    coffeeLink.appendChild(coffeeText);
    coffeeLink.appendChild(createIcon(doc, 'coffee', 16));

    attributionActions.appendChild(socialsRow);
    attributionActions.appendChild(divider);
    attributionActions.appendChild(coffeeLink);

    const creditLine = doc.createElement('p');
    creditLine.className = 'attribution-credit';
    creditLine.appendChild(doc.createTextNode('Made with '));
    const heartSpan = doc.createElement('span');
    heartSpan.className = 'attribution-heart';
    heartSpan.appendChild(createIcon(doc, 'heart', 14));
    creditLine.appendChild(heartSpan);
    creditLine.appendChild(doc.createTextNode(' by '));
    const authorLink = createExternalLink(
      doc,
      SETTINGS_EXTERNAL_LINKS.author,
      'inline-action-link attribution-author-link',
    );
    authorLink.textContent = 'Rickyslash';
    creditLine.appendChild(authorLink);

    attributionLayout.appendChild(attributionActions);
    attributionLayout.appendChild(creditLine);
    attributionAccordion.panel.appendChild(attributionLayout);
    root.appendChild(attributionAccordion.handle.section);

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
