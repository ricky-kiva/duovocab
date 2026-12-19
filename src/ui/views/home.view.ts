import type { DuolingoCourse, ExportFormat } from '../../models/vocab';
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

function appendSvgEl(
  doc: Document,
  parent: SVGElement,
  tag: string,
  attrs: Readonly<Record<string, string | number>>,
): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  parent.appendChild(el);
  return el;
}

function addFlagBorder(doc: Document, svg: SVGSVGElement): void {
  appendSvgEl(doc, svg, 'rect', {
    x: 0.4,
    y: 0.4,
    width: 23.2,
    height: 17.2,
    rx: 1.6,
    fill: 'none',
    stroke: '#e5e5e5',
    'stroke-width': 0.8,
  });
}

function addHStripes(doc: Document, svg: SVGSVGElement, bands: ReadonlyArray<readonly [string, number]>): void {
  const total = bands.reduce((sum, [, weight]) => sum + weight, 0);
  let y = 0;
  for (const [fill, weight] of bands) {
    const h = (weight / total) * 18;
    appendSvgEl(doc, svg, 'rect', { x: 0, y: y.toFixed(2), width: 24, height: (h + 0.05).toFixed(2), fill });
    y += h;
  }
}

function addVStripes(doc: Document, svg: SVGSVGElement, colors: readonly string[]): void {
  const w = 24 / colors.length;
  colors.forEach((fill, idx) => {
    appendSvgEl(doc, svg, 'rect', { x: (idx * w).toFixed(2), y: 0, width: (w + 0.05).toFixed(2), height: 18, fill });
  });
}

function addNordicCross(
  doc: Document,
  svg: SVGSVGElement,
  bg: string,
  outer: string,
  inner?: string,
): void {
  appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: bg });
  appendSvgEl(doc, svg, 'rect', { x: 7, y: 0, width: 4, height: 18, fill: outer });
  appendSvgEl(doc, svg, 'rect', { x: 0, y: 7, width: 24, height: 4, fill: outer });
  if (inner) {
    appendSvgEl(doc, svg, 'rect', { x: 8, y: 0, width: 2, height: 18, fill: inner });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 8, width: 24, height: 2, fill: inner });
  }
}

function addTrigram(
  doc: Document,
  svg: SVGSVGElement,
  cx: number,
  cy: number,
  angle: number,
  bars: readonly [boolean, boolean, boolean],
): void {
  const g = appendSvgEl(doc, svg, 'g', {
    transform: `rotate(${angle} ${cx} ${cy})`,
  });
  bars.forEach((solid, idx) => {
    const y = cy - 1.5 + idx * 1.15;
    if (solid) {
      appendSvgEl(doc, g, 'rect', { x: cx - 1.9, y, width: 3.8, height: 0.65, fill: '#111111' });
    } else {
      appendSvgEl(doc, g, 'rect', { x: cx - 1.9, y, width: 1.65, height: 0.65, fill: '#111111' });
      appendSvgEl(doc, g, 'rect', { x: cx + 0.25, y, width: 1.65, height: 0.65, fill: '#111111' });
    }
  });
}

function addUsFlag(doc: Document, svg: SVGSVGElement): void {
  const stripeH = 18 / 13;
  for (let i = 0; i < 13; i += 1) {
    appendSvgEl(doc, svg, 'rect', {
      x: 0,
      y: (i * stripeH).toFixed(2),
      width: 24,
      height: (stripeH + 0.05).toFixed(2),
      fill: i % 2 === 0 ? '#b22234' : '#ffffff',
    });
  }
  appendSvgEl(doc, svg, 'rect', { x: 0, y: 0, width: 10.2, height: (stripeH * 7).toFixed(2), fill: '#3c3b6e' });
  for (const row of [1.8, 4.4, 7.0]) {
    for (const col of [2.0, 5.1, 8.2]) {
      appendSvgEl(doc, svg, 'circle', { cx: col, cy: row, r: 0.6, fill: '#ffffff' });
    }
  }
}

const FLAG_ALIAS_MAP: Readonly<Record<string, string>> = {
  'zh-cn': 'zh',
  'zh-hans': 'zh',
  'zh-tw': 'zh',
  'zh-hant': 'zh',
  zs: 'zh',
  'pt-br': 'pt',
  dn: 'nl',
  nb: 'no',
  haw: 'en',
  nv: 'en',
};

const FLAG_RENDERERS: Readonly<Record<string, (doc: Document, svg: SVGSVGElement) => void>> = {
  ko: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#ffffff' });
    const taegeuk = appendSvgEl(doc, svg, 'g', { transform: 'rotate(33.7 12 9)' });
    appendSvgEl(doc, taegeuk, 'path', { d: 'M8 9a4 4 0 0 1 8 0Z', fill: '#cd2e3a' });
    appendSvgEl(doc, taegeuk, 'path', { d: 'M8 9a4 4 0 0 0 8 0Z', fill: '#0047a0' });
    appendSvgEl(doc, taegeuk, 'circle', { cx: 10, cy: 9, r: 2, fill: '#cd2e3a' });
    appendSvgEl(doc, taegeuk, 'circle', { cx: 14, cy: 9, r: 2, fill: '#0047a0' });
    addTrigram(doc, svg, 5.5, 4.7, -56.3, [true, true, true]);
    addTrigram(doc, svg, 18.5, 4.7, 56.3, [false, true, false]);
    addTrigram(doc, svg, 5.5, 13.3, 56.3, [true, false, true]);
    addTrigram(doc, svg, 18.5, 13.3, -56.3, [false, false, false]);
  },
  ja: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'circle', { cx: 12, cy: 9, r: 4.5, fill: '#bc002d' });
  },
  zh: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#de2910' });
    appendSvgEl(doc, svg, 'polygon', {
      points: '5.5,2.7 6.2,4.8 8.4,4.8 6.6,6.1 7.3,8.2 5.5,6.9 3.7,8.2 4.4,6.1 2.6,4.8 4.8,4.8',
      fill: '#ffde00',
    });
    for (const [cx, cy] of [[10, 2.5], [11.6, 4.4], [11.6, 6.8], [10, 8.6]] as const) {
      appendSvgEl(doc, svg, 'circle', { cx, cy, r: 0.7, fill: '#ffde00' });
    }
  },
  es: (doc, svg) => addHStripes(doc, svg, [['#aa151b', 1], ['#f1bf00', 2], ['#aa151b', 1]]),
  fr: (doc, svg) => addVStripes(doc, svg, ['#0055a4', '#ffffff', '#ef4135']),
  de: (doc, svg) => addHStripes(doc, svg, [['#000000', 1], ['#dd0000', 1], ['#ffce00', 1]]),
  it: (doc, svg) => addVStripes(doc, svg, ['#009246', '#ffffff', '#ce2b37']),
  pt: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#009b3a' });
    appendSvgEl(doc, svg, 'polygon', { points: '12,2.2 21.2,9 12,15.8 2.8,9', fill: '#fedf00' });
    appendSvgEl(doc, svg, 'circle', { cx: 12, cy: 9, r: 3.4, fill: '#002776' });
  },
  'pt-pt': (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 0, width: 9.6, height: 18, fill: '#006600' });
    appendSvgEl(doc, svg, 'rect', { x: 9.6, y: 0, width: 14.4, height: 18, fill: '#ff0000' });
    appendSvgEl(doc, svg, 'circle', { cx: 9.6, cy: 9, r: 3, fill: '#ffcc00' });
  },
  ru: (doc, svg) => addHStripes(doc, svg, [['#ffffff', 1], ['#0039a6', 1], ['#d52b1e', 1]]),
  ar: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#006c35' });
    appendSvgEl(doc, svg, 'rect', { x: 6, y: 8.2, width: 12, height: 1.6, rx: 0.8, fill: '#ffffff' });
  },
  hi: (doc, svg) => {
    addHStripes(doc, svg, [['#ff9933', 1], ['#ffffff', 1], ['#138808', 1]]);
    appendSvgEl(doc, svg, 'circle', { cx: 12, cy: 9, r: 2.1, fill: 'none', stroke: '#000080', 'stroke-width': 0.7 });
  },
  nl: (doc, svg) => addHStripes(doc, svg, [['#ae1c28', 1], ['#ffffff', 1], ['#21468b', 1]]),
  sv: (doc, svg) => addNordicCross(doc, svg, '#006aa7', '#fecc00'),
  no: (doc, svg) => addNordicCross(doc, svg, '#ba0c2f', '#ffffff', '#00205b'),
  da: (doc, svg) => addNordicCross(doc, svg, '#c60c30', '#ffffff'),
  fi: (doc, svg) => addNordicCross(doc, svg, '#ffffff', '#003580'),
  pl: (doc, svg) => addHStripes(doc, svg, [['#ffffff', 1], ['#dc143c', 1]]),
  tr: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#e30a17' });
    appendSvgEl(doc, svg, 'circle', { cx: 9.5, cy: 9, r: 4, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'circle', { cx: 10.6, cy: 9, r: 3.2, fill: '#e30a17' });
    appendSvgEl(doc, svg, 'polygon', {
      points: '15.2,7.2 15.7,8.6 17.2,8.6 16,9.5 16.4,10.9 15.2,10 14,10.9 14.4,9.5 13.2,8.6 14.7,8.6',
      fill: '#ffffff',
    });
  },
  vi: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#da251d' });
    appendSvgEl(doc, svg, 'polygon', {
      points: '12,4 13.2,7.7 17.1,7.7 14,10 15.2,13.7 12,11.4 8.8,13.7 10,10 6.9,7.7 10.8,7.7',
      fill: '#ffff00',
    });
  },
  th: (doc, svg) => addHStripes(doc, svg, [['#a51931', 1], ['#f4f5f8', 1], ['#2d2a4a', 2], ['#f4f5f8', 1], ['#a51931', 1]]),
  id: (doc, svg) => addHStripes(doc, svg, [['#ff0000', 1], ['#ffffff', 1]]),
  el: (doc, svg) => {
    addHStripes(doc, svg, [
      ['#0d5eaf', 1], ['#ffffff', 1], ['#0d5eaf', 1], ['#ffffff', 1], ['#0d5eaf', 1],
      ['#ffffff', 1], ['#0d5eaf', 1], ['#ffffff', 1], ['#0d5eaf', 1],
    ]);
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 0, width: 10, height: 10, fill: '#0d5eaf' });
    appendSvgEl(doc, svg, 'rect', { x: 4, y: 0, width: 2, height: 10, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 4, width: 10, height: 2, fill: '#ffffff' });
  },
  he: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 2.3, width: 24, height: 2.4, fill: '#0038b8' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 13.3, width: 24, height: 2.4, fill: '#0038b8' });
    appendSvgEl(doc, svg, 'polygon', { points: '12,6.2 14.7,10.8 9.3,10.8', fill: 'none', stroke: '#0038b8', 'stroke-width': 0.8 });
    appendSvgEl(doc, svg, 'polygon', { points: '12,11.8 14.7,7.2 9.3,7.2', fill: 'none', stroke: '#0038b8', 'stroke-width': 0.8 });
  },
  uk: (doc, svg) => addHStripes(doc, svg, [['#0057b7', 1], ['#ffd700', 1]]),
  cs: (doc, svg) => {
    addHStripes(doc, svg, [['#ffffff', 1], ['#d7141a', 1]]);
    appendSvgEl(doc, svg, 'polygon', { points: '0,0 11,9 0,18', fill: '#11457e' });
  },
  ro: (doc, svg) => addVStripes(doc, svg, ['#002b7f', '#fcd116', '#ce1126']),
  hu: (doc, svg) => addHStripes(doc, svg, [['#cd2a3e', 1], ['#ffffff', 1], ['#436f4d', 1]]),
  en: addUsFlag,
  ga: (doc, svg) => addVStripes(doc, svg, ['#169b62', '#ffffff', '#ff883e']),
  cy: (doc, svg) => {
    addHStripes(doc, svg, [['#ffffff', 1], ['#00ab39', 1]]);
    appendSvgEl(doc, svg, 'circle', { cx: 12, cy: 9, r: 3.3, fill: '#d30731' });
  },
  gd: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#005eb8' });
    appendSvgEl(doc, svg, 'path', { d: 'M0 0L24 18M24 0L0 18', stroke: '#ffffff', 'stroke-width': 3.2 });
  },
  ca: (doc, svg) => addHStripes(doc, svg, [
    ['#fcdd09', 1], ['#da121a', 1], ['#fcdd09', 1], ['#da121a', 1], ['#fcdd09', 1],
    ['#da121a', 1], ['#fcdd09', 1], ['#da121a', 1], ['#fcdd09', 1],
  ]),
  eo: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#009900' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 0, width: 10, height: 9, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'polygon', {
      points: '5,1.8 5.8,4 8,4 6.2,5.3 6.9,7.5 5,6.2 3.1,7.5 3.8,5.3 2,4 4.2,4',
      fill: '#009900',
    });
  },
  la: (doc, svg) => addVStripes(doc, svg, ['#ffe000', '#ffffff']),
  sw: (doc, svg) => {
    addHStripes(doc, svg, [['#006600', 1], ['#ffffff', 0.2], ['#bb0000', 1], ['#ffffff', 0.2], ['#000000', 1]]);
  },
  zu: (doc, svg) => {
    addHStripes(doc, svg, [['#de3831', 1], ['#002395', 1]]);
    appendSvgEl(doc, svg, 'path', { d: 'M0 0L11 9L0 18', fill: 'none', stroke: '#ffffff', 'stroke-width': 5 });
    appendSvgEl(doc, svg, 'path', { d: 'M0 0L11 9L0 18M11 9H24', fill: 'none', stroke: '#007a4d', 'stroke-width': 3.2 });
    appendSvgEl(doc, svg, 'polygon', { points: '0,2.5 7.5,9 0,15.5', fill: '#000000' });
  },
  yi: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 3, width: 24, height: 2.4, fill: '#0038b8' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 12.6, width: 24, height: 2.4, fill: '#0038b8' });
  },
  ht: (doc, svg) => addHStripes(doc, svg, [['#00209f', 1], ['#d21034', 1]]),
  tl: (doc, svg) => {
    addHStripes(doc, svg, [['#0038a8', 1], ['#ce1126', 1]]);
    appendSvgEl(doc, svg, 'polygon', { points: '0,0 11,9 0,18', fill: '#ffffff' });
    appendSvgEl(doc, svg, 'circle', { cx: 3.6, cy: 9, r: 1.7, fill: '#fcd116' });
  },
  kl: (doc, svg) => {
    addHStripes(doc, svg, [['#ffffff', 1], ['#d00c33', 1]]);
    appendSvgEl(doc, svg, 'path', { d: 'M4 9a5 5 0 0 1 10 0Z', fill: '#d00c33' });
    appendSvgEl(doc, svg, 'path', { d: 'M4 9a5 5 0 0 0 10 0Z', fill: '#ffffff' });
  },
};

function resolveFlagCode(languageCode: string): string {
  const normalized = languageCode.trim().toLowerCase();
  if (!normalized) {
    return 'globe';
  }
  const direct = FLAG_ALIAS_MAP[normalized] ?? normalized;
  if (FLAG_RENDERERS[direct]) {
    return direct;
  }
  const base = normalized.split(/[-_]/)[0] ?? '';
  const aliasedBase = FLAG_ALIAS_MAP[base] ?? base;
  return FLAG_RENDERERS[aliasedBase] ? aliasedBase : 'globe';
}

function createCourseFlagSvg(doc: Document, languageCode: string): SVGSVGElement {
  const code = resolveFlagCode(languageCode);
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 18');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '13');
  svg.setAttribute('class', 'course-flag-icon');
  svg.setAttribute('data-flag-code', code);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.style.display = 'inline-block';
  svg.style.flexShrink = '0';
  svg.style.borderRadius = '2px';

  const renderer = FLAG_RENDERERS[code];
  if (renderer) {
    renderer(doc, svg);
    addFlagBorder(doc, svg);
    return svg;
  }

  appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, rx: 2, fill: '#eef7ff' });
  appendSvgEl(doc, svg, 'circle', { cx: 12, cy: 9, r: 6.2, fill: 'none', stroke: '#1cb0f6', 'stroke-width': 1.4 });
  appendSvgEl(doc, svg, 'ellipse', { cx: 12, cy: 9, rx: 2.8, ry: 6.2, fill: 'none', stroke: '#1cb0f6', 'stroke-width': 1.2 });
  appendSvgEl(doc, svg, 'line', { x1: 5.8, y1: 9, x2: 18.2, y2: 9, stroke: '#1cb0f6', 'stroke-width': 1.2 });
  return svg;
}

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
    const googleConnected = state.connections.googleSheetsConnected;
    const ankiConnected = state.connections.ankiConnectConnected;
    const allConnected = googleConnected && ankiConnected;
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

      if (!ankiConnected) {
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

    setElementVisible(spreadsheetTagsNoticeEl, showConnections && !googleConnected);

    // 3. Anki Setup Guide Accordion (shown ONLY after failed click while disconnected)
    const showAnkiGuide = state.initialized && !ankiConnected && state.showAnkiGuide;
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
      } else if (state.platform.isFirefoxMobile) {
        setElementVisible(ankiIosNoteEl, false);
        ankiIosNoteEl.replaceChildren();
        setElementVisible(ankiStepsListEl, true);

        const li1 = doc.createElement('li');
        li1.textContent = 'Install AnkiConnectDroid.';

        const li2 = doc.createElement('li');
        li2.textContent = 'Follow its setup instructions.';

        const li3 = doc.createElement('li');
        li3.append(
          doc.createTextNode('Alternatively, '),
          buildInlineApkgButton(doc, 'export as APKG', exportApkg, state.loading),
          doc.createTextNode(' and open the file directly in Anki.'),
        );

        ankiStepsListEl.replaceChildren(li1, li2, li3);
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
    const anyConnected = state.initialized && (googleConnected || ankiConnected);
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

      const tagsNotice = doc.createElement('div');
      tagsNotice.id = 'spreadsheet-tags-notice';
      tagsNotice.className = 'banner banner-info';
      tagsNotice.textContent = 'Link Google Sheets to assign custom Anki tags';

      connAcc.panel.appendChild(connBtnRow);
      connAcc.panel.appendChild(tagsNotice);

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
