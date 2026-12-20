import {
  parseTagList,
  SpreadsheetController,
  type SpreadsheetControllerDeps,
  type SpreadsheetState,
} from '../../controllers/spreadsheet.controller';
import type { ControllerContext, TabView } from '../../controllers/types';
import {
  getLanguageName,
  LANGUAGE_OPTIONS,
  type LanguageOption,
  type VocabEntry,
} from '../../models/vocab';
import type { RangeKind } from '../../services/spreadsheet.service';
import { createCourseFlagSvg } from '../components/flags';

export interface SpreadsheetViewDeps extends SpreadsheetControllerDeps {
  readonly controller?: SpreadsheetController;
}

function setElementVisible(el: HTMLElement, visible: boolean): void {
  el.hidden = !visible;
  el.classList.toggle('is-hidden', !visible);
}

function isSafeHttpsUrl(raw: string | undefined): raw is string {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function formatLanguageDisplay(code: string): string {
  const normalized = code.trim().toLowerCase();
  if (!normalized) {
    return '';
  }
  const name = getLanguageName(normalized);
  return `${name} (${normalized.toUpperCase()})`;
}

function isDuoTag(tag: string): boolean {
  return tag.trim().toLowerCase() === 'duo';
}

function getEditableTags(tags: readonly string[]): string[] {
  return tags.filter((tag) => !isDuoTag(tag));
}

function hasProtectedDuo(entry: VocabEntry): boolean {
  return entry.source === 'duolingo' || entry.tags.some(isDuoTag);
}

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

interface LanguageComboboxHandle {
  readonly root: HTMLElement;
  readonly getValue: () => string;
  readonly setValue: (code: string) => void;
  readonly setDisabled: (disabled: boolean) => void;
  readonly cleanup: () => void;
}

function createLanguageCombobox(
  doc: Document,
  config: {
    readonly idPrefix: string;
    readonly label: string;
    readonly initialCode: string;
    readonly onChange: (code: string) => void;
  },
): LanguageComboboxHandle {
  const wrapper = doc.createElement('div');
  wrapper.className = 'field-label import-language-combobox';

  const labelEl = doc.createElement('label');
  labelEl.htmlFor = `${config.idPrefix}-input`;
  labelEl.textContent = config.label;
  wrapper.appendChild(labelEl);

  const combobox = doc.createElement('div');
  combobox.className = 'combobox';

  const control = doc.createElement('div');
  control.className = 'combobox-control';

  const selectedFlag = doc.createElement('span');
  selectedFlag.className = 'combobox-selected-flag';
  selectedFlag.setAttribute('aria-hidden', 'true');
  selectedFlag.hidden = true;

  const input = doc.createElement('input');
  input.id = `${config.idPrefix}-input`;
  input.type = 'text';
  input.className = 'text-input combobox-input';
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', `${config.idPrefix}-listbox`);
  input.placeholder = 'Search language...';

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'combobox-toggle';
  toggleBtn.tabIndex = -1;
  toggleBtn.setAttribute('aria-label', `Toggle ${config.label} list`);
  toggleBtn.textContent = '▾';

  control.appendChild(selectedFlag);
  control.appendChild(input);
  control.appendChild(toggleBtn);

  const listbox = doc.createElement('ul');
  listbox.id = `${config.idPrefix}-listbox`;
  listbox.className = 'combobox-listbox';
  listbox.setAttribute('role', 'listbox');
  listbox.hidden = true;

  combobox.appendChild(control);
  combobox.appendChild(listbox);
  wrapper.appendChild(combobox);

  let selectedCode = config.initialCode.trim().toLowerCase();
  let isOpen = false;
  let activeIndex = -1;
  let filtered: readonly LanguageOption[] = LANGUAGE_OPTIONS;

  const renderSelectedFlag = (): void => {
    if (selectedCode) {
      selectedFlag.replaceChildren(createCourseFlagSvg(doc, selectedCode));
      selectedFlag.hidden = false;
      input.classList.add('has-flag');
    } else {
      selectedFlag.replaceChildren();
      selectedFlag.hidden = true;
      input.classList.remove('has-flag');
    }
  };

  input.value = formatLanguageDisplay(selectedCode);
  renderSelectedFlag();

  const setActiveDescendant = (): void => {
    if (isOpen && activeIndex >= 0 && activeIndex < filtered.length) {
      input.setAttribute('aria-activedescendant', `${config.idPrefix}-opt-${activeIndex}`);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  };

  const renderOptions = (): void => {
    const frag = doc.createDocumentFragment();
    if (filtered.length === 0) {
      const emptyLi = doc.createElement('li');
      emptyLi.className = 'combobox-empty';
      emptyLi.setAttribute('role', 'option');
      emptyLi.setAttribute('aria-disabled', 'true');
      emptyLi.textContent = 'No matching languages';
      frag.appendChild(emptyLi);
    } else {
      filtered.forEach((opt, idx) => {
        const li = doc.createElement('li');
        li.id = `${config.idPrefix}-opt-${idx}`;
        li.className = 'combobox-option combobox-option--with-flag';
        li.setAttribute('role', 'option');
        li.dataset.code = opt.code;
        const isSelected = opt.code === selectedCode;
        const isActive = idx === activeIndex;
        li.classList.toggle('is-selected', isSelected);
        li.classList.toggle('is-active', isActive);
        li.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        const labelSpan = doc.createElement('span');
        labelSpan.textContent = `${opt.name} (${opt.code.toUpperCase()})`;
        li.replaceChildren(createCourseFlagSvg(doc, opt.code), labelSpan);
        frag.appendChild(li);
      });
    }
    listbox.replaceChildren(frag);
    setActiveDescendant();
  };

  const openList = (query?: string): void => {
    if (input.disabled) {
      return;
    }
    const q = (query ?? '').trim().toLowerCase();
    filtered = q
      ? LANGUAGE_OPTIONS.filter(
          (opt) =>
            opt.name.toLowerCase().includes(q) ||
            opt.code.toLowerCase().includes(q) ||
            `${opt.name} (${opt.code})`.toLowerCase().includes(q),
        )
      : LANGUAGE_OPTIONS;

    const selectedIdx = filtered.findIndex((opt) => opt.code === selectedCode);
    activeIndex = selectedIdx >= 0 ? selectedIdx : filtered.length > 0 ? 0 : -1;
    isOpen = true;
    listbox.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    renderOptions();
  };

  const closeList = (restoreText: boolean): void => {
    if (!isOpen && !restoreText) {
      return;
    }
    isOpen = false;
    listbox.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (restoreText) {
      input.value = formatLanguageDisplay(selectedCode);
    }
  };

  const selectOption = (opt: LanguageOption): void => {
    selectedCode = opt.code;
    input.value = formatLanguageDisplay(opt.code);
    renderSelectedFlag();
    closeList(false);
    config.onChange(opt.code);
  };

  const onFocus = (): void => {
    openList('');
  };
  const onClick = (): void => {
    if (!isOpen) {
      openList('');
    }
  };
  const onInput = (): void => {
    openList(input.value);
  };
  const onToggleMouseDown = (event: Event): void => {
    event.preventDefault();
  };
  const onToggleClick = (): void => {
    if (isOpen) {
      closeList(true);
    } else {
      input.focus();
      openList('');
    }
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isOpen) {
        openList('');
        return;
      }
      if (filtered.length > 0) {
        activeIndex = (activeIndex + 1) % filtered.length;
        renderOptions();
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) {
        openList('');
        return;
      }
      if (filtered.length > 0) {
        activeIndex = (activeIndex - 1 + filtered.length) % filtered.length;
        renderOptions();
      }
    } else if (event.key === 'Enter') {
      if (isOpen && activeIndex >= 0 && activeIndex < filtered.length) {
        event.preventDefault();
        selectOption(filtered[activeIndex]!);
      }
    } else if (event.key === 'Escape') {
      if (isOpen) {
        event.preventDefault();
        closeList(true);
      }
    }
  };
  const onListboxMouseDown = (event: Event): void => {
    const target = event.target as Element | null;
    const option = target?.closest?.('li.combobox-option[data-code]') as HTMLLIElement | null;
    if (!option || !listbox.contains(option)) {
      return;
    }
    event.preventDefault();
    const code = option.dataset.code;
    const match = LANGUAGE_OPTIONS.find((opt) => opt.code === code);
    if (match) {
      selectOption(match);
    }
  };
  const onFocusOut = (event: FocusEvent): void => {
    const nextTarget = event.relatedTarget as Node | null;
    if (isOpen && (!nextTarget || !combobox.contains(nextTarget))) {
      closeList(true);
    }
  };
  const onDocMouseDown = (event: Event): void => {
    if (isOpen && !combobox.contains(event.target as Node | null)) {
      closeList(true);
    }
  };

  input.addEventListener('focus', onFocus);
  input.addEventListener('click', onClick);
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeyDown);
  toggleBtn.addEventListener('mousedown', onToggleMouseDown);
  toggleBtn.addEventListener('click', onToggleClick);
  listbox.addEventListener('mousedown', onListboxMouseDown);
  combobox.addEventListener('focusout', onFocusOut);
  doc.addEventListener('mousedown', onDocMouseDown);

  return {
    root: wrapper,
    getValue: () => selectedCode,
    setValue: (code: string) => {
      selectedCode = code.trim().toLowerCase();
      renderSelectedFlag();
      if (!isOpen) {
        input.value = formatLanguageDisplay(selectedCode);
      }
    },
    setDisabled: (disabled: boolean) => {
      input.disabled = disabled;
      toggleBtn.disabled = disabled;
      if (disabled && isOpen) {
        closeList(true);
      }
    },
    cleanup: () => {
      input.removeEventListener('focus', onFocus);
      input.removeEventListener('click', onClick);
      input.removeEventListener('input', onInput);
      input.removeEventListener('keydown', onKeyDown);
      toggleBtn.removeEventListener('mousedown', onToggleMouseDown);
      toggleBtn.removeEventListener('click', onToggleClick);
      listbox.removeEventListener('mousedown', onListboxMouseDown);
      combobox.removeEventListener('focusout', onFocusOut);
      doc.removeEventListener('mousedown', onDocMouseDown);
    },
  };
}

export class SpreadsheetView implements TabView {
  private readonly ctx: ControllerContext;
  readonly controller: SpreadsheetController;
  private container: HTMLElement | null = null;
  private rootEl: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private cleanups: Array<() => void> = [];
  private initialLoadPromise: Promise<void> | null = null;
  private mounted = false;
  private mountGeneration = 0;

  private sanitizeBtn: HTMLButtonElement | null = null;
  private fillRomBtn: HTMLButtonElement | null = null;
  private openSheetBtn: HTMLButtonElement | null = null;
  private bulkIndexNoteEl: HTMLElement | null = null;
  private importInput: HTMLInputElement | null = null;
  private sourceLangCombo: LanguageComboboxHandle | null = null;
  private targetLangCombo: LanguageComboboxHandle | null = null;
  private downloadTemplateCsvBtn: HTMLButtonElement | null = null;
  private downloadTemplateXlsxBtn: HTMLButtonElement | null = null;
  private bulkTagForm: HTMLFormElement | null = null;
  private bulkKindSelect: HTMLSelectElement | null = null;
  private bulkStartInput: HTMLInputElement | null = null;
  private bulkEndInput: HTMLInputElement | null = null;
  private bulkTagsInput: HTMLInputElement | null = null;
  private bulkSubmitBtn: HTMLButtonElement | null = null;
  private bulkRemoveBtn: HTMLButtonElement | null = null;
  private bannerEl: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;
  private sheetLinkEl: HTMLAnchorElement | null = null;
  private tableEl: HTMLTableElement | null = null;
  private theadRowEl: HTMLTableRowElement | null = null;
  private tbodyEl: HTMLTableSectionElement | null = null;
  private lastCourseKey: string | null = null;
  private lastTableEntries: readonly VocabEntry[] | null = null;
  private lastIncludeRomanizationColumn: boolean | null = null;
  private lastHasLoaded: boolean | null = null;
  private lastHeaderIncludeRomanizationColumn: boolean | null = null;

  constructor(ctx: ControllerContext, deps: SpreadsheetViewDeps = {}) {
    this.ctx = ctx;
    this.controller = deps.controller ?? new SpreadsheetController(ctx, deps);
  }

  whenReady(): Promise<void> {
    return this.initialLoadPromise ?? Promise.resolve();
  }

  refreshForCourse(): void {
    void this.controller.refreshForCourse();
  }

  mount(container: HTMLElement): void {
    this.unmount();
    this.container = container;
    this.mounted = true;
    const generation = ++this.mountGeneration;
    const doc = container.ownerDocument ?? document;

    const toggledAccordions = new Set<string>();
    const accordions: AccordionHandle[] = [];
    const onAccordionToggle = (id: string, expanded: boolean): void => {
      toggledAccordions.add(id);
      void this.ctx.storageRepo.setAccordionState(id, expanded).catch(() => undefined);
    };

    const root = doc.createElement('div');
    root.className = 'spreadsheet-view';

    // 1. Actions accordion
    const actionsAccordion = createAccordionSection(doc, {
      id: 'spreadsheet.actions',
      panelId: 'accordion-spreadsheet-actions',
      title: 'Actions',
      onToggle: onAccordionToggle,
    });
    accordions.push(actionsAccordion.handle);

    const toolbar = doc.createElement('div');
    toolbar.className = 'spreadsheet-actions-row';

    const sanitizeBtn = doc.createElement('button');
    sanitizeBtn.id = 'btn-sanitize';
    sanitizeBtn.type = 'button';
    sanitizeBtn.className = 'btn-primary';
    sanitizeBtn.textContent = 'Sanitize';

    const fillRomBtn = doc.createElement('button');
    fillRomBtn.id = 'btn-fill-romanization';
    fillRomBtn.type = 'button';
    fillRomBtn.className = 'btn-secondary';
    fillRomBtn.textContent = 'Fill Romanization';

    const openSheetBtn = doc.createElement('button');
    openSheetBtn.id = 'btn-open-sheet';
    openSheetBtn.type = 'button';
    openSheetBtn.className = 'btn-secondary';
    openSheetBtn.textContent = 'Open';
    openSheetBtn.setAttribute('aria-label', 'Open Google Sheet');
    openSheetBtn.title = 'Open Google Sheet';

    toolbar.appendChild(sanitizeBtn);
    toolbar.appendChild(fillRomBtn);
    toolbar.appendChild(openSheetBtn);
    actionsAccordion.panel.appendChild(toolbar);

    // 2. Import accordion
    const importAccordion = createAccordionSection(doc, {
      id: 'spreadsheet.import',
      panelId: 'accordion-spreadsheet-import',
      title: 'Import',
      onToggle: onAccordionToggle,
    });
    accordions.push(importAccordion.handle);

    const initialState = this.controller.getState();
    const initialFrom = initialState.fromLanguage ?? 'en';
    const initialTarget = initialState.learningLanguage ?? 'ko';

    const importLangRow = doc.createElement('div');
    importLangRow.className = 'import-language-row';

    const sourceLangCombo = createLanguageCombobox(doc, {
      idPrefix: 'import-source-language',
      label: 'Source',
      initialCode: initialFrom,
      onChange: () => undefined,
    });
    const targetLangCombo = createLanguageCombobox(doc, {
      idPrefix: 'import-target-language',
      label: 'Target',
      initialCode: initialTarget,
      onChange: () => undefined,
    });
    importLangRow.appendChild(sourceLangCombo.root);
    importLangRow.appendChild(targetLangCombo.root);

    const filePickerRow = doc.createElement('div');
    filePickerRow.className = 'file-picker-row';

    const importInput = doc.createElement('input');
    importInput.id = 'input-import-file';
    importInput.type = 'file';
    importInput.accept = '.csv,.tsv,.xlsx,.xls';
    importInput.className = 'file-input-visually-hidden';
    importInput.setAttribute('aria-describedby', 'import-file-exts');

    const filePickerLabel = doc.createElement('label');
    filePickerLabel.htmlFor = 'input-import-file';
    filePickerLabel.className = 'btn-secondary btn-sm file-picker-btn';
    filePickerLabel.textContent = 'Choose File';

    const extsSpan = doc.createElement('span');
    extsSpan.id = 'import-file-exts';
    extsSpan.className = 'file-picker-exts caption-text';
    extsSpan.textContent = '.csv, .tsv, .xlsx, .xls';

    filePickerRow.appendChild(importInput);
    filePickerRow.appendChild(filePickerLabel);
    filePickerRow.appendChild(extsSpan);

    const templateRow = doc.createElement('div');
    templateRow.className = 'template-links-row caption-text';
    const templatePrefix = doc.createElement('span');
    templatePrefix.textContent = 'Download template: ';

    const openParenCsv = doc.createTextNode('(');
    const downloadTemplateCsvBtn = doc.createElement('button');
    downloadTemplateCsvBtn.id = 'btn-download-template';
    downloadTemplateCsvBtn.type = 'button';
    downloadTemplateCsvBtn.className = 'inline-action-btn template-download-link template-link';
    downloadTemplateCsvBtn.textContent = '.csv';
    const closeParenCsv = doc.createTextNode(') (');

    const downloadTemplateXlsxBtn = doc.createElement('button');
    downloadTemplateXlsxBtn.id = 'btn-download-template-xlsx';
    downloadTemplateXlsxBtn.type = 'button';
    downloadTemplateXlsxBtn.className = 'inline-action-btn template-download-link template-link';
    downloadTemplateXlsxBtn.textContent = '.xlsx';
    const closeParenXlsx = doc.createTextNode(')');

    templateRow.appendChild(templatePrefix);
    templateRow.appendChild(openParenCsv);
    templateRow.appendChild(downloadTemplateCsvBtn);
    templateRow.appendChild(closeParenCsv);
    templateRow.appendChild(downloadTemplateXlsxBtn);
    templateRow.appendChild(closeParenXlsx);

    // Subtle unobtrusive notice inside the Import section
    const importNotice = doc.createElement('p');
    importNotice.className = 'caption-text import-notice';
    importNotice.textContent =
      'Named Excel sheets (e.g. EN → KO) override language selections.';

    importAccordion.panel.appendChild(importLangRow);
    importAccordion.panel.appendChild(filePickerRow);
    importAccordion.panel.appendChild(templateRow);
    importAccordion.panel.appendChild(importNotice);

    // 3. Bulk Tagging accordion
    const bulkAccordion = createAccordionSection(doc, {
      id: 'spreadsheet.bulkTag',
      panelId: 'accordion-spreadsheet-bulk-tag',
      title: 'Bulk Tagging',
      onToggle: onAccordionToggle,
    });
    accordions.push(bulkAccordion.handle);

    const bulkForm = doc.createElement('form');
    bulkForm.id = 'bulk-tag-form';
    bulkForm.className = 'bulk-tag-form';

    const kindLabel = doc.createElement('label');
    kindLabel.className = 'field-label';
    kindLabel.textContent = 'Range Type';
    const kindSelect = doc.createElement('select');
    kindSelect.id = 'bulk-tag-kind';
    kindSelect.className = 'select-input';
    const rangeOptions: ReadonlyArray<{ readonly value: RangeKind; readonly label: string }> = [
      { value: 'index', label: 'Index (row)' },
      { value: 'word', label: 'Word' },
      { value: 'translation', label: 'Translation' },
    ];
    for (const opt of rangeOptions) {
      const optionEl = doc.createElement('option');
      optionEl.value = opt.value;
      optionEl.textContent = opt.label;
      kindSelect.appendChild(optionEl);
    }
    kindLabel.appendChild(kindSelect);

    const tagsLabel = doc.createElement('label');
    tagsLabel.className = 'field-label';
    tagsLabel.textContent = 'Tags (comma-separated)';
    const tagsInput = doc.createElement('input');
    tagsInput.id = 'bulk-tag-tags';
    tagsInput.type = 'text';
    tagsInput.className = 'text-input';
    tagsInput.placeholder = 'e.g. unit1, core';
    tagsLabel.appendChild(tagsInput);

    const startLabel = doc.createElement('label');
    startLabel.className = 'field-label';
    startLabel.textContent = 'Start';
    const startInput = doc.createElement('input');
    startInput.id = 'bulk-tag-start';
    startInput.type = 'text';
    startInput.className = 'text-input';
    startInput.value = '';
    startInput.placeholder = 'Start row (≥ 2)';
    startLabel.appendChild(startInput);

    const endLabel = doc.createElement('label');
    endLabel.className = 'field-label';
    endLabel.textContent = 'End';
    const endInput = doc.createElement('input');
    endInput.id = 'bulk-tag-end';
    endInput.type = 'text';
    endInput.className = 'text-input';
    endInput.placeholder = 'End row (≥ 2)';
    endLabel.appendChild(endInput);

    const bulkActions = doc.createElement('div');
    bulkActions.className = 'bulk-tag-actions full-span';

    const bulkSubmitBtn = doc.createElement('button');
    bulkSubmitBtn.id = 'btn-bulk-tag';
    bulkSubmitBtn.type = 'submit';
    bulkSubmitBtn.className = 'btn-secondary';
    bulkSubmitBtn.textContent = 'Add Tags';

    const bulkRemoveBtn = doc.createElement('button');
    bulkRemoveBtn.id = 'btn-bulk-remove-tag';
    bulkRemoveBtn.type = 'button';
    bulkRemoveBtn.className = 'btn-secondary';
    bulkRemoveBtn.textContent = 'Remove Tags';

    bulkActions.appendChild(bulkSubmitBtn);
    bulkActions.appendChild(bulkRemoveBtn);

    const bulkIndexNote = doc.createElement('p');
    bulkIndexNote.id = 'bulk-tag-index-note';
    bulkIndexNote.className = 'caption-text full-span bulk-tag-note';
    bulkIndexNote.textContent = 'Starts at row 2 (row 1 contains column headers).';

    bulkForm.appendChild(kindLabel);
    bulkForm.appendChild(tagsLabel);
    bulkForm.appendChild(startLabel);
    bulkForm.appendChild(endLabel);
    bulkForm.appendChild(bulkActions);
    bulkForm.appendChild(bulkIndexNote);

    bulkAccordion.panel.appendChild(bulkForm);

    // 4. Status / Warning / Error Banner (outside accordions so feedback stays visible)
    const bannerEl = doc.createElement('div');
    bannerEl.id = 'spreadsheet-banner';
    bannerEl.className = 'banner is-hidden';
    bannerEl.setAttribute('role', 'status');
    bannerEl.setAttribute('aria-live', 'polite');
    bannerEl.hidden = true;

    // 5. Entries table accordion
    const entriesAccordion = createAccordionSection(doc, {
      id: 'spreadsheet.entries',
      panelId: 'accordion-spreadsheet-entries',
      title: 'Entries',
      onToggle: onAccordionToggle,
    });
    accordions.push(entriesAccordion.handle);

    const tableHeaderRow = doc.createElement('div');
    tableHeaderRow.className = 'spreadsheet-meta-row';

    const summaryEl = doc.createElement('p');
    summaryEl.id = 'spreadsheet-summary';
    summaryEl.className = 'caption-text';
    summaryEl.textContent = 'Loading vocabulary...';

    const sheetLinkEl = doc.createElement('a');
    sheetLinkEl.id = 'link-open-sheet';
    sheetLinkEl.className = 'caption-text is-hidden';
    sheetLinkEl.textContent = 'Open Google Sheet';
    sheetLinkEl.target = '_blank';
    sheetLinkEl.rel = 'noopener noreferrer';
    sheetLinkEl.hidden = true;

    tableHeaderRow.appendChild(summaryEl);
    tableHeaderRow.appendChild(sheetLinkEl);

    const tableWrap = doc.createElement('div');
    tableWrap.className = 'spreadsheet-table-wrap';

    const tableEl = doc.createElement('table');
    tableEl.id = 'spreadsheet-table';
    tableEl.className = 'spreadsheet-table';

    const thead = doc.createElement('thead');
    const theadRow = doc.createElement('tr');
    thead.appendChild(theadRow);

    const tbody = doc.createElement('tbody');
    tableEl.appendChild(thead);
    tableEl.appendChild(tbody);
    tableWrap.appendChild(tableEl);

    entriesAccordion.panel.appendChild(tableHeaderRow);
    entriesAccordion.panel.appendChild(tableWrap);

    root.appendChild(actionsAccordion.handle.section);
    root.appendChild(importAccordion.handle.section);
    root.appendChild(bulkAccordion.handle.section);
    root.appendChild(bannerEl);
    root.appendChild(entriesAccordion.handle.section);

    this.rootEl = root;
    this.sanitizeBtn = sanitizeBtn;
    this.fillRomBtn = fillRomBtn;
    this.openSheetBtn = openSheetBtn;
    this.bulkIndexNoteEl = bulkIndexNote;
    this.importInput = importInput;
    this.sourceLangCombo = sourceLangCombo;
    this.targetLangCombo = targetLangCombo;
    this.downloadTemplateCsvBtn = downloadTemplateCsvBtn;
    this.downloadTemplateXlsxBtn = downloadTemplateXlsxBtn;
    this.bulkTagForm = bulkForm;
    this.bulkKindSelect = kindSelect;
    this.bulkStartInput = startInput;
    this.bulkEndInput = endInput;
    this.bulkTagsInput = tagsInput;
    this.bulkSubmitBtn = bulkSubmitBtn;
    this.bulkRemoveBtn = bulkRemoveBtn;
    this.bannerEl = bannerEl;
    this.summaryEl = summaryEl;
    this.sheetLinkEl = sheetLinkEl;
    this.tableEl = tableEl;
    this.theadRowEl = theadRow;
    this.tbodyEl = tbody;

    const onSanitizeClick = (): void => {
      void this.controller.sanitize();
    };
    const onFillRomClick = (): void => {
      void this.controller.fillRomanization();
    };
    const onOpenSheetClick = (): void => {
      const url = this.controller.getState().spreadsheetUrl;
      if (isSafeHttpsUrl(url)) {
        const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
        win?.open(url, '_blank', 'noopener,noreferrer');
      }
    };
    const onDownloadCsvClick = (): void => {
      void this.controller.downloadTemplate('csv');
    };
    const onDownloadXlsxClick = (): void => {
      void this.controller.downloadTemplate('xlsx');
    };
    const onImportChange = (): void => {
      const file = importInput.files?.[0];
      if (!file) {
        return;
      }
      const fromLanguage = sourceLangCombo.getValue();
      const learningLanguage = targetLangCombo.getValue();
      void this.controller.importFile(file, { fromLanguage, learningLanguage }).finally(() => {
        importInput.value = '';
      });
    };
    const onKindChange = (): void => {
      const kind = (kindSelect.value as RangeKind) || 'index';
      const isIndex = kind === 'index';
      startInput.placeholder = isIndex ? 'Start row (≥ 2)' : 'Start';
      endInput.placeholder = isIndex ? 'End row (≥ 2)' : 'End';
      setElementVisible(bulkIndexNote, isIndex);
    };
    const onBulkSubmit = (event: Event): void => {
      event.preventDefault();
      const kind = (kindSelect.value as RangeKind) || 'index';
      void this.controller.bulkTag(
        {
          kind,
          start: startInput.value,
          end: endInput.value,
        },
        tagsInput.value,
      );
    };
    const onBulkRemoveClick = (): void => {
      const kind = (kindSelect.value as RangeKind) || 'index';
      void this.controller.bulkRemoveTags(
        {
          kind,
          start: startInput.value,
          end: endInput.value,
        },
        tagsInput.value,
      );
    };

    const onTbodyChange = (event: Event): void => {
      const target = event.target;
      if (!target || (target as Element).tagName !== 'INPUT') {
        return;
      }
      const input = target as HTMLInputElement;
      if (!input.classList.contains('spreadsheet-cell-input')) {
        return;
      }
      const tr = input.closest('tr[data-row-index]') as HTMLTableRowElement | null;
      if (!tr || !tbody.contains(tr)) {
        return;
      }
      const rowIndex = Number(tr.dataset.rowIndex);
      if (!Number.isInteger(rowIndex) || rowIndex < 0) {
        return;
      }
      const entry = this.controller.getState().entries[rowIndex];
      if (!entry) {
        return;
      }

      const field = input.dataset.field;
      if (field === 'word') {
        if (input.value.trim() !== entry.word) {
          void this.controller.updateRow(rowIndex, { word: input.value });
        }
      } else if (field === 'translation') {
        if (input.value.trim() !== entry.translation) {
          void this.controller.updateRow(rowIndex, { translation: input.value });
        }
      } else if (field === 'romanization') {
        if (input.value.trim() !== entry.romanization) {
          void this.controller.updateRow(rowIndex, { romanization: input.value });
        }
      } else if (field === 'tags') {
        const nextEditableTags = getEditableTags(parseTagList(input.value));
        const currentEditableTags = getEditableTags(entry.tags);
        if (nextEditableTags.join(',') !== currentEditableTags.join(',')) {
          const nextTags = hasProtectedDuo(entry)
            ? ['duo', ...nextEditableTags]
            : nextEditableTags;
          void this.controller.updateRow(rowIndex, { tags: nextTags });
        }
      }
    };

    sanitizeBtn.addEventListener('click', onSanitizeClick);
    fillRomBtn.addEventListener('click', onFillRomClick);
    openSheetBtn.addEventListener('click', onOpenSheetClick);
    downloadTemplateCsvBtn.addEventListener('click', onDownloadCsvClick);
    downloadTemplateXlsxBtn.addEventListener('click', onDownloadXlsxClick);
    importInput.addEventListener('change', onImportChange);
    kindSelect.addEventListener('change', onKindChange);
    bulkForm.addEventListener('submit', onBulkSubmit);
    bulkRemoveBtn.addEventListener('click', onBulkRemoveClick);
    tbody.addEventListener('change', onTbodyChange);

    this.cleanups = [
      ...accordions.map((acc) => acc.cleanup),
      sourceLangCombo.cleanup,
      targetLangCombo.cleanup,
      () => sanitizeBtn.removeEventListener('click', onSanitizeClick),
      () => fillRomBtn.removeEventListener('click', onFillRomClick),
      () => openSheetBtn.removeEventListener('click', onOpenSheetClick),
      () => downloadTemplateCsvBtn.removeEventListener('click', onDownloadCsvClick),
      () => downloadTemplateXlsxBtn.removeEventListener('click', onDownloadXlsxClick),
      () => importInput.removeEventListener('change', onImportChange),
      () => kindSelect.removeEventListener('change', onKindChange),
      () => bulkForm.removeEventListener('submit', onBulkSubmit),
      () => bulkRemoveBtn.removeEventListener('click', onBulkRemoveClick),
      () => tbody.removeEventListener('change', onTbodyChange),
    ];

    this.unsubscribe = this.controller.subscribe((nextState) => {
      this.render(nextState);
    });

    container.appendChild(root);
    this.render(this.controller.getState());
    this.initialLoadPromise = this.controller.loadRows().then(() => undefined);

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

    if (this.rootEl && this.rootEl.parentNode) {
      this.rootEl.parentNode.removeChild(this.rootEl);
    }

    this.rootEl = null;
    this.container = null;
    this.sanitizeBtn = null;
    this.fillRomBtn = null;
    this.openSheetBtn = null;
    this.bulkIndexNoteEl = null;
    this.importInput = null;
    this.sourceLangCombo = null;
    this.targetLangCombo = null;
    this.downloadTemplateCsvBtn = null;
    this.downloadTemplateXlsxBtn = null;
    this.bulkTagForm = null;
    this.bulkKindSelect = null;
    this.bulkStartInput = null;
    this.bulkEndInput = null;
    this.bulkTagsInput = null;
    this.bulkSubmitBtn = null;
    this.bulkRemoveBtn = null;
    this.bannerEl = null;
    this.summaryEl = null;
    this.sheetLinkEl = null;
    this.tableEl = null;
    this.theadRowEl = null;
    this.tbodyEl = null;
    this.lastCourseKey = null;
    this.lastTableEntries = null;
    this.lastIncludeRomanizationColumn = null;
    this.lastHasLoaded = null;
    this.lastHeaderIncludeRomanizationColumn = null;
  }

  private render(state: SpreadsheetState): void {
    if (!this.container || !this.rootEl) {
      return;
    }
    const doc = this.container.ownerDocument ?? document;

    const busy = state.loading;
    if (this.sanitizeBtn) {
      this.sanitizeBtn.disabled = busy;
    }
    if (this.fillRomBtn) {
      setElementVisible(this.fillRomBtn, state.isNonRomanCourse);
      this.fillRomBtn.disabled = busy || state.disableRomanization || !state.isNonRomanCourse;
    }
    if (this.openSheetBtn) {
      this.openSheetBtn.disabled = !isSafeHttpsUrl(state.spreadsheetUrl);
    }
    if (this.bulkIndexNoteEl && this.bulkKindSelect) {
      setElementVisible(this.bulkIndexNoteEl, (this.bulkKindSelect.value || 'index') === 'index');
    }
    if (this.importInput) {
      this.importInput.disabled = busy;
    }
    if (this.sourceLangCombo) {
      this.sourceLangCombo.setDisabled(busy);
    }
    if (this.targetLangCombo) {
      this.targetLangCombo.setDisabled(busy);
    }
    if (this.downloadTemplateCsvBtn) {
      this.downloadTemplateCsvBtn.disabled = busy;
    }
    if (this.downloadTemplateXlsxBtn) {
      this.downloadTemplateXlsxBtn.disabled = busy;
    }
    if (this.bulkSubmitBtn) {
      this.bulkSubmitBtn.disabled = busy;
    }
    if (this.bulkRemoveBtn) {
      this.bulkRemoveBtn.disabled = busy;
    }

    // Sync default Import language selections whenever the active course changes
    if (state.courseKey !== this.lastCourseKey) {
      this.lastCourseKey = state.courseKey;
      if (state.fromLanguage && this.sourceLangCombo) {
        this.sourceLangCombo.setValue(state.fromLanguage);
      }
      if (state.learningLanguage && this.targetLangCombo) {
        this.targetLangCombo.setValue(state.learningLanguage);
      }
    }

    if (this.bannerEl) {
      if (state.error) {
        this.bannerEl.className = 'banner banner-error';
        this.bannerEl.textContent = state.error;
        this.bannerEl.hidden = false;
      } else if (state.warning) {
        this.bannerEl.className = 'banner banner-warning';
        this.bannerEl.textContent = state.statusMessage
          ? `${state.statusMessage} ${state.warning}`
          : state.warning;
        this.bannerEl.hidden = false;
      } else if (state.statusMessage) {
        this.bannerEl.className = 'banner banner-info';
        this.bannerEl.textContent = state.statusMessage;
        this.bannerEl.hidden = false;
      } else {
        this.bannerEl.className = 'banner is-hidden';
        this.bannerEl.textContent = '';
        this.bannerEl.hidden = true;
      }
    }

    if (this.summaryEl) {
      const count = state.entries.length;
      const wordLabel = count === 1 ? 'word' : 'words';
      if (state.hasLoaded) {
        this.summaryEl.textContent = `Course: ${state.courseLabel} · ${count} ${wordLabel}`;
      } else if (state.fromLanguage && state.learningLanguage) {
        this.summaryEl.textContent = `Course: ${state.courseLabel} · Loading...`;
      } else {
        this.summaryEl.textContent = 'Loading vocabulary...';
      }
    }

    if (this.sheetLinkEl) {
      if (isSafeHttpsUrl(state.spreadsheetUrl)) {
        this.sheetLinkEl.href = state.spreadsheetUrl;
        this.sheetLinkEl.classList.remove('is-hidden');
        this.sheetLinkEl.hidden = false;
      } else {
        this.sheetLinkEl.removeAttribute('href');
        this.sheetLinkEl.classList.add('is-hidden');
        this.sheetLinkEl.hidden = true;
      }
    }

    this.renderTable(doc, state);
  }

  private createDuoChip(doc: Document): HTMLElement {
    const chip = doc.createElement('strong');
    chip.className = 'badge badge-gold tag-chip-duo tag-chip--readonly';
    chip.setAttribute('aria-readonly', 'true');
    chip.title = 'Protected tag (cannot be removed)';
    chip.textContent = 'duo';
    return chip;
  }

  private createRowElement(
    doc: Document,
    idx: number,
    entry: VocabEntry,
    showRomanization: boolean,
  ): HTMLTableRowElement {
    const sheetRowNum = idx + 2;
    const tr = doc.createElement('tr');
    tr.dataset.rowIndex = String(idx);

    const indexTd = doc.createElement('td');
    indexTd.textContent = String(sheetRowNum);
    tr.appendChild(indexTd);

    const wordTd = doc.createElement('td');
    const wordInput = doc.createElement('input');
    wordInput.type = 'text';
    wordInput.className = 'spreadsheet-cell-input';
    wordInput.dataset.field = 'word';
    wordInput.value = entry.word;
    wordInput.setAttribute('aria-label', `Row ${sheetRowNum} Word`);
    wordTd.appendChild(wordInput);
    tr.appendChild(wordTd);

    const translationTd = doc.createElement('td');
    const translationInput = doc.createElement('input');
    translationInput.type = 'text';
    translationInput.className = 'spreadsheet-cell-input';
    translationInput.dataset.field = 'translation';
    translationInput.value = entry.translation;
    translationInput.setAttribute('aria-label', `Row ${sheetRowNum} Translation`);
    translationTd.appendChild(translationInput);
    tr.appendChild(translationTd);

    if (showRomanization) {
      const romTd = doc.createElement('td');
      const romInput = doc.createElement('input');
      romInput.type = 'text';
      romInput.className = 'spreadsheet-cell-input';
      romInput.dataset.field = 'romanization';
      romInput.value = entry.romanization;
      romInput.setAttribute('aria-label', `Row ${sheetRowNum} Romanization`);
      romTd.appendChild(romInput);
      tr.appendChild(romTd);
    }

    const tagsTd = doc.createElement('td');
    const tagsWrap = doc.createElement('div');
    tagsWrap.className = 'tags-cell-wrap';
    if (hasProtectedDuo(entry)) {
      tagsWrap.appendChild(this.createDuoChip(doc));
    }
    const tagsInput = doc.createElement('input');
    tagsInput.type = 'text';
    tagsInput.className = 'spreadsheet-cell-input';
    tagsInput.dataset.field = 'tags';
    tagsInput.value = getEditableTags(entry.tags).join(', ');
    tagsInput.setAttribute('aria-label', `Row ${sheetRowNum} Tags`);
    tagsWrap.appendChild(tagsInput);
    tagsTd.appendChild(tagsWrap);
    tr.appendChild(tagsTd);

    return tr;
  }

  private syncRowElement(
    doc: Document,
    tr: HTMLTableRowElement,
    idx: number,
    entry: VocabEntry,
    showRomanization: boolean,
  ): void {
    const sheetRowNum = idx + 2;
    tr.dataset.rowIndex = String(idx);
    const indexTd = tr.children[0] as HTMLTableCellElement | undefined;
    if (indexTd) {
      indexTd.textContent = String(sheetRowNum);
    }

    const activeEl = doc.activeElement;
    const syncField = (field: string, value: string, label: string): void => {
      const input = tr.querySelector(`input[data-field="${field}"]`) as HTMLInputElement | null;
      if (!input) {
        return;
      }
      input.setAttribute('aria-label', label);
      if (activeEl !== input && input.value !== value) {
        input.value = value;
      }
    };

    syncField('word', entry.word, `Row ${sheetRowNum} Word`);
    syncField('translation', entry.translation, `Row ${sheetRowNum} Translation`);
    if (showRomanization) {
      syncField('romanization', entry.romanization, `Row ${sheetRowNum} Romanization`);
    }
    syncField('tags', getEditableTags(entry.tags).join(', '), `Row ${sheetRowNum} Tags`);

    const tagsInput = tr.querySelector('input[data-field="tags"]') as HTMLInputElement | null;
    const tagsWrap = tagsInput?.parentElement;
    if (tagsWrap && tagsInput) {
      const existingChips = Array.from(tagsWrap.querySelectorAll('.tag-chip-duo'));
      const showDuo = hasProtectedDuo(entry);
      if (showDuo && existingChips.length === 0) {
        tagsWrap.insertBefore(this.createDuoChip(doc), tagsInput);
      } else if (showDuo && existingChips.length > 1) {
        for (let i = 1; i < existingChips.length; i++) {
          existingChips[i]?.remove();
        }
      } else if (!showDuo && existingChips.length > 0) {
        for (const chip of existingChips) {
          chip.remove();
        }
      }
    }
  }

  private renderTable(doc: Document, state: SpreadsheetState): void {
    if (!this.theadRowEl || !this.tbodyEl) {
      return;
    }

    if (
      this.lastTableEntries === state.entries &&
      this.lastIncludeRomanizationColumn === state.includeRomanizationColumn &&
      this.lastHasLoaded === state.hasLoaded
    ) {
      return;
    }

    const showRomanization = state.includeRomanizationColumn;
    const headers = showRomanization
      ? ['#', 'Word', 'Translation', 'Romanization', 'Tags']
      : ['#', 'Word', 'Translation', 'Tags'];

    if (this.lastHeaderIncludeRomanizationColumn !== state.includeRomanizationColumn) {
      const headerFrag = doc.createDocumentFragment();
      for (const title of headers) {
        const th = doc.createElement('th');
        th.scope = 'col';
        th.textContent = title;
        headerFrag.appendChild(th);
      }
      this.theadRowEl.replaceChildren(headerFrag);
      this.lastHeaderIncludeRomanizationColumn = state.includeRomanizationColumn;
    }

    if (state.entries.length === 0) {
      const emptyRow = doc.createElement('tr');
      const emptyCell = doc.createElement('td');
      emptyCell.colSpan = headers.length;
      emptyCell.className = 'body-muted';
      emptyCell.textContent = state.hasLoaded
        ? 'No vocabulary entries in this course tab yet.'
        : 'Loading...';
      emptyRow.appendChild(emptyCell);
      this.tbodyEl.replaceChildren(emptyRow);
    } else {
      const existingRows = Array.from(
        this.tbodyEl.querySelectorAll('tr[data-row-index]'),
      ) as HTMLTableRowElement[];
      const canPatchInPlace =
        this.lastIncludeRomanizationColumn === state.includeRomanizationColumn &&
        existingRows.length > 0;

      if (!canPatchInPlace) {
        const bodyFrag = doc.createDocumentFragment();
        for (let idx = 0; idx < state.entries.length; idx++) {
          bodyFrag.appendChild(this.createRowElement(doc, idx, state.entries[idx]!, showRomanization));
        }
        this.tbodyEl.replaceChildren(bodyFrag);
      } else {
        for (let idx = 0; idx < state.entries.length; idx++) {
          const entry = state.entries[idx]!;
          const existingTr = existingRows[idx];
          if (existingTr) {
            this.syncRowElement(doc, existingTr, idx, entry, showRomanization);
          } else {
            this.tbodyEl.appendChild(this.createRowElement(doc, idx, entry, showRomanization));
          }
        }
        for (let idx = state.entries.length; idx < existingRows.length; idx++) {
          existingRows[idx]?.remove();
        }
      }
    }

    this.lastTableEntries = state.entries;
    this.lastIncludeRomanizationColumn = state.includeRomanizationColumn;
    this.lastHasLoaded = state.hasLoaded;
  }
}

export function createSpreadsheetView(
  ctx: ControllerContext,
  deps: SpreadsheetViewDeps = {},
): TabView {
  return new SpreadsheetView(ctx, deps);
}
