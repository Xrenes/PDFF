// The viewer's toolbar maths: zoom steps, typed zoom and page numbers, fitting, the page in view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZOOM_LEVELS, MIN_ZOOM, MAX_ZOOM, clampZoom, nextZoom, parseZoom, parsePage, fitZoom, mostVisible,
} from '../../extension/app/viewer.js';
import { thumbSize } from '../../extension/app/thumbs.js';

test('zoom steps go through the usual levels, from any zoom', () => {
  assert.equal(MIN_ZOOM, 0.25);
  assert.equal(MAX_ZOOM, 5);
  assert.ok(ZOOM_LEVELS.includes(1));
  assert.equal(nextZoom(1, 1), 1.1);
  assert.equal(nextZoom(1, -1), 0.9);
  assert.equal(nextZoom(1.18, 1), 1.25, 'a fitted zoom goes to the next level up');
  assert.equal(nextZoom(1.18, -1), 1.1);
  assert.equal(nextZoom(1.0004, 1), 1.1, 'almost a level counts as that level');
  assert.equal(nextZoom(5, 1), 5);
  assert.equal(nextZoom(0.25, -1), 0.25);
  assert.equal(clampZoom(9), 5);
  assert.equal(clampZoom(0.01), 0.25);
  assert.equal(clampZoom(1.3), 1.3);
});

test('parseZoom reads what people type in the zoom box', () => {
  assert.equal(parseZoom('150'), 1.5);
  assert.equal(parseZoom('75%'), 0.75);
  assert.equal(parseZoom(' 80 % '), 0.8);
  assert.equal(parseZoom('112,5'), 1.125);
  assert.equal(parseZoom('1000'), 5);
  assert.equal(parseZoom('1'), 0.25);
  for (const bad of ['', 'abc', '0', '-50', '50%%', '1e3', null, undefined]) assert.equal(parseZoom(bad), null, String(bad));
});

test('parsePage turns a page number into an index when that page exists', () => {
  assert.equal(parsePage('1', 3), 0);
  assert.equal(parsePage(' 3 ', 3), 2);
  for (const bad of ['0', '4', '2.5', 'two', '', null]) assert.equal(parsePage(bad, 3), null, String(bad));
  assert.equal(parsePage('1', 0), null);
});

test('fitZoom fits the width or the whole page, turned pages too', () => {
  const page = { width: 600, height: 800 };
  const box = { width: 900, height: 600 };
  assert.equal(fitZoom('width', page, 0, box, 1), 1.5);
  assert.equal(fitZoom('page', page, 0, box, 1), 0.75);
  assert.equal(fitZoom('width', page, 90, box, 1), 1.125);
  assert.equal(fitZoom('page', page, 270, box, 1), 1);
  assert.equal(fitZoom('page', page, 180, box, 1), 0.75);
  assert.equal(fitZoom('width', page, 0, { width: 1000, height: 1 }, 4 / 3), 1.25);
  assert.equal(fitZoom('width', page, 0, { width: 700, height: 1 }, 1), 1.166, 'rounded down, so it never overflows');
  assert.equal(fitZoom('width', page, 0, { width: 10, height: 10 }, 1), MIN_ZOOM);
  assert.equal(fitZoom('width', page, 0, { width: 99999, height: 10 }, 1), MAX_ZOOM);
});

test('mostVisible picks the page that fills most of the window', () => {
  const boxes = [{ top: -500, bottom: 100 }, { top: 110, bottom: 700 }, { top: 710, bottom: 1300 }];
  assert.equal(mostVisible(boxes, 0, 800), 1);
  assert.equal(mostVisible(boxes, 0, 150), 0);
  assert.equal(mostVisible(boxes, 650, 1400), 2);
  assert.equal(mostVisible([{ top: 0, bottom: 100 }, { top: 0, bottom: 100 }], 0, 100), 0, 'ties keep the first');
  assert.equal(mostVisible(boxes, 2000, 2500), -1);
  assert.equal(mostVisible([], 0, 100), -1);
});

test('thumbSize keeps the page shape inside the sidebar box', () => {
  const portrait = thumbSize({ width: 612, height: 792 }, 0);
  assert.ok(portrait.width <= 140 && portrait.height <= 190);
  assert.ok(Math.abs(portrait.width / portrait.height - 612 / 792) < 0.02);
  const turned = thumbSize({ width: 612, height: 792 }, 90);
  assert.equal(turned.sideways, true);
  assert.ok(turned.height <= 140 && turned.width <= 190, 'on its side, the page still fits the box');
  assert.equal(thumbSize({ width: 612, height: 792 }).sideways, false);
  const wide = thumbSize({ width: 2000, height: 100 }, 0);
  assert.ok(wide.width <= 140 && wide.height >= 1);
});
