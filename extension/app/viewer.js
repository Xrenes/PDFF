// The viewer around the pages, as in a PDF viewer's toolbar: which page is in view,
// going to a page, zoom levels, and fitting a page to the window.

export const ZOOM_LEVELS = Object.freeze([0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]);
export const MIN_ZOOM = ZOOM_LEVELS[0];
export const MAX_ZOOM = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
const SETTLE_MS = 120;

export function clampZoom(zoom) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** The next zoom level up (direction 1) or down (-1) from any zoom, a fitted one too. */
export function nextZoom(zoom, direction) {
  const eps = 1e-3;
  if (direction > 0) return ZOOM_LEVELS.find((z) => z > zoom + eps) ?? MAX_ZOOM;
  return [...ZOOM_LEVELS].reverse().find((z) => z < zoom - eps) ?? MIN_ZOOM;
}

/** "150", "150%" or " 75 % " -> 1.5 or 0.75 (within the zoom limits); null when it is not a number. */
export function parseZoom(text) {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(String(text ?? ''));
  if (!match) return null;
  const value = Number(match[1].replace(',', '.')) / 100;
  return value > 0 ? clampZoom(value) : null;
}

/** "3" -> 2 (a page index) when there is such a page, else null. */
export function parsePage(text, count) {
  const n = Number(String(text ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : null;
}

/**
 * The zoom that fits a page into a box of CSS pixels. 'width': the page is as wide as the
 * box; 'page': all of the page is visible. Turned pages count with their turned size.
 */
export function fitZoom(mode, page, rotation, box, pxPerPt) {
  const sideways = rotation % 180 !== 0;
  const w = (sideways ? page.height : page.width) * pxPerPt;
  const h = (sideways ? page.width : page.height) * pxPerPt;
  const zoom = mode === 'page' ? Math.min(box.width / w, box.height / h) : box.width / w;
  return clampZoom(Math.floor(zoom * 1000) / 1000);
}

/** Index of the box that shows most of itself between top and bottom (ties: the first), or -1. */
export function mostVisible(boxes, top, bottom) {
  let best = -1;
  let shown = 0;
  boxes.forEach((box, i) => {
    const seen = Math.min(bottom, box.bottom) - Math.max(top, box.top);
    if (seen > shown + 0.5) {
      best = i;
      shown = seen;
    }
  });
  return best;
}

/** Scrolls so that a page's top edge sits `gap` pixels below the top of the viewport. */
export function scrollToPage(viewport, pageEl, gap = 8) {
  viewport.scrollTop += pageEl.getBoundingClientRect().top - viewport.getBoundingClientRect().top - gap;
}

/**
 * Follows which page is in view while scrolling. A page chosen with goTo() stays the
 * current one even when the page below it shows more (near the end of the document).
 * @param {{viewport: HTMLElement, pagesEl: HTMLElement, onChange: (index: number) => void}} parts
 */
export function createPageTracker({ viewport, pagesEl, onChange }) {
  let current = 0;
  let frame = 0;
  let chosenAt = 0;

  function set(index) {
    if (index === current) return;
    current = index;
    onChange(current);
  }

  function measure() {
    frame = 0;
    const pages = [...pagesEl.children];
    if (!pages.length) {
      set(0);
      return;
    }
    if (performance.now() - chosenAt < SETTLE_MS) {
      set(Math.min(current, pages.length - 1));
      return;
    }
    const view = viewport.getBoundingClientRect();
    const scrolled = viewport.scrollTop > 0 && viewport.scrollHeight > viewport.clientHeight + 2;
    const atEnd = scrolled && viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2;
    const index = atEnd ? pages.length - 1 : mostVisible(pages.map((el) => el.getBoundingClientRect()), view.top, view.bottom);
    set(index === -1 ? Math.min(current, pages.length - 1) : index);
  }

  function refresh() {
    frame ||= requestAnimationFrame(measure);
  }

  function goTo(index, gap = 8) {
    const el = pagesEl.children[index];
    if (!el) return;
    scrollToPage(viewport, el, gap);
    chosenAt = performance.now();
    set(index);
  }

  viewport.addEventListener('scroll', refresh, { passive: true });
  return { current: () => current, refresh, goTo };
}
