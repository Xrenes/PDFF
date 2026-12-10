import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowStats, findBands, markPinned, backgroundLuminance } from '../../extension/core/bands.js';

function image(width, height, rects, ink = 0, paper = 255) {
  const data = new Uint8ClampedArray(width * height * 4).fill(paper);
  for (const [x0, y0, x1, y1] of rects) {
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const i = (y * width + x) * 4;
        data[i] = ink;
        data[i + 1] = ink;
        data[i + 2] = ink;
      }
    }
  }
  return data;
}

function rowsWithInk(height, ranges, ink = 50) {
  return Array.from({ length: height }, (_, y) => (ranges.some(([a, b]) => y >= a && y <= b)
    ? { ink, minX: 10, maxX: 90 }
    : { ink: 0, minX: -1, maxX: -1 }));
}

test('rowStats counts ink pixels per row against the paper colour', () => {
  const data = image(10, 6, [[3, 2, 5, 2]]);
  const rows = rowStats(data, 10, 6);
  assert.deepEqual(rows[2], { ink: 3, faint: 3, minX: 3, maxX: 5 });
  assert.deepEqual(rows[0], { ink: 0, faint: 0, minX: -1, maxX: -1 });
  assert.ok(backgroundLuminance(data, 10, 6) >= 250);
});

test('rowStats also works on dark paper with light text', () => {
  const data = image(12, 8, [[1, 4, 10, 5]], 255, 0);
  const rows = rowStats(data, 12, 8);
  assert.equal(rows[4].ink, 10);
  assert.equal(rows[1].ink, 0);
});

test('findBands separates lines at blank rows and pads into the gaps', () => {
  const bands = findBands(rowsWithInk(100, [[10, 19], [30, 39]]), 1, 1000);
  assert.deepEqual(bands, [
    { top: 8.5, bottom: 21.5, minX: 10, maxX: 91 },
    { top: 28.5, bottom: 41.5, minX: 10, maxX: 91 },
  ]);
});

test('findBands merges rows split by a hairline gap', () => {
  const bands = findBands(rowsWithInk(100, [[10, 19], [21, 30]]), 2, 1000);
  assert.equal(bands.length, 1);
  assert.deepEqual([bands[0].top, bands[0].bottom], [3.5, 17]);
});

test('findBands attaches i-dots and accents to their line', () => {
  const bands = findBands(rowsWithInk(100, [[10, 11], [14, 24]]), 1, 1000);
  assert.equal(bands.length, 1);
  assert.equal(bands[0].top, 8.5);
});

test('findBands keeps a thin rule that is far from text as its own band', () => {
  const bands = findBands(rowsWithInk(100, [[10, 30], [60, 60]]), 1, 1000);
  assert.equal(bands.length, 2);
});

test('a light grey box keeps its text lines and its shading in one band', () => {
  // A 40px grey box (rows 20-59) holding two dark text lines (rows 28-33 and 44-49).
  const data = image(100, 100, [[10, 20, 90, 59]], 235);
  const dark = image(100, 100, [[20, 28, 80, 33], [20, 44, 80, 49]], 0);
  for (let i = 0; i < data.length; i += 4) {
    if (dark[i] === 0) data.set([0, 0, 0], i);
  }
  const rows = rowStats(data, 100, 100);
  assert.equal(rows[22].ink, 0);
  assert.ok(rows[22].faint > 0);
  const bands = findBands(rows, 1, 100);
  assert.equal(bands.length, 1);
  assert.ok(bands[0].top <= 20 && bands[0].bottom >= 60, JSON.stringify(bands[0]));
});

test('the paper colour comes from the margins, even when a grey box fills most of the page', () => {
  // A white page whose middle is a grey code box (grey is the commonest colour overall)
  // holding two lines of text. The white around it must stay paper, not shading.
  const data = image(200, 200, [[20, 20, 179, 179]], 235);
  const dark = image(200, 200, [[30, 40, 170, 45], [30, 150, 170, 155]], 0);
  for (let i = 0; i < data.length; i += 4) {
    if (dark[i] === 0) data.set([0, 0, 0], i);
  }
  assert.ok(backgroundLuminance(data, 200, 200) >= 250);
  const rows = rowStats(data, 200, 200);
  assert.equal(rows[5].faint, 0);
  assert.ok(rows[100].faint > 0);
  assert.deepEqual(findBands(rows, 1, 200).map((b) => [b.top, b.bottom]), [[18.5, 181.5]]);
});

test('busy margins fall back to the commonest colour on the whole page', () => {
  // The margins mix three colours evenly; a mid grey fills the rest of the page.
  const data = image(200, 200, [[0, 0, 199, 199]], 200);
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x < 200; x += 1) {
      const at = (y * 200 + x) * 4;
      if (x < 8 || x >= 192 || y < 8 || y >= 192) data.fill([0, 120, 255][((x + y) >> 2) % 3], at, at + 3);
    }
  }
  const bg = backgroundLuminance(data, 200, 200);
  assert.ok(bg > 195 && bg < 207, String(bg));
});

test('findBands ignores specks of noise and blank pages', () => {
  const rows = rowsWithInk(50, [[10, 19]]).map((r, y) => (y === 30 ? { ink: 1, minX: 5, maxX: 5 } : r));
  assert.equal(findBands(rows, 1, 1000).length, 1);
  assert.deepEqual(findBands(rowsWithInk(50, []), 1, 1000), []);
});

test('markPinned flags a running header and a page-number footer', () => {
  const bands = [
    { top: 20, bottom: 30 }, { top: 72, bottom: 84 }, { top: 88, bottom: 100 },
    { top: 104, bottom: 116 }, { top: 770, bottom: 780 },
  ];
  const marked = markPinned(bands, 800);
  assert.equal(marked[0].pinned, 'header');
  assert.equal(marked[4].pinned, 'footer');
  assert.equal(marked[1].pinned, undefined);
  assert.equal(bands[0].pinned, undefined);
});

test('markPinned finds the header and footer around a listing that fills the page', () => {
  const bands = [{ top: 18, bottom: 34 }, { top: 55, bottom: 784.5 }, { top: 806, bottom: 816.5 }];
  assert.deepEqual(markPinned(bands, 841.89).map((b) => b.pinned), ['header', undefined, 'footer']);
  const close = [{ top: 18, bottom: 34 }, { top: 40, bottom: 784.5 }, { top: 790, bottom: 800 }];
  assert.ok(markPinned(close, 841.89).every((b) => !b.pinned));
});

test('markPinned leaves dense pages and tiny pages alone', () => {
  const dense = Array.from({ length: 10 }, (_, i) => ({ top: 700 + i * 10, bottom: 708 + i * 10 }));
  assert.ok(markPinned(dense, 800).every((b) => !b.pinned));
  const two = [{ top: 10, bottom: 20 }, { top: 780, bottom: 790 }];
  assert.equal(markPinned(two, 800), two);
});
