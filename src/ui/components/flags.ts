const SVG_NS = 'http://www.w3.org/2000/svg';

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

function addHStripes(
  doc: Document,
  svg: SVGSVGElement,
  bands: ReadonlyArray<readonly [string, number]>,
): void {
  const total = bands.reduce((sum, [, weight]) => sum + weight, 0);
  let y = 0;
  for (const [fill, weight] of bands) {
    const h = (weight / total) * 18;
    appendSvgEl(doc, svg, 'rect', {
      x: 0,
      y: y.toFixed(2),
      width: 24,
      height: (h + 0.05).toFixed(2),
      fill,
    });
    y += h;
  }
}

function addVStripes(doc: Document, svg: SVGSVGElement, colors: readonly string[]): void {
  const w = 24 / colors.length;
  colors.forEach((fill, idx) => {
    appendSvgEl(doc, svg, 'rect', {
      x: (idx * w).toFixed(2),
      y: 0,
      width: (w + 0.05).toFixed(2),
      height: 18,
      fill,
    });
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
  appendSvgEl(doc, svg, 'rect', {
    x: 0,
    y: 0,
    width: 10.2,
    height: (stripeH * 7).toFixed(2),
    fill: '#3c3b6e',
  });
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
  nn: 'no',
  iw: 'he',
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
    for (const [cx, cy] of [
      [10, 2.5],
      [11.6, 4.4],
      [11.6, 6.8],
      [10, 8.6],
    ] as const) {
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
    appendSvgEl(doc, svg, 'circle', {
      cx: 12,
      cy: 9,
      r: 2.1,
      fill: 'none',
      stroke: '#000080',
      'stroke-width': 0.7,
    });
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
  th: (doc, svg) =>
    addHStripes(doc, svg, [
      ['#a51931', 1],
      ['#f4f5f8', 1],
      ['#2d2a4a', 2],
      ['#f4f5f8', 1],
      ['#a51931', 1],
    ]),
  id: (doc, svg) => addHStripes(doc, svg, [['#ff0000', 1], ['#ffffff', 1]]),
  el: (doc, svg) => {
    addHStripes(doc, svg, [
      ['#0d5eaf', 1],
      ['#ffffff', 1],
      ['#0d5eaf', 1],
      ['#ffffff', 1],
      ['#0d5eaf', 1],
      ['#ffffff', 1],
      ['#0d5eaf', 1],
      ['#ffffff', 1],
      ['#0d5eaf', 1],
    ]);
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 0, width: 10, height: 10, fill: '#0d5eaf' });
    appendSvgEl(doc, svg, 'rect', { x: 4, y: 0, width: 2, height: 10, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 4, width: 10, height: 2, fill: '#ffffff' });
  },
  he: (doc, svg) => {
    appendSvgEl(doc, svg, 'rect', { width: 24, height: 18, fill: '#ffffff' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 2.3, width: 24, height: 2.4, fill: '#0038b8' });
    appendSvgEl(doc, svg, 'rect', { x: 0, y: 13.3, width: 24, height: 2.4, fill: '#0038b8' });
    appendSvgEl(doc, svg, 'polygon', {
      points: '12,6.2 14.7,10.8 9.3,10.8',
      fill: 'none',
      stroke: '#0038b8',
      'stroke-width': 0.8,
    });
    appendSvgEl(doc, svg, 'polygon', {
      points: '12,11.8 14.7,7.2 9.3,7.2',
      fill: 'none',
      stroke: '#0038b8',
      'stroke-width': 0.8,
    });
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
  ca: (doc, svg) =>
    addHStripes(doc, svg, [
      ['#fcdd09', 1],
      ['#da121a', 1],
      ['#fcdd09', 1],
      ['#da121a', 1],
      ['#fcdd09', 1],
      ['#da121a', 1],
      ['#fcdd09', 1],
      ['#da121a', 1],
      ['#fcdd09', 1],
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
    addHStripes(doc, svg, [
      ['#006600', 1],
      ['#ffffff', 0.2],
      ['#bb0000', 1],
      ['#ffffff', 0.2],
      ['#000000', 1],
    ]);
  },
  zu: (doc, svg) => {
    addHStripes(doc, svg, [['#de3831', 1], ['#002395', 1]]);
    appendSvgEl(doc, svg, 'path', { d: 'M0 0L11 9L0 18', fill: 'none', stroke: '#ffffff', 'stroke-width': 5 });
    appendSvgEl(doc, svg, 'path', {
      d: 'M0 0L11 9L0 18M11 9H24',
      fill: 'none',
      stroke: '#007a4d',
      'stroke-width': 3.2,
    });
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

export function resolveFlagCode(languageCode: string): string {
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

export function createCourseFlagSvg(doc: Document, languageCode: string): SVGSVGElement {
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
  appendSvgEl(doc, svg, 'circle', {
    cx: 12,
    cy: 9,
    r: 6.2,
    fill: 'none',
    stroke: '#1cb0f6',
    'stroke-width': 1.4,
  });
  appendSvgEl(doc, svg, 'ellipse', {
    cx: 12,
    cy: 9,
    rx: 2.8,
    ry: 6.2,
    fill: 'none',
    stroke: '#1cb0f6',
    'stroke-width': 1.2,
  });
  appendSvgEl(doc, svg, 'line', {
    x1: 5.8,
    y1: 9,
    x2: 18.2,
    y2: 9,
    stroke: '#1cb0f6',
    'stroke-width': 1.2,
  });
  return svg;
}
