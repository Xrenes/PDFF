// Draws laid-out pages as positioned elements. Original page slices ("bands")
// show a crop of the rendered page image, so they look exactly like the PDF.
// A page whose content did not change keeps its elements untouched.

export const PX_PER_PT = 96 / 72;
const DRAW_ORDER = Object.freeze({ band: 0, codebg: 1 });
const CODE_BORDER_PT = 1.5;
const PENDING_TEXT = 'AI is writing';

const px = (value) => `${Math.round(value * 100) / 100}px`;

export function pageLabel(page) {
  const n = page.sectionIndex + 1;
  return page.pageInSection === 0 ? `Page ${n}` : `Page ${n} · continued`;
}

function place(el, item, scale) {
  el.style.left = px(item.x * scale);
  el.style.top = px(item.y * scale);
  el.style.width = px(item.w * scale);
  el.style.height = px(item.h * scale);
}

function bandElement(item, page, scale, images) {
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

function itemElement(item, page, scale, images) {
  let el;
  if (item.kind === 'band') el = bandElement(item, page, scale, images);
  else if (item.kind === 'codebg') el = codeBackground(scale);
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
  return el;
}

function signature(page, zoom, images) {
  const urls = page.items.filter((i) => i.kind === 'band').map((i) => images.get(i.origPage)?.url ?? '');
  return JSON.stringify([zoom, page.width, page.height, page.items, urls]);
}

function fillPage(el, page, scale, images) {
  el.style.width = px(page.width * scale);
  el.style.height = px(page.height * scale);
  el.classList.toggle('continued', page.pageInSection > 0);
  const ordered = [...page.items].sort((a, b) => (DRAW_ORDER[a.kind] ?? 2) - (DRAW_ORDER[b.kind] ?? 2));
  el.replaceChildren(...ordered.map((item) => itemElement(item, page, scale, images)));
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
 * @param {HTMLElement} container element that holds the page elements
 * @returns {{render: (view: {pages: object[], zoom: number, images: Map}) => void, reset: () => void}}
 */
export function createRenderer(container) {
  let cache = new Map(); // page key -> { el, sig }

  function render({ pages, zoom, images }) {
    const scale = zoom * PX_PER_PT;
    const keep = new Set(pages.map((p) => p.key));
    for (const [key, entry] of cache) {
      if (!keep.has(key)) entry.el.remove();
    }
    const next = new Map();
    pages.forEach((page, i) => {
      const sig = signature(page, zoom, images);
      const old = cache.get(page.key);
      const el = old?.el ?? Object.assign(document.createElement('div'), { className: 'page' });
      if (old?.sig !== sig) fillPage(el, page, scale, images);
      labelPage(el, page);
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
