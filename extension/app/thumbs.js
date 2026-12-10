// Page thumbnails for the sidebar. They are drawn on canvases from the same layout as
// the pages: light to draw, and Ctrl+F does not find their words a second time. A
// thumbnail is redrawn only when its page changed, and only once it scrolls into view.
import { pageSignature, cssFont } from './render.js';

const MAX_W = 140; // CSS px
const MAX_H = 190;
const PICTURE_WIDTH = 320; // page pictures are shrunk to this width once, then reused
const SYNC_MS = 200;
const DRAW_ORDER = Object.freeze({ band: 0, codebg: 1, mark: 1.5 });
const MARK_BAR_PT = 3;
const COLORS = Object.freeze({
  loading: '#eceae4',
  codeBg: 'rgb(243, 244, 246)',
  codeBorder: 'rgb(199, 207, 219)',
  markFill: '#fff1b8',
  markBar: '#f59e0b',
  removed: '#dc2626',
  pending: '#e8701a',
  error: '#c1362c',
});

/** CSS size of a thumbnail, and the scale (CSS px per point) it is drawn at. */
export function thumbSize(page, rotation = 0) {
  const sideways = rotation % 180 !== 0;
  const scale = Math.min(MAX_W / (sideways ? page.height : page.width), MAX_H / (sideways ? page.width : page.height));
  return { scale, width: page.width * scale, height: page.height * scale, sideways };
}

function itemText(item) {
  if (item.kind === 'line' || item.kind === 'error') return item.text ?? '';
  return item.kind === 'pending' ? 'AI is writing' : '';
}

function paintItem(ctx, item, page, pictures) {
  if (item.kind === 'band') {
    const picture = pictures.get(item.origPage);
    if (picture) {
      const k = picture.width / page.width;
      ctx.drawImage(picture, 0, item.cropY * k, picture.width, item.h * k, 0, item.y, page.width, item.h);
    } else {
      ctx.fillStyle = COLORS.loading;
      ctx.fillRect(item.x, item.y, item.w, item.h);
    }
    return;
  }
  if (item.kind === 'codebg') {
    ctx.fillStyle = COLORS.codeBg;
    ctx.fillRect(item.x, item.y, item.w, item.h);
    ctx.fillStyle = COLORS.codeBorder;
    ctx.fillRect(item.x, item.y, 1.5, item.h);
    return;
  }
  if (item.kind === 'mark') {
    ctx.fillStyle = item.change === 'removed' ? COLORS.removed : COLORS.markFill;
    ctx.fillRect(item.x, item.y, item.w, item.h);
    if (item.change !== 'removed') {
      ctx.fillStyle = COLORS.markBar;
      ctx.fillRect(item.x, item.y, MARK_BAR_PT, item.h);
    }
    return;
  }
  const text = itemText(item);
  if (!text) return;
  ctx.font = cssFont(item, item.size); // canvas units are points here
  ctx.fillStyle = COLORS[item.kind] ?? item.color ?? '#000000';
  ctx.fillText(text, item.x, item.y + item.size);
}

/**
 * @param {{container: HTMLElement, onPick: (pageIndex: number) => void}} parts
 * @returns {{update: (view: {pages: object[], images: Map, rotation: number}) => void,
 *   setCurrent: (pageIndex: number) => void}}
 */
export function createThumbnails({ container, onPick }) {
  const entryOf = new WeakMap(); // element -> entry
  let entries = [];
  let byKey = new Map();
  let latest = null;
  let timer = null;
  let images = new Map();
  let pictures = new Map(); // original page number -> Promise<ImageBitmap|null>
  let current = -1;

  const observer = new IntersectionObserver((records) => {
    for (const record of records) {
      const entry = entryOf.get(record.target);
      if (!entry) continue;
      entry.visible = record.isIntersecting;
      if (entry.visible) draw(entry);
    }
  }, { root: container, rootMargin: '300px 0px' });

  function pictureOf(n) {
    if (!pictures.has(n)) {
      const image = images.get(n);
      if (!image) return Promise.resolve(null); // not drawn yet: the page is drawn again when it is
      pictures.set(n, createImageBitmap(image.blob, { resizeWidth: PICTURE_WIDTH, resizeQuality: 'medium' }).catch(() => null));
    }
    return pictures.get(n);
  }

  function dropPictures() {
    for (const picture of pictures.values()) picture.then((bitmap) => bitmap?.close());
    pictures = new Map();
  }

  async function draw(entry) {
    if (entry.drawn === entry.sig) return;
    const { page, sig, scale } = entry;
    entry.token += 1;
    const token = entry.token;
    const needed = [...new Set(page.items.filter((i) => i.kind === 'band').map((i) => i.origPage))];
    const loaded = new Map(await Promise.all(needed.map(async (n) => [n, await pictureOf(n)])));
    if (token !== entry.token) return; // a newer drawing of this page started meanwhile
    const ratio = window.devicePixelRatio || 1;
    const { canvas } = entry;
    canvas.width = Math.max(1, Math.round(page.width * scale * ratio));
    canvas.height = Math.max(1, Math.round(page.height * scale * ratio));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(scale * ratio, 0, 0, scale * ratio, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, page.width, page.height);
    const ordered = [...page.items].sort((a, b) => (DRAW_ORDER[a.kind] ?? 2) - (DRAW_ORDER[b.kind] ?? 2));
    for (const item of ordered) paintItem(ctx, item, page, loaded);
    entry.drawn = sig;
  }

  function makeEntry(page) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'thumb';
    const frame = document.createElement('span');
    frame.className = 'thumb-frame';
    const canvas = document.createElement('canvas');
    frame.append(canvas);
    el.append(frame);
    const entry = { el, frame, canvas, page, sig: '', drawn: null, scale: 1, visible: false, token: 0 };
    entryOf.set(el, entry);
    el.addEventListener('click', () => onPick(entry.page.index));
    observer.observe(el);
    return entry;
  }

  function shape(entry, rotation) {
    const { scale, width, height, sideways } = thumbSize(entry.page, rotation);
    entry.scale = scale;
    entry.frame.style.width = `${sideways ? height : width}px`;
    entry.frame.style.height = `${sideways ? width : height}px`;
    entry.canvas.style.width = `${width}px`;
    entry.canvas.style.height = `${height}px`;
    entry.canvas.style.transform = `translate(-50%, -50%)${rotation ? ` rotate(${rotation}deg)` : ''}`;
  }

  function label(entry) {
    const n = String(entry.page.index + 1);
    entry.el.dataset.n = n; // shown by CSS, so Ctrl+F does not find page numbers
    entry.el.setAttribute('aria-label', `Page ${n}`);
  }

  function keepInView(el) {
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < container.scrollTop) container.scrollTop = top - 8;
    else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight + 8;
  }

  function markCurrent() {
    for (const entry of entries) {
      const on = entry.page.index === current;
      entry.el.classList.toggle('current', on);
      if (on) entry.el.setAttribute('aria-current', 'page');
      else entry.el.removeAttribute('aria-current');
    }
  }

  function sync() {
    timer = null;
    if (!latest) return;
    const { pages, images: nextImages, rotation } = latest;
    if (nextImages !== images) {
      dropPictures();
      images = nextImages;
    }
    const next = new Map();
    entries = pages.map((page, i) => {
      const entry = byKey.get(page.key) ?? makeEntry(page);
      entry.page = page;
      entry.sig = `${rotation}|${pageSignature(page, images)}`;
      shape(entry, rotation);
      label(entry);
      if (container.children[i] !== entry.el) container.insertBefore(entry.el, container.children[i] ?? null);
      next.set(page.key, entry);
      return entry;
    });
    for (const [key, entry] of byKey) {
      if (!next.has(key)) {
        observer.unobserve(entry.el);
        entry.el.remove();
      }
    }
    byKey = next;
    markCurrent();
    for (const entry of entries) if (entry.visible) draw(entry);
  }

  /** Takes the latest layout; thumbnails follow it a moment later, not on every keystroke. */
  function update(view) {
    latest = view;
    timer ??= setTimeout(sync, entries.length && view.pages.length ? SYNC_MS : 0);
  }

  function setCurrent(pageIndex) {
    if (pageIndex === current) return;
    current = pageIndex;
    markCurrent();
    const entry = entries.find((e) => e.page.index === pageIndex);
    if (entry) keepInView(entry.el);
  }

  return { update, setCurrent };
}
