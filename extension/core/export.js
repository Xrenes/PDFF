// Builds a normal PDF from laid-out PDFF pages.
// Original page slices are copied as vector graphics, so text stays sharp and
// selectable. Slices that keep their relative position are drawn together, and
// a page nobody edited is copied whole. Rotated or encrypted source pages fall
// back to images supplied by rasterBand().
import { embedStandardFonts, baselineOffset } from './metrics.js';

const DRAW_ORDER = { band: 0, codebg: 1, mark: 2, line: 3 };
const CODE_BG = [0.953, 0.957, 0.965];
const CODE_BORDER = [0.78, 0.81, 0.86];
// The marks of a changed program, as on screen (style.css): changed lines and taken-out lines.
const MARK_FILL = [1, 0.945, 0.722];
const MARK_BAR = [0.961, 0.62, 0.043];
const MARK_BAR_W = 3;
const REMOVED = [0.863, 0.149, 0.149];
const OFFSET_TOLERANCE = 0.01;

function hexToRgb(PDFLib, hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!m) return PDFLib.rgb(0, 0, 0);
  return PDFLib.rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255);
}

async function loadSource(PDFLib, bytes) {
  if (!bytes) return null;
  try {
    return await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    return null; // pdf-lib cannot parse it; slices fall back to images
  }
}

/**
 * Groups band items that sit next to each other in the flow and moved by the
 * same amount, so each group is one clipped copy of the source page.
 */
export function groupBands(items) {
  const groups = [];
  let current = null;
  for (const item of items) {
    const offset = item.kind === 'band' ? item.y - item.cropY : null;
    const joins = current && item.kind === 'band' && item.origPage === current.origPage
      && Math.abs(offset - current.offset) < OFFSET_TOLERANCE;
    if (joins) {
      current.bottom = item.y + item.h;
      current.count += 1;
    } else {
      current = item.kind === 'band'
        ? { origPage: item.origPage, offset, top: item.y, bottom: item.y + item.h, x: item.x, w: item.w, count: 1 }
        : null;
      if (current) groups.push(current);
    }
  }
  return groups;
}

function isUntouched(layoutPage) {
  const bands = layoutPage.items.filter((i) => i.kind === 'band');
  return bands.length > 0 && bands.length === layoutPage.items.length
    && bands.every((b) => b.origPage === bands[0].origPage && Math.abs(b.y - b.cropY) < OFFSET_TOLERANCE);
}

function createBandPainter(PDFLib, out, source, rasterBand) {
  const embedded = new Map();
  const images = new Map();
  const vectorOk = (n) => Boolean(source) && !source.isEncrypted && n >= 1 && n <= source.getPageCount()
    && source.getPage(n - 1).getRotation().angle % 360 === 0;

  async function embeddedPage(n) {
    if (!embedded.has(n)) {
      const src = source.getPage(n - 1);
      const crop = src.getCropBox();
      const page = await out.embedPage(src, {
        left: crop.x, bottom: crop.y, right: crop.x + crop.width, top: crop.y + crop.height,
      });
      embedded.set(n, { page, height: crop.height });
    }
    return embedded.get(n);
  }

  async function vector(page, group, whole) {
    const { page: emb, height } = await embeddedPage(group.origPage);
    const H = page.getHeight();
    const y = H - height - group.offset;
    if (whole) {
      page.drawPage(emb, { x: 0, y });
      return;
    }
    const { pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = PDFLib;
    page.pushOperators(pushGraphicsState(), rectangle(group.x, H - group.bottom, group.w, group.bottom - group.top), clip(), endPath());
    page.drawPage(emb, { x: 0, y });
    page.pushOperators(popGraphicsState());
  }

  async function raster(page, group) {
    if (!rasterBand) {
      throw new Error(`Page ${group.origPage} of the original PDF can't be copied and no image fallback is available.`);
    }
    const cropY = group.top - group.offset;
    const h = group.bottom - group.top;
    const key = `${group.origPage}:${cropY}:${h}`;
    if (!images.has(key)) images.set(key, await out.embedPng(await rasterBand(group.origPage, cropY, h)));
    page.drawImage(images.get(key), { x: group.x, y: page.getHeight() - group.bottom, width: group.w, height: h });
  }

  return {
    draw: (page, group, whole) => (vectorOk(group.origPage) ? vector(page, group, whole) : raster(page, group)),
  };
}

function drawCodeBackground(PDFLib, page, item) {
  const y = page.getHeight() - item.y - item.h;
  page.drawRectangle({ x: item.x, y, width: item.w, height: item.h, color: PDFLib.rgb(...CODE_BG) });
  page.drawRectangle({ x: item.x, y, width: 1.5, height: item.h, color: PDFLib.rgb(...CODE_BORDER) });
}

function drawMark(PDFLib, page, item) {
  const y = page.getHeight() - item.y - item.h;
  if (item.change === 'removed') {
    page.drawRectangle({ x: item.x, y, width: item.w, height: item.h, color: PDFLib.rgb(...REMOVED) });
    return;
  }
  page.drawRectangle({ x: item.x, y, width: item.w, height: item.h, color: PDFLib.rgb(...MARK_FILL) });
  page.drawRectangle({ x: item.x, y, width: MARK_BAR_W, height: item.h, color: PDFLib.rgb(...MARK_BAR) });
}

function drawLine(PDFLib, page, item, fonts) {
  if (!item.text) return;
  const font = fonts.get(item.font) ?? fonts.get('sans');
  page.drawText(item.text, {
    x: item.x,
    y: page.getHeight() - item.y - baselineOffset(item.family, item.size, item.h),
    size: item.size,
    font,
    color: hexToRgb(PDFLib, item.color),
  });
}

/**
 * @param {{PDFLib: object, doc: object, pages: object[], originalPdf: Uint8Array|null,
 *   rasterBand?: (origPage:number, cropY:number, h:number) => Promise<Uint8Array>}} input
 * @returns {Promise<Uint8Array>} PDF bytes
 */
export async function exportPdf({ PDFLib, doc, pages, originalPdf, rasterBand = null }) {
  const out = await PDFLib.PDFDocument.create();
  out.setTitle(doc.meta?.title || 'PDFF document');
  out.setCreator('PDFF');
  out.setProducer('PDFF (pdf-lib)');
  const fonts = await embedStandardFonts(out);
  const painter = createBandPainter(PDFLib, out, await loadSource(PDFLib, originalPdf), rasterBand);
  for (const layoutPage of pages) {
    const page = out.addPage([layoutPage.width, layoutPage.height]);
    const whole = isUntouched(layoutPage);
    for (const group of groupBands(layoutPage.items)) await painter.draw(page, group, whole);
    const rest = layoutPage.items
      .filter((i) => i.kind === 'codebg' || i.kind === 'mark' || i.kind === 'line')
      .sort((a, b) => DRAW_ORDER[a.kind] - DRAW_ORDER[b.kind]);
    for (const item of rest) {
      if (item.kind === 'codebg') drawCodeBackground(PDFLib, page, item);
      else if (item.kind === 'mark') drawMark(PDFLib, page, item);
      else drawLine(PDFLib, page, item, fonts);
    }
  }
  return out.save();
}
