// Draws laid-out pages as positioned elements. Original page slices ("bands")
// show a crop of the rendered page image, so they look exactly like the PDF. Each band
// also carries an invisible text layer laid over the picture, so its words can be
// selected, copied and found with Ctrl+F, as in any PDF viewer.
// A page whose content did not change keeps its elements untouched.
import { itemsToLines, lineText } from '../core/textify.js';

export const PX_PER_PT = 96 / 72;
// Marks of a changed program sit on the code background, under the code.
const DRAW_ORDER = Object.freeze({ band: 0, codebg: 1, mark: 1.5 });
const CODE_BORDER_PT = 1.5;
export const MARK_BAR_PT = 3;
const PENDING_TEXT = 'AI is writing';
// Where the baseline sits in a line box 1em high, as a share of the font size.
const ASCENT = 0.85;

/** The screen fonts behind the f-sans / f-serif / f-mono classes (same widths as the PDF fonts). */
export const FONT_STACKS = Object.freeze({
  sans: 'Arial, "Liberation Sans", Helvetica, sans-serif',
  serif: '"Times New Roman", "Liberation Serif", Times, serif',
  mono: '"Courier New", "Liberation Mono", Courier, monospace',
});

const px = (value) => `${Math.round(value * 100) / 100}px`;

export function pageLabel(page) {
  const n = page.sectionIndex + 1;
  return page.pageInSection === 0 ? `Page ${n}` : `Page ${n} · continued`;
}

/** A CSS/canvas font string such as "bold 14px Arial, …". */
export function cssFont({ family = 'sans', bold = false, italic = false }, sizePx) {
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${px(sizePx)} ${FONT_STACKS[family] ?? FONT_STACKS.sans}`;
}

let measurer = null;

function textWidth(text, font) {
  measurer ??= document.createElement('canvas').getContext('2d');
  measurer.font = font;
  return measurer.measureText(text).width;
}

function place(el, item, scale) {
  el.style.left = px(item.x * scale);
  el.style.top = px(item.y * scale);
  el.style.width = px(item.w * scale);
  el.style.height = px(item.h * scale);
}

/** One invisible line of text per line of the slice, stretched to cover the printed words. */
function addTextLayer(el, pieces, item, scale) {
  for (const line of itemsToLines(pieces)) {
    const text = lineText(line.items);
    const first = line.items[0];
    const last = line.items[line.items.length - 1];
    const width = (last.x + last.w - first.x) * scale;
    const size = Math.max(...line.items.map((i) => i.size)) * scale;
    if (text && width > 0 && size > 0) {
      const span = document.createElement('span');
      span.className = `tl f-${first.family ?? 'sans'}${first.bold ? ' b' : ''}${first.italic ? ' i' : ''}`;
      span.textContent = text;
      span.style.left = px(first.x * scale);
      span.style.top = px((line.y - item.cropY) * scale - size * ASCENT);
      span.style.fontSize = px(size);
      const natural = textWidth(text, cssFont(first, size));
      if (natural > 0) span.style.transform = `scaleX(${(width / natural).toFixed(4)})`;
      el.append(span);
    }
  }
}

function bandElement(item, page, scale, images, pieces) {
  const el = document.createElement('div');
  el.className = 'item band';
  const image = images.get(item.origPage);
  if (image) {
    el.style.backgroundImage = `url("${image.url}")`;
    el.style.backgroundSize = `${px(page.width * scale)} ${px(page.height * scale)}`;
    el.style.backgroundPosition = `0 ${px(-item.cropY * scale)}`;
  } else {
    el.classList.add('loading');
  }
  if (pieces?.length) addTextLayer(el, pieces, item, scale);
  return el;
}

function textElement(item, scale, className, text, color = null) {
  const el = document.createElement('div');
  el.className = `item ${className} f-${item.family}${item.bold ? ' b' : ''}${item.italic ? ' i' : ''}`;
  el.style.fontSize = px(item.size * scale);
  el.style.lineHeight = px(item.h * scale);
  if (color) el.style.color = color;
  el.textContent = text;
  return el;
}

function codeBackground(scale) {
  const el = document.createElement('div');
  el.className = 'item codebg';
  el.style.borderLeftWidth = px(CODE_BORDER_PT * scale);
  return el;
}

/** Where a changed program differs from the original: a changed line, or where lines were taken out. */
function changeMark(item, scale) {
  const el = document.createElement('div');
  el.className = `item mark ${item.change}`;
  if (item.change !== 'removed') el.style.borderLeftWidth = px(MARK_BAR_PT * scale);
  return el;
}

function itemElement(item, page, scale, images, textOf) {
  let el;
  if (item.kind === 'band') el = bandElement(item, page, scale, images, textOf(item.blockId));
  else if (item.kind === 'codebg') el = codeBackground(scale);
  else if (item.kind === 'mark') el = changeMark(item, scale);
  else if (item.kind === 'line') el = textElement(item, scale, item.code ? 'line code' : 'line', item.text, item.color);
  else if (item.kind === 'pending') el = textElement(item, scale, 'note pending', PENDING_TEXT);
  else if (item.kind === 'error') {
    el = textElement(item, scale, 'note error', item.text);
    el.title = item.text;
  } else el = textElement(item, scale, 'note empty', '');
  place(el, item, scale);
  el.dataset.blockId = item.blockId;
  el.dataset.kind = item.kind;
  if (item.ai) el.classList.add('ai');
  if (item.title) el.title = item.title;
  return el;
}

/** Changes whenever what a page shows changes (its items, or a page image arriving). */
export function pageSignature(page, images) {
  const urls = page.items.filter((i) => i.kind === 'band').map((i) => images.get(i.origPage)?.url ?? '');
  return JSON.stringify([page.width, page.height, page.items, urls]);
}

function fillPage(el, page, scale, images, textOf) {
  el.style.width = px(page.width * scale);
  el.style.height = px(page.height * scale);
  el.classList.toggle('continued', page.pageInSection > 0);
  const ordered = [...page.items].sort((a, b) => (DRAW_ORDER[a.kind] ?? 2) - (DRAW_ORDER[b.kind] ?? 2));
  el.replaceChildren(...ordered.map((item) => itemElement(item, page, scale, images, textOf)));
}

function labelPage(el, page) {
  const label = pageLabel(page);
  el.dataset.key = page.key;
  el.dataset.pageIndex = String(page.index);
  el.dataset.sectionIndex = String(page.sectionIndex);
  el.dataset.label = label;
  el.setAttribute('aria-label', label);
}

/**
 * Turns a page in place for viewing (degrees clockwise: 0, 90, 180 or 270). The margins
 * make the turned page take up its turned size, so pages never overlap.
 */
function turnPage(el, page, scale, rotation) {
  const sideways = rotation % 180 !== 0;
  const w = page.width * scale;
  const h = page.height * scale;
  el.style.transform = rotation ? `rotate(${rotation}deg)` : '';
  el.style.margin = sideways ? `${px((w - h) / 2)} ${px((h - w) / 2)}` : '';
}

/**
 * @param {HTMLElement} container element that holds the page elements
 * @returns {{render: (view: {pages: object[], zoom: number, images: Map, rotation?: number,
 *   textOf?: (blockId: string) => object[]|undefined}) => void, reset: () => void}}
 *   textOf gives the text pieces of a band, for its text layer
 */
export function createRenderer(container) {
  let cache = new Map(); // page key -> { el, sig }

  function render({ pages, zoom, images, rotation = 0, textOf = () => undefined }) {
    const scale = zoom * PX_PER_PT;
    const keep = new Set(pages.map((p) => p.key));
    for (const [key, entry] of cache) {
      if (!keep.has(key)) entry.el.remove();
    }
    const next = new Map();
    pages.forEach((page, i) => {
      const sig = `${zoom}|${pageSignature(page, images)}`;
      const old = cache.get(page.key);
      const el = old?.el ?? Object.assign(document.createElement('div'), { className: 'page' });
      if (old?.sig !== sig) fillPage(el, page, scale, images, textOf);
      labelPage(el, page);
      turnPage(el, page, scale, rotation);
      if (container.children[i] !== el) container.insertBefore(el, container.children[i] ?? null);
      next.set(page.key, { el, sig });
    });
    cache = next;
  }

  function reset() {
    cache = new Map();
    container.replaceChildren();
  }

  return { render, reset };
}
