import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutDocument, insertionPoint, fontKey, blockSpans } from '../../extension/core/layout.js';
import { fakeMetrics, band, textBlock, section, docOf } from './helpers.js';

const pick = (items, ...keys) => items.map((i) => keys.map((k) => i[k]));

test('fontKey names the twelve standard font variants', () => {
  assert.equal(fontKey('sans'), 'sans');
  assert.equal(fontKey('serif', true), 'serif-bold');
  assert.equal(fontKey('mono', false, true), 'mono-italic');
  assert.equal(fontKey('serif', true, true), 'serif-bolditalic');
});

test('untouched bands land exactly where they were on the original page', () => {
  const doc = docOf(section([band('a', 50, 20, 0), band('b', 80, 20, 10), band('c', 130, 30, 30)]));
  const pages = layoutDocument(doc, fakeMetrics);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].key, 's1:0');
  assert.equal(pages[0].index, 0);
  assert.deepEqual(pick(pages[0].items, 'blockId', 'y', 'h', 'cropY'), [['a', 50, 20, 50], ['b', 80, 20, 80], ['c', 130, 30, 130]]);
});

test('inserted text pushes the following bands down', () => {
  const doc = docOf(section([
    band('a', 50, 20),
    textBlock('t', 'Hello world', { size: 10, gapBefore: 6 }),
    band('b', 80, 20, 10),
    band('c', 130, 30, 30),
  ]));
  const [page] = layoutDocument(doc, fakeMetrics);
  assert.deepEqual(pick(page.items, 'blockId', 'kind', 'y'), [
    ['a', 'band', 50], ['t', 'line', 76], ['b', 'band', 99], ['c', 'band', 149],
  ]);
  const line = page.items[1];
  assert.deepEqual([line.text, line.x, line.h, line.font, line.size], ['Hello world', 50, 13, 'sans', 10]);
});

test('a band right after text keeps at least a small gap', () => {
  const doc = docOf(section([textBlock('t', 'x', { gapBefore: 0 }), band('b', 80, 20, 0)]));
  const [page] = layoutDocument(doc, fakeMetrics);
  assert.equal(page.items[1].y, 50 + 13 + 4);
});

test('overflow continues on a continuation page and later pages stay unchanged', () => {
  const s2 = section([band('d', 50, 40)], { id: 's2', origPage: 2 });
  const base = [band('a', 50, 40), band('b', 100, 40, 10), band('c', 150, 40, 10)];
  const before = layoutDocument(docOf(section(base, { flowBottom: 200 }), s2), fakeMetrics);
  const withText = [base[0], textBlock('t', 'one\ntwo\nthree', { size: 10, gapBefore: 5 }), ...base.slice(1)];
  const after = layoutDocument(docOf(section(withText, { flowBottom: 200 }), s2), fakeMetrics);
  assert.deepEqual(after.map((p) => p.key), ['s1:0', 's1:1', 's2:0']);
  assert.deepEqual(pick(after[0].items, 'blockId', 'y'), [['a', 50], ['t', 95], ['t', 108], ['t', 121], ['b', 144]]);
  assert.deepEqual(pick(after[1].items, 'blockId', 'y'), [['c', 50]]);
  assert.equal(after[1].pageInSection, 1);
  assert.equal(after[2].index, 2);
  assert.deepEqual(after[2].items, before[1].items);
});

test('long code splits across pages with a background on each page', () => {
  const code = `\`\`\`\n${Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')}\n\`\`\``;
  const doc = docOf(section([textBlock('t', code, { size: 11, gapBefore: 0 })], { flowTop: 50, flowBottom: 200 }));
  const pages = layoutDocument(doc, fakeMetrics);
  assert.equal(pages.length, 3);
  for (const page of pages) {
    assert.equal(page.items.filter((i) => i.kind === 'codebg').length, 1);
    for (const item of page.items) assert.ok(item.y >= 50 && item.y + item.h <= 200.01, `${item.kind} inside the page`);
  }
  const lines = pages.flatMap((p) => p.items.filter((i) => i.kind === 'line'));
  assert.equal(lines.length, 30);
  assert.ok(lines.every((l) => l.code && l.font === 'mono' && l.size === 10));
  assert.deepEqual(pick(pages[0].items.filter((i) => i.kind === 'codebg'), 'y', 'h'), [[50, 134]]);
});

test('a code block after text gets a little extra space', () => {
  const doc = docOf(section([textBlock('t', 'Intro\n```\nx\n```', { gapBefore: 0 })]));
  const [page] = layoutDocument(doc, fakeMetrics);
  const bg = page.items.find((i) => i.kind === 'codebg');
  const code = page.items.find((i) => i.code);
  assert.equal(bg.y, 50 + 13 + 3);
  assert.equal(code.y, bg.y + 4);
});

test('a pinned footer stays at its original place on the first page only', () => {
  const rows = Array.from({ length: 20 }, (_, i) => `row ${i}`).join('\n');
  const doc = docOf(section([band('a', 50, 40), textBlock('t', rows), band('f', 780, 10, 0, { pinned: 'footer' })], { flowBottom: 200 }));
  const pages = layoutDocument(doc, fakeMetrics);
  assert.ok(pages.length >= 2);
  const footers = pages.flatMap((p, i) => p.items.filter((it) => it.blockId === 'f').map((it) => [i, it.y]));
  assert.deepEqual(footers, [[0, 780]]);
});

test('raw mode shows the text exactly as typed while editing', () => {
  const doc = docOf(section([textBlock('t', '```\ncode\n```')]));
  const raw = layoutDocument(doc, fakeMetrics, { rawBlockId: 't' })[0].items;
  assert.deepEqual(raw.filter((i) => i.kind === 'line').map((i) => i.text), ['```', 'code', '```']);
  const formatted = layoutDocument(doc, fakeMetrics)[0].items;
  assert.deepEqual(formatted.filter((i) => i.kind === 'line').map((i) => i.text), ['code']);
  assert.equal(formatted.filter((i) => i.kind === 'codebg').length, 1);
});

test('streaming, failed and empty blocks show notes', () => {
  const doc = docOf(section([
    textBlock('p', '', {}, { source: 'ai', ai: { status: 'streaming' } }),
    textBlock('e', 'partial', {}, { source: 'ai', ai: { status: 'error', error: 'No key' } }),
    textBlock('n', '', {}, { source: 'ai', ai: { status: 'error' } }),
    textBlock('d', '', {}, { draft: true }),
  ]));
  const [page] = layoutDocument(doc, fakeMetrics);
  const kinds = (id) => page.items.filter((i) => i.blockId === id).map((i) => i.kind);
  assert.deepEqual(kinds('p'), ['pending']);
  assert.deepEqual(kinds('e'), ['line', 'error']);
  assert.equal(page.items.find((i) => i.kind === 'error').text, 'No key');
  assert.deepEqual(kinds('n'), ['error']);
  assert.deepEqual(kinds('d'), ['empty']);
});

test('headings are bold and larger; bullets hang their wrapped lines', () => {
  const doc = docOf(section([
    textBlock('h', '# Big', { size: 10 }),
    textBlock('b', `- ${'word '.repeat(30)}`, { size: 10, w: 200 }),
  ]));
  const [page] = layoutDocument(doc, fakeMetrics);
  const heading = page.items.find((i) => i.blockId === 'h');
  assert.deepEqual([heading.size, heading.bold, heading.font], [12, true, 'sans-bold']);
  const bullet = page.items.filter((i) => i.blockId === 'b');
  assert.ok(bullet.length > 1);
  assert.ok(bullet[0].text.startsWith('• '));
  assert.equal(bullet[0].x, 50);
  assert.ok(bullet.slice(1).every((l) => l.x === 60));
});

test('insertionPoint picks the boundary nearest to the click', () => {
  const doc = docOf(section([band('a', 50, 20), band('b', 80, 20, 10), band('c', 130, 30, 30)]));
  const [page] = layoutDocument(doc, fakeMetrics);
  assert.deepEqual(insertionPoint(doc, page, 10), { sectionIndex: 0, index: 0 });
  assert.deepEqual(insertionPoint(doc, page, 85), { sectionIndex: 0, index: 1 });
  assert.deepEqual(insertionPoint(doc, page, 95), { sectionIndex: 0, index: 2 });
  assert.deepEqual(insertionPoint(doc, page, 700), { sectionIndex: 0, index: 3 });
});

test('insertionPoint on an empty page inserts before a footer', () => {
  const doc = docOf(section([band('f', 780, 10, 0, { pinned: 'footer' })]));
  const [page] = layoutDocument(doc, fakeMetrics);
  assert.deepEqual(insertionPoint(doc, page, 300), { sectionIndex: 0, index: 0 });
  const blank = docOf(section([]));
  assert.deepEqual(insertionPoint(blank, layoutDocument(blank, fakeMetrics)[0], 300), { sectionIndex: 0, index: 0 });
});

test('blockSpans reports the vertical extent of each block on a page', () => {
  const doc = docOf(section([band('a', 50, 20), textBlock('t', 'one\ntwo')]));
  const [page] = layoutDocument(doc, fakeMetrics);
  assert.deepEqual(blockSpans(doc, page), [{ index: 0, top: 50, bottom: 70 }, { index: 1, top: 76, bottom: 102 }]);
});
