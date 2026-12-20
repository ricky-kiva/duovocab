import { GOOGLE_OAUTH_TAB_OPENED_MESSAGE_TYPE } from '../../models/sync';
import type { DuolingoCourse, ExportFormat } from '../../models/vocab';
import {
  HomeController,
  type HomeControllerOptions,
  type HomeState,
} from '../../controllers/home.controller';
import type { ControllerContext, TabView } from '../../controllers/types';
import { createCourseFlagSvg } from '../components/flags';

export const GOOGLE_OAUTH_CLOSE_NOTICE_TEXT =
  'Close this page and login in the already-open Google sign-in tab.';

interface RuntimeOnMessageEventLike {
  readonly addListener?: (listener: (message: unknown) => void) => void;
  readonly removeListener?: (listener: (message: unknown) => void) => void;
}

interface RuntimeOnMessageGlobalShape {
  readonly browser?: { readonly runtime?: { readonly onMessage?: RuntimeOnMessageEventLike } };
  readonly chrome?: { readonly runtime?: { readonly onMessage?: RuntimeOnMessageEventLike } };
}

export interface HomeView extends TabView {
  readonly controller: HomeController;
}

export interface HomeViewOptions extends HomeControllerOptions {
  readonly controller?: HomeController;
  readonly closeWindow?: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const EXPORT_FORMAT_META: Readonly<
  Record<
    ExportFormat,
    { readonly label: string; readonly sublabel?: string; readonly ariaLabel: string }
  >
> = {
  csv: { label: 'CSV', ariaLabel: 'Export CSV' },
  xlsx: { label: 'XLSX', ariaLabel: 'Export XLSX' },
  apkg: { label: 'APKG', sublabel: ' (Anki)', ariaLabel: 'Export APKG (Anki)' },
  tsv: { label: 'TSV', ariaLabel: 'Export TSV' },
};

interface AccordionElements {
  readonly id: string;
  readonly section: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly panel: HTMLElement;
}

function setElementVisible(el: HTMLElement | null, visible: boolean): void {
  if (!el) {
    return;
  }
  el.hidden = !visible;
  el.classList.toggle('is-hidden', !visible);
}

function formatCourseLabel(course: DuolingoCourse | null): string {
  return course ? `${course.title} (${course.learningLanguage})` : '';
}

function createSvgIcon(
  doc: Document,
  paths: readonly string[],
  viewBox = '0 0 24 24',
  size = 16,
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  for (const d of paths) {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

function createGoogleSheetsIcon(doc: Document): SVGSVGElement {
  return createSvgIcon(doc, [
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
    'M14 2v6h6',
    'M8 13h8',
    'M8 17h8',
    'M12 13v4',
  ]);
}

function createAnkiIcon(doc: Document): SVGSVGElement {
  return createSvgIcon(doc, [
    'M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z',
  ]);
}

function createExportFormatIcon(doc: Document, format: ExportFormat): SVGSVGElement {
  if (format === 'apkg') {
    return createAnkiIcon(doc);
  }
  if (format === 'xlsx') {
    return createSvgIcon(doc, [
      'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
      'M14 2v6h6',
      'M9 13l6 6',
      'M15 13l-6 6',
    ]);
  }
  if (format === 'tsv') {
    return createSvgIcon(doc, [
      'M3 5h18v14H3z',
      'M3 10h18',
      'M9 10v9',
      'M15 10v9',
    ]);
  }
  return createSvgIcon(doc, [
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
    'M14 2v6h6',
    'M8 13h8',
    'M8 17h5',
  ]);
}

function createAccordionSection(
  doc: Document,
  id: string,
  sectionId: string,
  panelId: string,
  title: string,
  onToggle: (sectionId: string, nextExpanded: boolean) => void,
): AccordionElements {
  const section = doc.createElement('section');
  section.id = sectionId;
  section.className = 'panel-section accordion';
  section.dataset.accordionId = id;

  const heading = doc.createElement('h2');
  heading.className = 'accordion-heading';

  const trigger = doc.createElement('button');
  trigger.type = 'button';
  trigger.className = 'accordion-trigger';
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', panelId);

  const titleSpan = doc.createElement('span');
  titleSpan.className = 'accordion-title';
  titleSpan.textContent = title;

  const chevron = doc.createElement('span');
  chevron.className = 'accordion-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '▾';

  trigger.appendChild(titleSpan);
  trigger.appendChild(chevron);
  heading.appendChild(trigger);

  const panel = doc.createElement('div');
  panel.id = panelId;
  panel.className = 'accordion-panel';

  trigger.addEventListener('click', () => {
    const currentlyExpanded = trigger.getAttribute('aria-expanded') !== 'false';
    const nextExpanded = !currentlyExpanded;
    trigger.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
    panel.hidden = !nextExpanded;
    section.classList.toggle('is-collapsed', !nextExpanded);
    onToggle(id, nextExpanded);
  });

  section.appendChild(heading);
  section.appendChild(panel);

  return { id, section, trigger, panel };
}

function applyAccordionExpanded(acc: AccordionElements | null, expanded: boolean): void {
  if (!acc) {
    return;
  }
  acc.trigger.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  acc.panel.hidden = !expanded;
  acc.section.classList.toggle('is-collapsed', !expanded);
}

function buildInlineApkgButton(
  doc: Document,
  label: string,
  onClick: () => void,
  disabled: boolean,
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'inline-action-btn';
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener('click', onClick);
  return btn;
}

export function createHomeView(
  ctx: ControllerContext,
  options: HomeViewOptions = {},
): HomeView {
  const controller = options.controller ?? new HomeController(ctx, options);

  let rootEl: HTMLElement | null = null;
  let unsubscribe: (() => void) | null = null;
  let cleanupListeners: Array<() => void> = [];

  // Accordion wrappers
  let courseAcc: AccordionElements | null = null;
  let connectionsAcc: AccordionElements | null = null;
  let ankiGuideAcc: AccordionElements | null = null;
  let syncAcc: AccordionElements | null = null;
  let exportAcc: AccordionElements | null = null;

  // Combobox refs & state
  let comboboxFlagEl: HTMLElement | null = null;
  let comboboxInputEl: HTMLInputElement | null = null;
  let comboboxToggleEl: HTMLButtonElement | null = null;
  let comboboxListboxEl: HTMLUListElement | null = null;
  let comboOpen = false;
  let comboFiltering = false;
  let comboQuery = '';
  let comboActiveIndex = -1;

  // Other stable section & control references
  let loggedOutBannerEl: HTMLElement | null = null;
  let connectionButtonsRowEl: HTMLElement | null = null;
  let googleOAuthCloseNoticeEl: HTMLElement | null = null;
  let spreadsheetTagsNoticeEl: HTMLElement | null = null;
  let ankiStepsListEl: HTMLOListElement | null = null;
  let ankiIosNoteEl: HTMLElement | null = null;
  let ankiStatusEl: HTMLElement | null = null;

  let syncButtonEl: HTMLButtonElement | null = null;
  let syncStatusEl: HTMLElement | null = null;
  let syncWarningsEl: HTMLElement | null = null;

  let exportButtonsEl: HTMLElement | null = null;
  let includeNonDuoWrapEl: HTMLLabelElement | null = null;
  let includeNonDuoInputEl: HTMLInputElement | null = null;

  const getFilteredCourses = (state: HomeState): readonly DuolingoCourse[] => {
    if (!comboFiltering) {
      return state.courses;
    }
    const q = comboQuery.trim().toLowerCase();
    if (!q) {
      return state.courses;
    }
    return state.courses.filter((course) => {
      const label = formatCourseLabel(course).toLowerCase();
      return (
        label.includes(q) ||
        course.title.toLowerCase().includes(q) ||
        course.learningLanguage.toLowerCase().includes(q) ||
        course.fromLanguage.toLowerCase().includes(q)
      );
    });
  };

  const renderCombobox = (state: HomeState): void => {
    if (!comboboxInputEl || !comboboxToggleEl || !comboboxListboxEl) {
      return;
    }

    const doc = comboboxListboxEl.ownerDocument;
    comboboxInputEl.disabled = state.loading;
    comboboxToggleEl.disabled = state.loading;

    if (comboboxFlagEl) {
      if (state.activeCourse) {
        comboboxFlagEl.replaceChildren(createCourseFlagSvg(doc, state.activeCourse.learningLanguage));
        comboboxFlagEl.hidden = false;
        comboboxInputEl.style.paddingLeft = '36px';
      } else {
        comboboxFlagEl.replaceChildren();
        comboboxFlagEl.hidden = true;
        comboboxInputEl.style.paddingLeft = '12px';
      }
    }

    if (!comboOpen) {
      comboboxInputEl.value = formatCourseLabel(state.activeCourse);
      comboboxInputEl.setAttribute('aria-expanded', 'false');
      comboboxInputEl.removeAttribute('aria-activedescendant');
      comboboxToggleEl.setAttribute('aria-expanded', 'false');
      comboboxListboxEl.hidden = true;
      return;
    }

    const filtered = getFilteredCourses(state);
    if (filtered.length === 0) {
      comboActiveIndex = -1;
    } else if (comboActiveIndex < 0 || comboActiveIndex >= filtered.length) {
      const selectedIdx = filtered.findIndex((c) => c.id === state.activeCourse?.id);
      comboActiveIndex = selectedIdx >= 0 ? selectedIdx : 0;
    }

    comboboxInputEl.setAttribute('aria-expanded', 'true');
    comboboxToggleEl.setAttribute('aria-expanded', 'true');
    comboboxListboxEl.hidden = false;

    if (filtered.length === 0) {
      comboboxInputEl.removeAttribute('aria-activedescendant');
      const empty = doc.createElement('li');
      empty.className = 'combobox-empty';
      empty.setAttribute('role', 'presentation');
      empty.textContent = 'No matching courses';
      comboboxListboxEl.replaceChildren(empty);
      return;
    }

    const items: HTMLLIElement[] = filtered.map((course, index) => {
      const li = doc.createElement('li');
      const isSelected = course.id === state.activeCourse?.id;
      const isActive = index === comboActiveIndex;
      const optionId = `course-option-${index}`;
      li.id = optionId;
      li.className = 'combobox-option';
      if (isActive) {
        li.classList.add('is-active');
      }
      if (isSelected) {
        li.classList.add('is-selected');
      }
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      li.dataset.courseId = course.id;
      li.style.display = 'flex';
      li.style.alignItems = 'center';
      li.style.gap = '8px';
      const labelSpan = doc.createElement('span');
      labelSpan.textContent = formatCourseLabel(course);
      li.replaceChildren(createCourseFlagSvg(doc, course.learningLanguage), labelSpan);
      li.addEventListener('mousedown', (event) => {
        event.preventDefault();
        closeCombobox(state);
        void controller.selectCourse(course.id);
      });
      return li;
    });

    comboboxListboxEl.replaceChildren(...items);
    const activeOptionId = comboActiveIndex >= 0 ? `course-option-${comboActiveIndex}` : '';
    if (activeOptionId) {
      comboboxInputEl.setAttribute('aria-activedescendant', activeOptionId);
      const activeEl = items[comboActiveIndex];
      activeEl?.scrollIntoView?.({ block: 'nearest' });
    } else {
      comboboxInputEl.removeAttribute('aria-activedescendant');
    }
  };

  const openCombobox = (state: HomeState): void => {
    if (state.loading || state.courses.length === 0) {
      return;
    }
    comboOpen = true;
    comboFiltering = false;
    comboQuery = '';
    const selectedIdx = state.courses.findIndex((c) => c.id === state.activeCourse?.id);
    comboActiveIndex = selectedIdx >= 0 ? selectedIdx : 0;
    renderCombobox(state);
  };

  const closeCombobox = (state: HomeState): void => {
    comboOpen = false;
    comboFiltering = false;
    comboQuery = '';
    comboActiveIndex = -1;
    renderCombobox(state);
  };

  const handleAccordionToggle = (sectionId: string, nextExpanded: boolean): void => {
    void controller.setAccordionState(sectionId, nextExpanded);
  };

  const renderState = (state: HomeState): void => {
    if (!rootEl) {
      return;
    }

    const getExpanded = (id: string): boolean => state.accordionStates[id] ?? true;

    // 1. Top: Course Selector Accordion & Logged-out Banner
    const showCourses = state.authenticated && state.courses.length > 0;
    setElementVisible(courseAcc?.section ?? null, showCourses);
    applyAccordionExpanded(courseAcc, getExpanded('home.course'));
    renderCombobox(state);

    setElementVisible(loggedOutBannerEl, state.initialized && !state.authenticated);

    // 2. Connections Accordion
    const isFirefoxAndroid = state.platform.isFirefoxMobile && !state.platform.isIos;
    const googleConnected = state.connections.googleSheetsConnected;
    const ankiConnected = state.connections.ankiConnectConnected;
    const ankiAvailable = !isFirefoxAndroid && ankiConnected;
    const allConnected = googleConnected && (isFirefoxAndroid || ankiConnected);
    const showConnections = state.initialized && !allConnected;

    setElementVisible(connectionsAcc?.section ?? null, showConnections);
    applyAccordionExpanded(connectionsAcc, getExpanded('home.connections'));

    if (connectionButtonsRowEl) {
      const doc = connectionButtonsRowEl.ownerDocument;
      const buttons: HTMLButtonElement[] = [];

      if (!googleConnected) {
        const googleBtn = doc.createElement('button');
        googleBtn.id = 'btn-connect-google';
        googleBtn.type = 'button';
        googleBtn.className = 'btn-secondary connection-btn';
        googleBtn.setAttribute('aria-label', 'Connect Google Sheets');
        googleBtn.title = 'Connect Google Sheets';
        googleBtn.disabled = state.loading;
        googleBtn.appendChild(createGoogleSheetsIcon(doc));
        const label = doc.createElement('span');
        label.textContent = 'Google Sheets';
        googleBtn.appendChild(label);
        googleBtn.addEventListener('click', () => {
          void controller.connectGoogle();
        });
        buttons.push(googleBtn);
      }

      if (!isFirefoxAndroid && !ankiConnected) {
        const ankiBtn = doc.createElement('button');
        ankiBtn.id = 'btn-connect-anki';
        ankiBtn.type = 'button';
        ankiBtn.className = 'btn-secondary connection-btn';
        ankiBtn.setAttribute('aria-label', 'Connect Anki');
        ankiBtn.title = 'Connect Anki';
        ankiBtn.disabled = state.loading;
        ankiBtn.appendChild(createAnkiIcon(doc));
        const label = doc.createElement('span');
        label.textContent = 'Anki';
        ankiBtn.appendChild(label);
        ankiBtn.addEventListener('click', () => {
          void controller.checkAnki();
        });
        buttons.push(ankiBtn);
      }

      connectionButtonsRowEl.replaceChildren(...buttons);
    }

    setElementVisible(
      googleOAuthCloseNoticeEl,
      showConnections && !googleConnected && state.googleOAuthTabOpened,
    );
    setElementVisible(spreadsheetTagsNoticeEl, showConnections && !googleConnected);

    // 3. Anki Setup Guide Accordion (shown ONLY after failed click while disconnected; removed on Firefox Android)
    const showAnkiGuide =
      state.initialized && !isFirefoxAndroid && !ankiConnected && state.showAnkiGuide;
    setElementVisible(ankiGuideAcc?.section ?? null, showAnkiGuide);
    applyAccordionExpanded(ankiGuideAcc, getExpanded('home.ankiGuide'));

    if (ankiStepsListEl && ankiIosNoteEl) {
      const doc = ankiStepsListEl.ownerDocument;
      const exportApkg = (): void => {
        void controller.exportFormat('apkg');
      };

      if (state.platform.isIos) {
        setElementVisible(ankiStepsListEl, false);
        ankiStepsListEl.replaceChildren();
        setElementVisible(ankiIosNoteEl, true);
        ankiIosNoteEl.replaceChildren(
          doc.createTextNode('Automatic Anki import is unavailable on iOS. '),
          buildInlineApkgButton(doc, 'Export as APKG', exportApkg, state.loading),
          doc.createTextNode(' and open the file in AnkiMobile.'),
        );
      } else {
        setElementVisible(ankiIosNoteEl, false);
        ankiIosNoteEl.replaceChildren();
        setElementVisible(ankiStepsListEl, true);

        const li1 = doc.createElement('li');
        li1.textContent = 'Open Anki.';

        const li2 = doc.createElement('li');
        li2.textContent = 'Go to Tools → Add-ons → Get Add-ons.';

        const li3 = doc.createElement('li');
        const code = doc.createElement('code');
        code.textContent = '2055492159';
        li3.append(doc.createTextNode('Enter code: '), code, doc.createTextNode('.'));

        const li4 = doc.createElement('li');
        li4.textContent = 'Restart Anki.';

        ankiStepsListEl.replaceChildren(li1, li2, li3, li4);
      }
    }

    if (ankiStatusEl) {
      const hasStatus = Boolean(
        state.ankiStatusMessage && state.ankiStatusMessage.trim().length > 0,
      );
      setElementVisible(ankiStatusEl, showAnkiGuide && hasStatus);
      ankiStatusEl.textContent = state.ankiStatusMessage ?? '';
    }

    // 4. Sync Accordion
    const anyConnected = state.initialized && (googleConnected || ankiAvailable);
    setElementVisible(syncAcc?.section ?? null, anyConnected);
    applyAccordionExpanded(syncAcc, getExpanded('home.sync'));

    if (syncButtonEl) {
      syncButtonEl.disabled = state.loading;
    }
    if (syncStatusEl) {
      const hasSyncStatus = Boolean(
        state.syncStatusMessage && state.syncStatusMessage.trim().length > 0,
      );
      setElementVisible(syncStatusEl, anyConnected && hasSyncStatus);
      syncStatusEl.textContent = state.syncStatusMessage ?? '';
    }
    if (syncWarningsEl) {
      const hasWarnings = state.warnings.length > 0;
      setElementVisible(syncWarningsEl, anyConnected && hasWarnings);
      syncWarningsEl.textContent = state.warnings.join(' ');
    }

    // 5. Export Accordion
    setElementVisible(exportAcc?.section ?? null, state.initialized);
    applyAccordionExpanded(exportAcc, getExpanded('home.export'));

    if (exportButtonsEl) {
      const doc = exportButtonsEl.ownerDocument;
      const exportButtons: HTMLButtonElement[] = [];

      for (const option of state.settings.exportOptions) {
        if (!option.visible) {
          continue;
        }
        const meta = EXPORT_FORMAT_META[option.format];
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-secondary export-btn';
        btn.dataset.format = option.format;
        btn.setAttribute('aria-label', meta.ariaLabel);
        btn.title = meta.ariaLabel;
        btn.disabled = state.loading;
        btn.appendChild(createExportFormatIcon(doc, option.format));
        const label = doc.createElement('span');
        label.textContent = meta.label;
        if (meta.sublabel) {
          const sublabel = doc.createElement('span');
          sublabel.className = 'export-btn-sublabel';
          sublabel.textContent = meta.sublabel;
          label.appendChild(sublabel);
        }
        btn.appendChild(label);
        btn.addEventListener('click', () => {
          void controller.exportFormat(option.format);
        });
        exportButtons.push(btn);
      }

      exportButtonsEl.replaceChildren(...exportButtons);
    }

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

      // 1. Course Combobox Accordion
      const cAcc = createAccordionSection(
        doc,
        'home.course',
        'language-chooser',
        'home-course-panel',
        'Course',
        handleAccordionToggle,
      );
      cAcc.section.hidden = true;
      cAcc.section.classList.add('is-hidden');

      const combobox = doc.createElement('div');
      combobox.className = 'combobox';

      const comboboxControl = doc.createElement('div');
      comboboxControl.className = 'combobox-control';

      const comboboxFlag = doc.createElement('span');
      comboboxFlag.className = 'combobox-selected-flag';
      comboboxFlag.setAttribute('aria-hidden', 'true');
      comboboxFlag.hidden = true;
      comboboxFlag.style.position = 'absolute';
      comboboxFlag.style.left = '11px';
      comboboxFlag.style.top = '50%';
      comboboxFlag.style.transform = 'translateY(-50%)';
      comboboxFlag.style.display = 'inline-flex';
      comboboxFlag.style.alignItems = 'center';
      comboboxFlag.style.pointerEvents = 'none';

      const comboboxInput = doc.createElement('input');
      comboboxInput.id = 'course-combobox-input';
      comboboxInput.type = 'text';
      comboboxInput.className = 'combobox-input';
      comboboxInput.setAttribute('role', 'combobox');
      comboboxInput.setAttribute('aria-expanded', 'false');
      comboboxInput.setAttribute('aria-controls', 'course-combobox-listbox');
      comboboxInput.setAttribute('aria-autocomplete', 'list');
      comboboxInput.setAttribute('aria-label', 'Select course');
      comboboxInput.placeholder = 'Search courses...';
      comboboxInput.autocomplete = 'off';

      const comboboxToggle = doc.createElement('button');
      comboboxToggle.type = 'button';
      comboboxToggle.className = 'combobox-toggle';
      comboboxToggle.setAttribute('aria-label', 'Toggle courses list');
      comboboxToggle.setAttribute('aria-expanded', 'false');
      comboboxToggle.setAttribute('aria-controls', 'course-combobox-listbox');
      comboboxToggle.tabIndex = -1;
      comboboxToggle.appendChild(createSvgIcon(doc, ['M6 9l6 6 6-6'], '0 0 24 24', 16));

      const comboboxListbox = doc.createElement('ul');
      comboboxListbox.id = 'course-combobox-listbox';
      comboboxListbox.className = 'combobox-listbox';
      comboboxListbox.setAttribute('role', 'listbox');
      comboboxListbox.setAttribute('aria-label', 'Courses');
      comboboxListbox.hidden = true;

      comboboxControl.appendChild(comboboxFlag);
      comboboxControl.appendChild(comboboxInput);
      comboboxControl.appendChild(comboboxToggle);
      combobox.appendChild(comboboxControl);
      combobox.appendChild(comboboxListbox);
      cAcc.panel.appendChild(combobox);

      const onInputFocus = (): void => {
        if (!comboOpen) {
          openCombobox(controller.getState());
        }
      };
      const onInputClick = (): void => {
        if (!comboOpen) {
          openCombobox(controller.getState());
        }
      };
      const onInputChange = (): void => {
        comboOpen = true;
        comboFiltering = true;
        comboQuery = comboboxInput.value;
        comboActiveIndex = 0;
        renderCombobox(controller.getState());
      };
      const onInputKeydown = (event: KeyboardEvent): void => {
        const state = controller.getState();
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          if (!comboOpen) {
            openCombobox(state);
            return;
          }
          const filtered = getFilteredCourses(state);
          if (filtered.length > 0) {
            comboActiveIndex = (comboActiveIndex + 1) % filtered.length;
            renderCombobox(state);
          }
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          if (!comboOpen) {
            openCombobox(state);
            return;
          }
          const filtered = getFilteredCourses(state);
          if (filtered.length > 0) {
            comboActiveIndex = (comboActiveIndex - 1 + filtered.length) % filtered.length;
            renderCombobox(state);
          }
        } else if (event.key === 'Enter') {
          if (comboOpen) {
            event.preventDefault();
            const filtered = getFilteredCourses(state);
            const selected = filtered[comboActiveIndex];
            if (selected) {
              closeCombobox(state);
              void controller.selectCourse(selected.id);
            }
          }
        } else if (event.key === 'Escape') {
          if (comboOpen) {
            event.preventDefault();
            closeCombobox(state);
          }
        }
      };
      const onToggleClick = (): void => {
        const state = controller.getState();
        if (comboOpen) {
          closeCombobox(state);
        } else {
          openCombobox(state);
          comboboxInput.focus();
        }
      };
      const onDocumentMouseDown = (event: MouseEvent): void => {
        if (!comboOpen) {
          return;
        }
        const target = event.target as Node | null;
        if (target && combobox.contains(target)) {
          return;
        }
        closeCombobox(controller.getState());
      };
      const onComboboxFocusOut = (event: FocusEvent): void => {
        if (!comboOpen) {
          return;
        }
        const nextFocus = event.relatedTarget as Node | null;
        if (nextFocus && combobox.contains(nextFocus)) {
          return;
        }
        closeCombobox(controller.getState());
      };

      comboboxInput.addEventListener('focus', onInputFocus);
      comboboxInput.addEventListener('click', onInputClick);
      comboboxInput.addEventListener('input', onInputChange);
      comboboxInput.addEventListener('keydown', onInputKeydown);
      comboboxToggle.addEventListener('click', onToggleClick);
      combobox.addEventListener('focusout', onComboboxFocusOut);
      doc.addEventListener('mousedown', onDocumentMouseDown);
      cleanupListeners.push(() => {
        comboboxInput.removeEventListener('focus', onInputFocus);
        comboboxInput.removeEventListener('click', onInputClick);
        comboboxInput.removeEventListener('input', onInputChange);
        comboboxInput.removeEventListener('keydown', onInputKeydown);
        comboboxToggle.removeEventListener('click', onToggleClick);
        combobox.removeEventListener('focusout', onComboboxFocusOut);
        doc.removeEventListener('mousedown', onDocumentMouseDown);
      });

      // Logged-out banner
      const loggedOutBanner = doc.createElement('div');
      loggedOutBanner.id = 'logged-out-banner';
      loggedOutBanner.className = 'banner banner-warning is-hidden';
      loggedOutBanner.setAttribute('role', 'alert');
      loggedOutBanner.hidden = true;

      const loginLink = doc.createElement('a');
      loginLink.href = 'https://www.duolingo.com/';
      loginLink.target = '_blank';
      loginLink.rel = 'noopener noreferrer';
      loginLink.className = 'inline-action-link';
      loginLink.textContent = 'log in';

      loggedOutBanner.append(
        doc.createTextNode('Unable to connect to Duolingo. Check your internet or '),
        loginLink,
        doc.createTextNode('.'),
      );

      // 2. Connections Accordion
      const connAcc = createAccordionSection(
        doc,
        'home.connections',
        'home-connections',
        'home-connections-panel',
        'Connections',
        handleAccordionToggle,
      );
      connAcc.section.hidden = true;
      connAcc.section.classList.add('is-hidden');

      const connBtnRow = doc.createElement('div');
      connBtnRow.className = 'connection-buttons';

      const oauthCloseNotice = doc.createElement('p');
      oauthCloseNotice.id = 'google-oauth-close-notice';
      oauthCloseNotice.className = 'hint-text is-hidden';
      oauthCloseNotice.setAttribute('role', 'status');
      oauthCloseNotice.textContent = GOOGLE_OAUTH_CLOSE_NOTICE_TEXT;
      oauthCloseNotice.hidden = true;

      const tagsNotice = doc.createElement('div');
      tagsNotice.id = 'spreadsheet-tags-notice';
      tagsNotice.className = 'banner banner-info';
      tagsNotice.textContent = 'Link Google Sheets to assign custom Anki tags';

      connAcc.panel.appendChild(connBtnRow);
      connAcc.panel.appendChild(oauthCloseNotice);
      connAcc.panel.appendChild(tagsNotice);

      // Listen for background notification that Firefox Mobile opened the Google OAuth tab
      const g = globalThis as unknown as RuntimeOnMessageGlobalShape;
      const onMessageEvent = g.browser?.runtime?.onMessage ?? g.chrome?.runtime?.onMessage;
      const closeWindowFn =
        options.closeWindow ??
        (() => {
          try {
            doc.defaultView?.close();
          } catch {
            // Non-fatal; fallback notice remains visible below Google Sheets button
          }
        });
      if (
        onMessageEvent &&
        typeof onMessageEvent.addListener === 'function' &&
        typeof onMessageEvent.removeListener === 'function'
      ) {
        const onRuntimeMessage = (message: unknown): void => {
          if (
            typeof message !== 'object' ||
            message === null ||
            (message as { readonly type?: unknown }).type !== GOOGLE_OAUTH_TAB_OPENED_MESSAGE_TYPE
          ) {
            return;
          }
          const platform = controller.getPlatformInfo();
          if (!platform.isFirefoxMobile || platform.isIos) {
            return;
          }
          controller.markGoogleOAuthTabOpened();
          closeWindowFn();
        };
        onMessageEvent.addListener(onRuntimeMessage);
        cleanupListeners.push(() => {
          onMessageEvent.removeListener?.(onRuntimeMessage);
        });
      }

      // 3. Anki Setup Guide Accordion
      const guideAcc = createAccordionSection(
        doc,
        'home.ankiGuide',
        'anki-guide',
        'home-anki-guide-panel',
        'Anki Setup Guide',
        handleAccordionToggle,
      );
      guideAcc.section.hidden = true;
      guideAcc.section.classList.add('is-hidden');

      const ankiStepsList = doc.createElement('ol');
      ankiStepsList.className = 'caption-text anki-guide-steps';

      const ankiIosNote = doc.createElement('p');
      ankiIosNote.className = 'caption-text is-hidden';
      ankiIosNote.hidden = true;

      const ankiStatus = doc.createElement('p');
      ankiStatus.className = 'hint-text is-hidden';
      ankiStatus.hidden = true;

      guideAcc.panel.appendChild(ankiStepsList);
      guideAcc.panel.appendChild(ankiIosNote);
      guideAcc.panel.appendChild(ankiStatus);

      // 4. Sync Accordion
      const sAcc = createAccordionSection(
        doc,
        'home.sync',
        'home-sync-section',
        'home-sync-panel',
        'Sync',
        handleAccordionToggle,
      );
      sAcc.section.hidden = true;
      sAcc.section.classList.add('is-hidden');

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

      sAcc.panel.appendChild(syncButton);
      sAcc.panel.appendChild(syncStatus);
      sAcc.panel.appendChild(syncWarnings);

      // 5. Export Accordion
      const eAcc = createAccordionSection(
        doc,
        'home.export',
        'home-export-section',
        'home-export-panel',
        'Export',
        handleAccordionToggle,
      );
      eAcc.section.hidden = true;
      eAcc.section.classList.add('is-hidden');

      const exportButtons = doc.createElement('div');
      exportButtons.id = 'export-buttons';
      exportButtons.className = 'export-buttons';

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

      eAcc.panel.appendChild(exportButtons);
      eAcc.panel.appendChild(toggleWrap);

      root.appendChild(cAcc.section);
      root.appendChild(loggedOutBanner);
      root.appendChild(connAcc.section);
      root.appendChild(guideAcc.section);
      root.appendChild(sAcc.section);
      root.appendChild(eAcc.section);

      rootEl = root;
      courseAcc = cAcc;
      connectionsAcc = connAcc;
      ankiGuideAcc = guideAcc;
      syncAcc = sAcc;
      exportAcc = eAcc;
      comboboxFlagEl = comboboxFlag;
      comboboxInputEl = comboboxInput;
      comboboxToggleEl = comboboxToggle;
      comboboxListboxEl = comboboxListbox;
      loggedOutBannerEl = loggedOutBanner;
      connectionButtonsRowEl = connBtnRow;
      googleOAuthCloseNoticeEl = oauthCloseNotice;
      spreadsheetTagsNoticeEl = tagsNotice;
      ankiStepsListEl = ankiStepsList;
      ankiIosNoteEl = ankiIosNote;
      ankiStatusEl = ankiStatus;
      syncButtonEl = syncButton;
      syncStatusEl = syncStatus;
      syncWarningsEl = syncWarnings;
      exportButtonsEl = exportButtons;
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
      courseAcc = null;
      connectionsAcc = null;
      ankiGuideAcc = null;
      syncAcc = null;
      exportAcc = null;
      comboboxFlagEl = null;
      comboboxInputEl = null;
      comboboxToggleEl = null;
      comboboxListboxEl = null;
      comboOpen = false;
      comboFiltering = false;
      comboQuery = '';
      comboActiveIndex = -1;
      loggedOutBannerEl = null;
      connectionButtonsRowEl = null;
      googleOAuthCloseNoticeEl = null;
      spreadsheetTagsNoticeEl = null;
      ankiStepsListEl = null;
      ankiIosNoteEl = null;
      ankiStatusEl = null;
      syncButtonEl = null;
      syncStatusEl = null;
      syncWarningsEl = null;
      exportButtonsEl = null;
      includeNonDuoWrapEl = null;
      includeNonDuoInputEl = null;
    },
  };
}
