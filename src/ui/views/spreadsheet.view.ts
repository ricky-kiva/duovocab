import {
  parseTagList,
  SpreadsheetController,
  type SpreadsheetControllerDeps,
  type SpreadsheetState,
} from '../../controllers/spreadsheet.controller';
import type { ControllerContext, TabView } from '../../controllers/types';
import type { VocabEntry } from '../../models/vocab';
import type { RangeKind } from '../../services/spreadsheet.service';

export interface SpreadsheetViewDeps extends SpreadsheetControllerDeps {
  readonly controller?: SpreadsheetController;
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

export class SpreadsheetView implements TabView {
  readonly controller: SpreadsheetController;
  private container: HTMLElement | null = null;
  private rootEl: HTMLElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private cleanups: Array<() => void> = [];
  private initialLoadPromise: Promise<void> | null = null;

  private sanitizeBtn: HTMLButtonElement | null = null;
  private fillRomBtn: HTMLButtonElement | null = null;
  private importInput: HTMLInputElement | null = null;
  private downloadTemplateBtn: HTMLButtonElement | null = null;
  private bulkTagForm: HTMLFormElement | null = null;
  private bulkKindSelect: HTMLSelectElement | null = null;
  private bulkStartInput: HTMLInputElement | null = null;
  private bulkEndInput: HTMLInputElement | null = null;
  private bulkTagsInput: HTMLInputElement | null = null;
  private bulkSubmitBtn: HTMLButtonElement | null = null;
  private bannerEl: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;
  private sheetLinkEl: HTMLAnchorElement | null = null;
  private tableEl: HTMLTableElement | null = null;
  private theadRowEl: HTMLTableRowElement | null = null;
  private tbodyEl: HTMLTableSectionElement | null = null;
  private lastTableEntries: readonly VocabEntry[] | null = null;
  private lastDisableRomanization: boolean | null = null;
  private lastHasLoaded: boolean | null = null;
  private lastHeaderDisableRomanization: boolean | null = null;

  constructor(ctx: ControllerContext, deps: SpreadsheetViewDeps = {}) {
    this.controller = deps.controller ?? new SpreadsheetController(ctx, deps);
  }

  whenReady(): Promise<void> {
    return this.initialLoadPromise ?? Promise.resolve();
  }

  mount(container: HTMLElement): void {
    this.unmount();
    this.container = container;
    const doc = container.ownerDocument ?? document;

    const root = doc.createElement('div');
    root.className = 'spreadsheet-view';

    // 1. Actions section
    const actionsSection = doc.createElement('section');
    actionsSection.className = 'panel-section';

    const heading = doc.createElement('h2');
    heading.className = 'section-heading';
    heading.textContent = 'Spreadsheet';

    const toolbar = doc.createElement('div');
    toolbar.className = 'spreadsheet-toolbar';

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

    toolbar.appendChild(sanitizeBtn);
    toolbar.appendChild(fillRomBtn);
    actionsSection.appendChild(heading);
    actionsSection.appendChild(toolbar);

    // 2. Import section + template download mini notice
    const importSection = doc.createElement('section');
    importSection.className = 'panel-section';

    const importHeading = doc.createElement('h3');
    importHeading.className = 'subsection-heading';
    importHeading.textContent = 'Import Vocabulary';

    const importLabel = doc.createElement('label');
    importLabel.className = 'field-label';
    importLabel.textContent = 'Import (.csv, .tsv, .xlsx, .xls)';

    const importInput = doc.createElement('input');
    importInput.id = 'input-import-file';
    importInput.type = 'file';
    importInput.accept = '.csv,.tsv,.xlsx,.xls';
    importInput.className = 'text-input';
    importLabel.appendChild(importInput);

    const templateNotice = doc.createElement('div');
    templateNotice.className = 'caption-text';
    const templatePrefix = doc.createElement('span');
    templatePrefix.textContent = 'Need the expected columns? ';
    const downloadTemplateBtn = doc.createElement('button');
    downloadTemplateBtn.id = 'btn-download-template';
    downloadTemplateBtn.type = 'button';
    downloadTemplateBtn.className = 'btn-secondary btn-sm';
    downloadTemplateBtn.textContent = 'Download base format (.csv)';
    templateNotice.appendChild(templatePrefix);
    templateNotice.appendChild(downloadTemplateBtn);

    importSection.appendChild(importHeading);
    importSection.appendChild(importLabel);
    importSection.appendChild(templateNotice);

    // 3. Bulk Tagging section
    const bulkSection = doc.createElement('section');
    bulkSection.className = 'panel-section';

    const bulkHeading = doc.createElement('h3');
    bulkHeading.className = 'subsection-heading';
    bulkHeading.textContent = 'Bulk Tagging';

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
      { value: 'index', label: 'Index (1-based)' },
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
    startInput.placeholder = 'Start';
    startLabel.appendChild(startInput);

    const endLabel = doc.createElement('label');
    endLabel.className = 'field-label';
    endLabel.textContent = 'End';
    const endInput = doc.createElement('input');
    endInput.id = 'bulk-tag-end';
    endInput.type = 'text';
    endInput.className = 'text-input';
    endInput.placeholder = 'End';
    endLabel.appendChild(endInput);

    const bulkSubmitBtn = doc.createElement('button');
    bulkSubmitBtn.id = 'btn-bulk-tag';
    bulkSubmitBtn.type = 'submit';
    bulkSubmitBtn.className = 'btn-secondary full-span';
    bulkSubmitBtn.textContent = 'Apply Bulk Tags';

    bulkForm.appendChild(kindLabel);
    bulkForm.appendChild(tagsLabel);
    bulkForm.appendChild(startLabel);
    bulkForm.appendChild(endLabel);
    bulkForm.appendChild(bulkSubmitBtn);

    bulkSection.appendChild(bulkHeading);
    bulkSection.appendChild(bulkForm);

    // 4. Status / Warning / Error Banner
    const bannerEl = doc.createElement('div');
    bannerEl.id = 'spreadsheet-banner';
    bannerEl.className = 'banner is-hidden';
    bannerEl.setAttribute('role', 'status');
    bannerEl.setAttribute('aria-live', 'polite');
    bannerEl.hidden = true;

    // 5. Table section
    const tableSection = doc.createElement('section');
    tableSection.className = 'panel-section';

    const tableHeaderRow = doc.createElement('div');
    tableHeaderRow.className = 'btn-group-row';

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

    tableSection.appendChild(tableHeaderRow);
    tableSection.appendChild(tableWrap);

    root.appendChild(actionsSection);
    root.appendChild(importSection);
    root.appendChild(bulkSection);
    root.appendChild(bannerEl);
    root.appendChild(tableSection);

    this.rootEl = root;
    this.sanitizeBtn = sanitizeBtn;
    this.fillRomBtn = fillRomBtn;
    this.importInput = importInput;
    this.downloadTemplateBtn = downloadTemplateBtn;
    this.bulkTagForm = bulkForm;
    this.bulkKindSelect = kindSelect;
    this.bulkStartInput = startInput;
    this.bulkEndInput = endInput;
    this.bulkTagsInput = tagsInput;
    this.bulkSubmitBtn = bulkSubmitBtn;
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
    const onDownloadTemplateClick = (): void => {
      void this.controller.downloadBaseTemplate();
    };
    const onImportChange = (): void => {
      const file = importInput.files?.[0];
      if (!file) {
        return;
      }
      void this.controller.importFile(file).finally(() => {
        importInput.value = '';
      });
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
        const nextTags = parseTagList(input.value);
        if (nextTags.join(',') !== entry.tags.join(',')) {
          void this.controller.updateRow(rowIndex, { tags: nextTags });
        }
      }
    };

    sanitizeBtn.addEventListener('click', onSanitizeClick);
    fillRomBtn.addEventListener('click', onFillRomClick);
    downloadTemplateBtn.addEventListener('click', onDownloadTemplateClick);
    importInput.addEventListener('change', onImportChange);
    bulkForm.addEventListener('submit', onBulkSubmit);
    tbody.addEventListener('change', onTbodyChange);

    this.cleanups = [
      () => sanitizeBtn.removeEventListener('click', onSanitizeClick),
      () => fillRomBtn.removeEventListener('click', onFillRomClick),
      () => downloadTemplateBtn.removeEventListener('click', onDownloadTemplateClick),
      () => importInput.removeEventListener('change', onImportChange),
      () => bulkForm.removeEventListener('submit', onBulkSubmit),
      () => tbody.removeEventListener('change', onTbodyChange),
    ];

    this.unsubscribe = this.controller.subscribe((nextState) => {
      this.render(nextState);
    });

    container.appendChild(root);
    this.render(this.controller.getState());
    this.initialLoadPromise = this.controller.loadRows().then(() => undefined);
  }

  unmount(): void {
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
    this.importInput = null;
    this.downloadTemplateBtn = null;
    this.bulkTagForm = null;
    this.bulkKindSelect = null;
    this.bulkStartInput = null;
    this.bulkEndInput = null;
    this.bulkTagsInput = null;
    this.bulkSubmitBtn = null;
    this.bannerEl = null;
    this.summaryEl = null;
    this.sheetLinkEl = null;
    this.tableEl = null;
    this.theadRowEl = null;
    this.tbodyEl = null;
    this.lastTableEntries = null;
    this.lastDisableRomanization = null;
    this.lastHasLoaded = null;
    this.lastHeaderDisableRomanization = null;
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
      this.fillRomBtn.disabled = busy || state.disableRomanization;
    }
    if (this.importInput) {
      this.importInput.disabled = busy;
    }
    if (this.downloadTemplateBtn) {
      this.downloadTemplateBtn.disabled = busy;
    }
    if (this.bulkSubmitBtn) {
      this.bulkSubmitBtn.disabled = busy;
    }

    if (this.bannerEl) {
      if (state.error) {
        this.bannerEl.className = 'banner banner-error';
        this.bannerEl.textContent = state.error;
        this.bannerEl.hidden = false;
      } else if (state.warning) {
        this.bannerEl.className = 'banner banner-warning';
        this.bannerEl.textContent = state.warning;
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
      this.summaryEl.textContent = state.hasLoaded
        ? `Course: ${state.courseKey} · ${count} ${wordLabel}`
        : 'Loading vocabulary...';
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

  private createRowElement(
    doc: Document,
    idx: number,
    entry: VocabEntry,
    showRomanization: boolean,
  ): HTMLTableRowElement {
    const tr = doc.createElement('tr');
    tr.dataset.rowIndex = String(idx);

    const indexTd = doc.createElement('td');
    indexTd.textContent = String(idx + 1);
    tr.appendChild(indexTd);

    const wordTd = doc.createElement('td');
    const wordInput = doc.createElement('input');
    wordInput.type = 'text';
    wordInput.className = 'spreadsheet-cell-input';
    wordInput.dataset.field = 'word';
    wordInput.value = entry.word;
    wordInput.setAttribute('aria-label', `Row ${idx + 1} Word`);
    wordTd.appendChild(wordInput);
    tr.appendChild(wordTd);

    const translationTd = doc.createElement('td');
    const translationInput = doc.createElement('input');
    translationInput.type = 'text';
    translationInput.className = 'spreadsheet-cell-input';
    translationInput.dataset.field = 'translation';
    translationInput.value = entry.translation;
    translationInput.setAttribute('aria-label', `Row ${idx + 1} Translation`);
    translationTd.appendChild(translationInput);
    tr.appendChild(translationTd);

    if (showRomanization) {
      const romTd = doc.createElement('td');
      const romInput = doc.createElement('input');
      romInput.type = 'text';
      romInput.className = 'spreadsheet-cell-input';
      romInput.dataset.field = 'romanization';
      romInput.value = entry.romanization;
      romInput.setAttribute('aria-label', `Row ${idx + 1} Romanization`);
      romTd.appendChild(romInput);
      tr.appendChild(romTd);
    }

    const tagsTd = doc.createElement('td');
    if (entry.tags.includes('duo')) {
      const duoBadge = doc.createElement('strong');
      duoBadge.className = 'badge badge-gold';
      duoBadge.textContent = 'duo';
      tagsTd.appendChild(duoBadge);
    }
    const tagsInput = doc.createElement('input');
    tagsInput.type = 'text';
    tagsInput.className = 'spreadsheet-cell-input';
    tagsInput.dataset.field = 'tags';
    tagsInput.value = entry.tags.join(', ');
    tagsInput.setAttribute('aria-label', `Row ${idx + 1} Tags`);
    tagsTd.appendChild(tagsInput);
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
    tr.dataset.rowIndex = String(idx);
    const indexTd = tr.children[0] as HTMLTableCellElement | undefined;
    if (indexTd) {
      indexTd.textContent = String(idx + 1);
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

    syncField('word', entry.word, `Row ${idx + 1} Word`);
    syncField('translation', entry.translation, `Row ${idx + 1} Translation`);
    if (showRomanization) {
      syncField('romanization', entry.romanization, `Row ${idx + 1} Romanization`);
    }
    syncField('tags', entry.tags.join(', '), `Row ${idx + 1} Tags`);

    const tagsInput = tr.querySelector('input[data-field="tags"]') as HTMLInputElement | null;
    const tagsTd = tagsInput?.parentElement;
    if (tagsTd && tagsInput) {
      const existingBadge = tagsTd.querySelector('strong.badge-gold');
      const hasDuo = entry.tags.includes('duo');
      if (hasDuo && !existingBadge) {
        const duoBadge = doc.createElement('strong');
        duoBadge.className = 'badge badge-gold';
        duoBadge.textContent = 'duo';
        tagsTd.insertBefore(duoBadge, tagsInput);
      } else if (!hasDuo && existingBadge) {
        existingBadge.remove();
      }
    }
  }

  private renderTable(doc: Document, state: SpreadsheetState): void {
    if (!this.theadRowEl || !this.tbodyEl) {
      return;
    }

    if (
      this.lastTableEntries === state.entries &&
      this.lastDisableRomanization === state.disableRomanization &&
      this.lastHasLoaded === state.hasLoaded
    ) {
      return;
    }

    const showRomanization = !state.disableRomanization;
    const headers = showRomanization
      ? ['#', 'Word', 'Translation', 'Romanization', 'Tags']
      : ['#', 'Word', 'Translation', 'Tags'];

    if (this.lastHeaderDisableRomanization !== state.disableRomanization) {
      const headerFrag = doc.createDocumentFragment();
      for (const title of headers) {
        const th = doc.createElement('th');
        th.scope = 'col';
        th.textContent = title;
        headerFrag.appendChild(th);
      }
      this.theadRowEl.replaceChildren(headerFrag);
      this.lastHeaderDisableRomanization = state.disableRomanization;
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
        this.lastDisableRomanization === state.disableRomanization && existingRows.length > 0;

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
    this.lastDisableRomanization = state.disableRomanization;
    this.lastHasLoaded = state.hasLoaded;
  }
}

export function createSpreadsheetView(
  ctx: ControllerContext,
  deps: SpreadsheetViewDeps = {},
): TabView {
  return new SpreadsheetView(ctx, deps);
}
