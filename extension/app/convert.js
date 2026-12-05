// PDF -> PDFF with pdf.js: renders each page, finds its content bands, reads its
// text, and keeps the rendered page as the image the bands are cut from.
import { rowStats, findBands, markPinned } from '../core/bands.js';
import { buildSection } from '../core/sections.js';
import { createDoc } from '../core/doc.js';
import { LIMITS } from '../core/format.js';

const PDFJS_DIR = new URL('../lib/pdfjs/', import.meta.url).href;
export const RENDER_SCALE = 2;
const MAX_CANVAS_SIDE = 5000;

let pdfjsPromise = null;

/** Loads pdf.js on first use (it is large). */
export function loadPdfjs() {
  pdfjsPromise ??= import('../lib/pdfjs/pdf.min.mjs')
    .then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_DIR}pdf.worker.min.mjs`;
      return pdfjs;
    })
    .catch((error) => {
      pdfjsPromise = null;
      throw new Error(`The PDF reader failed to load: ${error.message}`);
    });
  return pdfjsPromise;
}

function pdfjsOptions(bytes) {
  return {
    data: bytes.slice(), // pdf.js takes ownership of the buffer it gets; keep ours intact
    cMapUrl: `${PDFJS_DIR}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_DIR}standard_fonts/`,
    wasmUrl: `${PDFJS_DIR}wasm/`,
    iccUrl: `${PDFJS_DIR}iccs/`,
    verbosity: 0,
  };
}

function friendlyError(error) {
  if (error?.name === 'PasswordException') {
    return new Error('This PDF is password-protected. Remove the password, then open it again.');
  }
  if (error?.name === 'InvalidPDFException') return new Error("This file isn't a valid PDF, or it is damaged.");
  return new Error(`Couldn't read this PDF: ${error?.message ?? error}`);
}

async function openPdf(pdfjs, bytes) {
  const task = pdfjs.getDocument(pdfjsOptions(bytes));
  try {
    return { task, pdf: await task.promise };
  } catch (error) {
    await task.destroy();
    throw friendlyError(error);
  }
}

async function renderPage(page) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(RENDER_SCALE, MAX_CANVAS_SIDE / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport }).promise;
  return { canvas, ctx, scale, width: base.width, height: base.height, base };
}

function releaseCanvas(render) {
  render.canvas.width = 0;
  render.canvas.height = 0;
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('A page could not be drawn.'))), 'image/png');
  });
}

async function pageImage(render) {
  const blob = await canvasToBlob(render.canvas);
  return {
    url: URL.createObjectURL(blob),
    blob,
    scale: render.scale,
    width: render.canvas.width,
    height: render.canvas.height,
  };
}

function findPageBands(render) {
  const { canvas, ctx, scale, height } = render;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return markPinned(findBands(rowStats(data, canvas.width, canvas.height), scale, canvas.width), height);
}

function fontInfo(page, fontName) {
  try {
    return page.commonObjs.has(fontName) ? page.commonObjs.get(fontName) : null;
  } catch {
    return null; // font not loaded: fall back to the generic family pdf.js reports
  }
}

/** sans / serif / mono plus bold and italic, from the font name and pdf.js hints. */
function fontStyle(page, fontName, genericFamily) {
  const font = fontInfo(page, fontName);
  const name = String(font?.name ?? '');
  let family = 'sans';
  if (font?.isMonospace || genericFamily === 'monospace' || /mono|courier|consol|menlo/i.test(name)) family = 'mono';
  else if (/sans/i.test(name)) family = 'sans';
  else if (font?.isSerifFont || genericFamily === 'serif' || /times|serif|roman|georgia|garamond|cambria|palatino|minion|book/i.test(name)) family = 'serif';
  return {
    family,
    bold: Boolean(font?.bold || font?.black) || /bold|black|heavy|semibold|demi/i.test(name),
    italic: Boolean(font?.italic) || /italic|oblique/i.test(name),
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

async function extractItems(pdfjs, page, viewport) {
  const content = await page.getTextContent();
  const items = [];
  for (const item of content.items) {
    if (!item.str?.trim()) continue;
    const tx = pdfjs.Util.transform(viewport.transform, item.transform);
    const size = Math.hypot(tx[2], tx[3]);
    if (!(size > 0)) continue;
    const generic = content.styles[item.fontName]?.fontFamily;
    items.push({
      s: item.str,
      x: round2(tx[4]),
      y: round2(tx[5]),
      size: round2(size),
      w: round2(item.width),
      ...fontStyle(page, item.fontName, generic),
    });
  }
  return items;
}

/** Frees the page images (object URLs) of a document that is closed or was never shown. */
export function revokeImages(images) {
  for (const image of images.values()) URL.revokeObjectURL(image.url);
}

/** One page: its section (slices + text pieces) and its image, stored in `images`. */
async function convertPage(pdfjs, pdf, n, images) {
  const page = await pdf.getPage(n);
  const render = await renderPage(page);
  const bands = findPageBands(render);
  const items = await extractItems(pdfjs, page, render.base);
  images.set(n, await pageImage(render));
  releaseCanvas(render);
  page.cleanup();
  return buildSection({ origPage: n, width: render.width, height: render.height, rotation: page.rotate, bands, items });
}

/**
 * Converts PDF bytes into a PDFF document plus one image per page.
 * Resolves to null if isCancelled() turns true (another file was opened meanwhile).
 * @returns {Promise<{doc: object, images: Map<number, object>}|null>}
 */
export async function convertPdf(bytes, { title = 'Untitled', onProgress = () => {}, isCancelled = () => false } = {}) {
  const pdfjs = await loadPdfjs();
  const { task, pdf } = await openPdf(pdfjs, bytes);
  const images = new Map();
  try {
    if (pdf.numPages > LIMITS.pages) {
      throw new Error(`This PDF has ${pdf.numPages} pages. PDFF opens PDFs with up to ${LIMITS.pages} pages.`);
    }
    const sections = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
      if (isCancelled()) {
        revokeImages(images);
        return null;
      }
      onProgress(n, pdf.numPages);
      sections.push(await convertPage(pdfjs, pdf, n, images));
    }
    return { doc: createDoc({ title, source: { type: 'pdf', pages: pdf.numPages }, sections }), images };
  } catch (error) {
    revokeImages(images);
    throw error;
  } finally {
    await task.destroy();
  }
}

/** Renders the original pages of an opened .pdff, calling onImage(pageNumber, image) per page. */
export async function renderImages(bytes, onImage, { isCancelled = () => false } = {}) {
  const pdfjs = await loadPdfjs();
  const { task, pdf } = await openPdf(pdfjs, bytes);
  try {
    for (let n = 1; n <= pdf.numPages && !isCancelled(); n += 1) {
      const page = await pdf.getPage(n);
      const render = await renderPage(page);
      onImage(n, await pageImage(render));
      releaseCanvas(render);
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}

/** PNG bytes of a horizontal slice of a page image (cropY and h in points). */
export async function cropToPng(image, cropY, h) {
  const bitmap = await createImageBitmap(image.blob);
  try {
    const top = Math.max(0, Math.floor(cropY * image.scale));
    const height = Math.max(1, Math.min(bitmap.height - top, Math.ceil(h * image.scale)));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(bitmap, 0, top, bitmap.width, height, 0, 0, bitmap.width, height);
    const blob = await canvasToBlob(canvas);
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}
