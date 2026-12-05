import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  packPdff, unpackPdff, validateDoc, cleanForSave, PdffError, MIMETYPE, LIMITS,
} from '../../extension/core/format.js';
import { band, textBlock, section, docOf } from './helpers.js';

const pdfBytes = new TextEncoder().encode('%PDF-1.4 fake');

test('pack and unpack round-trip a document with its original PDF', async () => {
  const doc = docOf(section([
    band('a', 50, 20, 0, { text: 'Q1' }),
    textBlock('t', 'answer', {}, { source: 'ai', ai: { command: 'ai', status: 'done' } }),
  ]));
  const bytes = await packPdff(JSZip, doc, pdfBytes);
  const { doc: back, originalPdf } = await unpackPdff(JSZip, bytes);
  assert.deepEqual(back.sections[0].blocks.map((b) => b.id), ['a', 't']);
  assert.equal(back.sections[0].blocks[1].text, 'answer');
  assert.equal(back.sections[0].blocks[1].ai.command, 'ai');
  assert.deepEqual([...originalPdf], [...pdfBytes]);
  const zip = await JSZip.loadAsync(bytes);
  assert.equal(Object.keys(zip.files)[0], 'mimetype');
  assert.equal(await zip.file('mimetype').async('string'), MIMETYPE);
});

test('saving drops empty drafts and finishes streaming blocks', () => {
  const doc = docOf(section([
    textBlock('d', '  ', {}, { draft: true }),
    textBlock('s', 'half', {}, { draft: true, ai: { status: 'streaming' } }),
    textBlock('k', 'kept'),
    textBlock('e', '', {}, { ai: { status: 'error', error: 'x' } }),
  ]));
  const clean = cleanForSave(doc);
  assert.deepEqual(clean.sections[0].blocks.map((b) => b.id), ['s', 'k', 'e']);
  assert.equal(clean.sections[0].blocks[0].ai.status, 'done');
  assert.equal('draft' in clean.sections[0].blocks[0], false);
  assert.ok(clean.meta.modified);
  assert.equal(doc.sections[0].blocks.length, 4);
});

test('unpack rejects broken files with clear messages', async () => {
  await assert.rejects(unpackPdff(JSZip, new Uint8Array([1, 2, 3])), (e) => e instanceof PdffError && /not a valid .pdff/.test(e.message));
  const noDoc = new JSZip();
  noDoc.file('x.txt', 'hi');
  await assert.rejects(unpackPdff(JSZip, await noDoc.generateAsync({ type: 'uint8array' })), /missing document.json/);
  const badJson = new JSZip();
  badJson.file('document.json', '{oops');
  await assert.rejects(unpackPdff(JSZip, await badJson.generateAsync({ type: 'uint8array' })), /damaged document.json/);
  const noPdf = await packPdff(JSZip, docOf(section([band('a', 50, 20)])), null);
  await assert.rejects(unpackPdff(JSZip, noPdf), /missing its original PDF/);
});

test('a document without original pages needs no PDF inside', async () => {
  const bytes = await packPdff(JSZip, docOf(section([textBlock('t', 'hello')])), null);
  const { doc, originalPdf } = await unpackPdff(JSZip, bytes);
  assert.equal(originalPdf, null);
  assert.equal(doc.sections[0].blocks[0].text, 'hello');
});

test('validateDoc checks format, version and blocks', () => {
  const sections = (blocks) => [{ blocks }];
  assert.throws(() => validateDoc(null), /not a PDFF document/);
  assert.throws(() => validateDoc({ format: 'pdf' }), /not a PDFF document/);
  assert.throws(() => validateDoc({ format: 'pdff', version: 0, sections: sections([]) }), /invalid version/);
  assert.throws(() => validateDoc({ format: 'pdff', version: 9, sections: sections([]) }), /newer version/);
  assert.throws(() => validateDoc({ format: 'pdff', version: 1, sections: [] }), /no pages/);
  assert.throws(() => validateDoc({ format: 'pdff', version: 1, sections: [null] }), /Page 1/);
  assert.throws(() => validateDoc({ format: 'pdff', version: 1, sections: sections([null]) }), /Damaged block/);
  assert.throws(() => validateDoc({ format: 'pdff', version: 1, sections: sections([{ type: 'video' }]) }), /Unknown block type "video"/);
  assert.throws(() => validateDoc({ format: 'pdff', version: 1, sections: sections([{ type: 'band', origPage: 1 }]) }), /Damaged page slice/);
});

test('validateDoc fills safe defaults for odd values', () => {
  const ok = validateDoc({
    format: 'pdff',
    version: 1,
    sections: [{ blocks: [
      { type: 'text', text: 'x', style: { family: 'comic', size: 500, color: 'red' } },
      { type: 'band', origPage: 1, crop: { y: 1, h: 2 } },
    ] }],
  });
  const [text, slice] = ok.sections[0].blocks;
  assert.equal(text.style.family, 'sans');
  assert.equal(text.style.size, 96);
  assert.equal(text.style.color, '#000000');
  assert.equal(text.source, 'user');
  assert.ok(text.id);
  assert.deepEqual([slice.gapBefore, slice.text, slice.items], [0, '', []]);
  assert.equal(ok.meta.title, 'Untitled');
  assert.equal(ok.sections[0].width, 595.28);
});

test('unpack refuses files that inflate past the size limits (zip bombs)', async () => {
  const bytes = await packPdff(JSZip, docOf(section([band('a', 50, 20)])), new Uint8Array(4096));
  const tooBig = (pattern) => (e) => e instanceof PdffError && pattern.test(e.message);
  await assert.rejects(unpackPdff(JSZip, bytes, { ...LIMITS, fileBytes: 100 }), tooBig(/too large to open \(over 1 KB\)/));
  await assert.rejects(unpackPdff(JSZip, bytes, { ...LIMITS, docBytes: 50 }), tooBig(/its document is larger than 1 KB/));
  await assert.rejects(unpackPdff(JSZip, bytes, { ...LIMITS, pdfBytes: 1000 }), tooBig(/its original PDF is larger than 1 KB/));
  const { originalPdf } = await unpackPdff(JSZip, bytes);
  assert.equal(originalPdf.length, 4096, 'normal files open with the default limits');
  assert.ok(LIMITS.pdfBytes >= 100 * 1024 * 1024 && LIMITS.pages >= 1000, 'the defaults leave room for real documents');
});

test('validateDoc refuses absurd counts and keeps pages within PDF page sizes', () => {
  const tiny = { ...LIMITS, pages: 2, blocksPerPage: 2, textChars: 5, itemsPerBand: 3 };
  const raw = (sections, meta = {}) => ({ format: 'pdff', version: 1, meta, sections });
  const page = (blocks, extra = {}) => ({ blocks, ...extra });
  assert.throws(() => validateDoc(raw([page([]), page([]), page([])]), tiny), /more than 2 pages/);
  assert.throws(() => validateDoc(raw([page([textBlock('a', 'x'), textBlock('b', 'y'), textBlock('c', 'z')])]), tiny), /Page 1 .*more than 2 parts/);
  assert.throws(() => validateDoc(raw([page([textBlock('a', 'too long')])]), tiny), /page 1 is too long/);
  assert.throws(() => validateDoc(raw([page([band('b', 1, 2, 0, { text: 'too long' })])]), tiny), /page 1 is too long/);
  const piece = (s) => ({ s, x: 1, y: 2, size: 9, w: 5, family: 'serif', bold: 1 });
  const fourPieces = [piece('a'), piece('b'), piece('c'), piece('d')];
  assert.throws(() => validateDoc(raw([page([band('b', 1, 2, 0, { items: fourPieces })])]), tiny), /too many text pieces/);

  const huge = page([band('b', 1, 2, 0, { items: [piece('ok'), { s: 5 }, null] })], {
    width: 1e9, height: -5, flowTop: -10, flowBottom: 1e9, contentLeft: -3, contentWidth: 1e9,
  });
  const ok = validateDoc(raw([huge], { title: 'T'.repeat(1000) }), tiny);
  const [first] = ok.sections;
  assert.deepEqual([first.width, first.height], [14400, 3], 'PDF pages are 3 to 14400 points');
  assert.deepEqual([first.flowTop, first.flowBottom], [0, 3]);
  assert.deepEqual([first.contentLeft, first.contentWidth], [0, 14400]);
  assert.deepEqual(first.blocks[0].items, [{ s: 'ok', x: 1, y: 2, size: 9, w: 5, family: 'serif', bold: true, italic: false }]);
  assert.equal(ok.meta.title.length, 300);
});
