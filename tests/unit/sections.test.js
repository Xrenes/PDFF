import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSection } from '../../extension/core/sections.js';

const item = (s, x, y, size, w) => ({ s, x, y, size, w, family: 'sans', bold: false, italic: false });

test('buildSection keeps the original spacing as gaps and finds the text column', () => {
  const bands = [
    { top: 60, bottom: 75, minX: 70, maxX: 300 },
    { top: 80, bottom: 95, minX: 70, maxX: 500 },
    { top: 120, bottom: 135, minX: 70, maxX: 400 },
    { top: 800, bottom: 810, minX: 280, maxX: 320, pinned: 'footer' },
  ];
  const items = [
    item('Hello', 72, 72, 12, 30),
    item('world', 106, 72, 12, 32),
    item('Second line', 72, 92, 12, 450),
    item('1', 297, 808, 10, 6),
  ];
  const s = buildSection({ origPage: 3, width: 595, height: 842, bands, items });
  assert.equal(s.origPage, 3);
  assert.equal(s.flowTop, 60);
  assert.deepEqual(s.blocks.map((b) => b.gapBefore), [0, 5, 25, 0]);
  assert.deepEqual(s.blocks.map((b) => b.crop), [{ y: 60, h: 15 }, { y: 80, h: 15 }, { y: 120, h: 15 }, { y: 800, h: 10 }]);
  assert.equal(s.blocks[3].pinned, 'footer');
  assert.deepEqual(s.blocks.map((b) => b.text), ['Hello world', 'Second line', '', '1']);
  assert.equal(s.blocks[0].items.length, 2);
  assert.equal(s.flowBottom, 794);
  assert.equal(s.contentLeft, 72);
  assert.equal(s.contentWidth, 450);
});

test('buildSection without text falls back to standard margins', () => {
  const s = buildSection({ origPage: 1, width: 600, height: 800, bands: [{ top: 100, bottom: 300, minX: 50, maxX: 120 }], items: [] });
  assert.equal(s.contentLeft, 72);
  assert.equal(s.contentWidth, 456);
  assert.equal(s.flowBottom, 746);
  assert.equal(s.blocks[0].text, '');
});

test('buildSection uses ink extents when there is no text layer (scans)', () => {
  const s = buildSection({ origPage: 1, width: 600, height: 800, bands: [{ top: 100, bottom: 300, minX: 60, maxX: 540 }], items: [] });
  assert.equal(s.contentLeft, 60);
  assert.equal(s.contentWidth, 480);
});

test('buildSection on a blank page', () => {
  const s = buildSection({ origPage: 1, width: 600, height: 800, bands: [], items: [] });
  assert.equal(s.blocks.length, 0);
  assert.equal(s.flowTop, 72);
  assert.equal(s.flowBottom, 746);
});

test('text far away from every band is dropped', () => {
  const s = buildSection({ origPage: 1, width: 600, height: 800, bands: [{ top: 100, bottom: 110 }], items: [item('ghost', 72, 400, 12, 30)] });
  assert.equal(s.blocks[0].text, '');
});
