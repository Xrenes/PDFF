import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PDFLib from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createMetrics, sanitizeText, baselineOffset, STANDARD_FONTS } from '../../extension/core/metrics.js';
import { layoutDocument } from '../../extension/core/layout.js';
import { exportPdf, groupBands } from '../../extension/core/export.js';
import { band, textBlock, docOf } from './helpers.js';

const W = 595.28;
const H = 841.89;
const TINY_PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64',
));
const metricsPromise = createMetrics(PDFLib);

async function sourcePdf({ rotate = 0 } = {}) {
  const doc = await PDFLib.PDFDocument.create();
  const page = doc.addPage([W, H]);
  const font = await doc.embedFont(PDFLib.StandardFonts.TimesRoman);
  page.drawText('Question one?', { x: 72, y: H - 100, size: 14, font });
  page.drawText('Question two?', { x: 72, y: H - 300, size: 14, font });
  page.drawText('Page 1', { x: 280, y: H - 800, size: 10, font });
  if (rotate) page.setRotation(PDFLib.degrees(rotate));
  return doc.save();
}

function sourceSection(blocks = null) {
  return {
    id: 's1', origPage: 1, width: W, height: H, rotation: 0,
    flowTop: 86, flowBottom: 784, contentLeft: 72, contentWidth: 451.28,
    blocks: blocks ?? [
      band('q1', 86, 20, 0, { text: 'Question one?' }),
      band('q2', 286, 20, 180, { text: 'Question two?' }),
      band('f', 790, 16, 0, { pinned: 'footer', text: 'Page 1' }),
    ],
  };
}

async function textItems(bytes) {
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const { height } = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    pages.push(content.items.filter((i) => i.str.trim()).map((i) => ({ s: i.str, x: i.transform[4], y: height - i.transform[5] })));
  }
  await task.destroy();
  return pages;
}

async function exportDoc(doc, originalPdf, rasterBand) {
  const metrics = await metricsPromise;
  return exportPdf({ PDFLib, doc, pages: layoutDocument(doc, metrics), originalPdf, rasterBand });
}

const near = (a, b, tol = 0.5) => Math.abs(a - b) < tol;

test('metrics match pdf-lib widths and replace characters the fonts lack', async () => {
  const metrics = await metricsPromise;
  assert.ok(near(metrics.width('Hello', 'sans', 12), 27.336, 1e-6));
  assert.equal(metrics.width('Hello', 'mono', 10), 30);
  assert.equal(metrics.width('x', 'no-such-font', 10), metrics.width('x', 'sans', 10));
  assert.equal(metrics.sanitize('a ≤ b → c café\t✓'), 'a <= b -> c café    v');
  assert.equal(metrics.sanitize('中'), '?');
  assert.equal(metrics.sanitize('ﬁx'), 'fix');
  assert.equal(Object.keys(STANDARD_FONTS).length, 12);
});

test('sanitizeText and baselineOffset', () => {
  assert.equal(sanitizeText('ab', new Set([97])), 'a?');
  const b = baselineOffset('sans', 12, 15.6);
  assert.ok(b > 9 && b < 15.6);
  assert.equal(baselineOffset('nope', 12, 15.6), b);
});

test('groupBands merges slices that moved together', () => {
  const slice = (origPage, y, cropY) => ({ kind: 'band', origPage, y, cropY, h: 10, x: 0, w: 600 });
  const groups = groupBands([
    slice(1, 50, 50), slice(1, 62, 62),
    { kind: 'line', y: 80, h: 13 },
    slice(1, 100, 80), slice(1, 112, 92),
    slice(2, 124, 104),
  ]);
  assert.deepEqual(groups.map((g) => [g.origPage, g.offset, g.top, g.bottom, g.count]), [
    [1, 0, 50, 72, 2], [1, 20, 100, 122, 2], [2, 20, 124, 134, 1],
  ]);
});

test('an untouched page is copied whole: same text, same place, no duplicates', async () => {
  const src = await sourcePdf();
  const [items] = await textItems(await exportDoc(docOf(sourceSection()), src));
  const [orig] = await textItems(src);
  assert.deepEqual(items.map((i) => i.s).sort(), orig.map((i) => i.s).sort());
  for (const o of orig) {
    const m = items.find((i) => i.s === o.s);
    assert.ok(near(m.y, o.y) && near(m.x, o.x), `${o.s} kept its place`);
  }
});

test('inserted AI text pushes the rest of the page down in the exported PDF', async () => {
  const src = await sourcePdf();
  const s = sourceSection();
  const answer = textBlock('ai1', 'Answer line', { size: 12, x: 72, w: 451.28, gapBefore: 6 }, { source: 'ai', ai: { status: 'done' } });
  const pages = await textItems(await exportDoc(docOf({ ...s, blocks: [s.blocks[0], answer, ...s.blocks.slice(1)] }), src));
  assert.equal(pages.length, 1);
  const shift = 6 + 12 * 1.3;
  const answerItem = pages[0].find((i) => i.s === 'Answer line');
  assert.ok(answerItem, 'answer drawn');
  assert.ok(near(answerItem.y, 106 + 6 + baselineOffset('sans', 12, 15.6)), 'answer below question one');
  assert.ok(near(answerItem.x, 72));
  assert.ok(pages[0].some((i) => i.s === 'Question one?' && near(i.y, 100)), 'question one stays');
  assert.ok(pages[0].some((i) => i.s === 'Question two?' && near(i.y, 300 + shift)), 'question two moved down');
  assert.ok(pages[0].some((i) => i.s === 'Page 1' && near(i.y, 800)), 'footer stays');
});

test('content that no longer fits continues on a new page', async () => {
  const src = await sourcePdf();
  const s = sourceSection();
  const rows = Array.from({ length: 40 }, (_, i) => `Answer row ${i + 1}`).join('\n');
  const answer = textBlock('ai1', rows, { size: 12, x: 72, w: 451.28, gapBefore: 6 }, { source: 'ai' });
  const pages = await textItems(await exportDoc(docOf({ ...s, blocks: [s.blocks[0], answer, ...s.blocks.slice(1)] }), src));
  assert.equal(pages.length, 2);
  assert.ok(pages[0].some((i) => i.s === 'Answer row 40'));
  assert.ok(pages[1].some((i) => i.s === 'Question two?' && near(i.y, 300 - 214)), 'question two at the top of page 2');
});

test('code blocks and colours are drawn', async () => {
  const code = textBlock('c', '```\nint main(void) { return 0; }\n```', { color: '#1d3f91' }, { source: 'ai' });
  const blank = { ...sourceSection([code]), flowTop: 72 };
  const [items] = await textItems(await exportDoc(docOf(blank), null));
  // pdf.js splits monospaced text into words, so check the words.
  const words = items.map((i) => i.s);
  for (const word of ['int', 'main(void)', 'return', '0;']) assert.ok(words.includes(word), word);
});

/** The fill colours used on the first page of a PDF, as #rrggbb. */
async function fillColors(bytes) {
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 });
  const pdf = await task.promise;
  const { fnArray, argsArray } = await (await pdf.getPage(1)).getOperatorList();
  await task.destroy();
  return fnArray.flatMap((fn, i) => (fn === OPS.setFillRGBColor ? [argsArray[i][0]] : []));
}

test('the marks of a changed program are drawn: changed lines and where lines were taken out', async () => {
  const changed = textBlock('c', '```\na();\nB();\nd();\n```', {}, { changedFrom: 'a();\nb();\nc();\nd();' });
  const bytes = await exportDoc(docOf({ ...sourceSection([changed]), flowTop: 72 }), null);
  const fills = await fillColors(bytes);
  for (const color of ['#fff1b8', '#f59e0b', '#dc2626']) assert.ok(fills.includes(color), `${color} in ${fills}`);
  const plain = await fillColors(await exportDoc(docOf({ ...sourceSection([textBlock('c', '```\na();\n```')]), flowTop: 72 }), null));
  assert.ok(!plain.includes('#fff1b8'), 'code that was not changed has no marks');
});

test('rotated source pages use the image fallback', async () => {
  const src = await sourcePdf({ rotate: 90 });
  const calls = [];
  const rasterBand = async (...args) => {
    calls.push(args);
    return TINY_PNG;
  };
  const bytes = await exportDoc(docOf(sourceSection()), src, rasterBand);
  assert.ok(calls.length >= 1);
  assert.deepEqual(calls[0].slice(0, 2), [1, 86]);
  const out = await PDFLib.PDFDocument.load(bytes);
  assert.equal(out.getPageCount(), 1);
});

test('unreadable source PDFs fall back to images, or fail clearly without them', async () => {
  const garbage = new TextEncoder().encode('not a pdf at all');
  const calls = [];
  await exportDoc(docOf(sourceSection()), garbage, async (...args) => {
    calls.push(args);
    return TINY_PNG;
  });
  assert.ok(calls.length >= 1);
  await assert.rejects(exportDoc(docOf(sourceSection()), garbage), /can't be copied/);
});
