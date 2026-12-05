// Compares an editor page screenshot with a PDF page that the extension's own pdf.js
// renders at the same size: where the ink rows are, and the mean pixel difference.
import { writeFileSync } from 'node:fs';

const ROUND = (n, places) => Math.round(n * 10 ** places) / 10 ** places;

// Runs inside the extension page, so it must not use anything from this module.
async function inPageCompare({ png, pdf, pageNumber, keepImage, scale, dx, dy }) {
  const lib = (file) => chrome.runtime.getURL(`lib/pdfjs/${file}`);
  const pdfjs = await import(lib('pdf.min.mjs'));
  pdfjs.GlobalWorkerOptions.workerSrc = lib('pdf.worker.min.mjs');
  const shot = new Image();
  shot.src = `data:image/png;base64,${png}`;
  await shot.decode();
  const width = shot.naturalWidth;
  const height = shot.naturalHeight;

  const task = pdfjs.getDocument({
    data: Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0)),
    standardFontDataUrl: lib('standard_fonts/'),
    cMapUrl: lib('cmaps/'),
    cMapPacked: true,
    wasmUrl: lib('wasm/'),
    iccUrl: lib('iccs/'),
  });
  const doc = await task.promise;
  const page = await doc.getPage(pageNumber);
  // Same scale as the editor, shifted by the part of a pixel the screenshot cut off.
  const viewport = page.getViewport({ scale, offsetX: -dx, offsetY: -dy });
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  await page.render({ canvas, viewport }).promise;
  await task.destroy();

  const other = document.createElement('canvas');
  other.width = width;
  other.height = height;
  const otherCtx = other.getContext('2d', { willReadFrequently: true });
  otherCtx.drawImage(shot, 0, 0);
  const a = ctx.getImageData(0, 0, width, height).data;
  const b = otherCtx.getImageData(0, 0, width, height).data;

  const lum = (d, i) => (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
  const inkRows = (d) => Array.from({ length: height }, (_, y) => {
    for (let x = 0; x < width; x += 1) if (lum(d, (y * width + x) * 4) < 160) return true;
    return false;
  });
  const rowsA = inkRows(a);
  const rowsB = inkRows(b);
  const near = (rows, y) => rows.slice(Math.max(0, y - 2), y + 3).some(Boolean);
  let relevant = 0;
  let matched = 0;
  for (let y = 0; y < height; y += 1) {
    if (!rowsA[y] && !rowsB[y]) continue;
    relevant += 1;
    if ((!rowsA[y] || near(rowsB, y)) && (!rowsB[y] || near(rowsA, y))) matched += 1;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) diff += Math.abs(lum(a, i) - lum(b, i));
  return {
    rowAgreement: relevant ? matched / relevant : 1,
    meanDiff: diff / (width * height),
    width,
    height,
    image: keepImage ? canvas.toDataURL('image/png').split(',')[1] : null,
  };
}

/**
 * @param {import('playwright').Page} page an extension page (has chrome.runtime)
 * @param {{png: Buffer, scale: number, dx: number, dy: number}} shot screenshot of one editor page,
 *   its CSS pixels per point, and where it starts inside the page
 * @param {Uint8Array} pdfBytes the PDF to compare with
 * @param {number} pageNumber 1-based page of the PDF
 * @param {string|null} savePngPath where to save the PDF render, if wanted
 * @returns {Promise<{rowAgreement: number, meanDiff: number, width: number, height: number}>}
 */
export async function compareWithPdf(page, shot, pdfBytes, pageNumber, savePngPath = null) {
  const { image, ...result } = await page.evaluate(inPageCompare, {
    png: Buffer.from(shot.png).toString('base64'),
    scale: shot.scale,
    dx: shot.dx,
    dy: shot.dy,
    pdf: Buffer.from(pdfBytes).toString('base64'),
    pageNumber,
    keepImage: Boolean(savePngPath),
  });
  if (savePngPath && image) writeFileSync(savePngPath, Buffer.from(image, 'base64'));
  return { ...result, rowAgreement: ROUND(result.rowAgreement, 4), meanDiff: ROUND(result.meanDiff, 2) };
}
