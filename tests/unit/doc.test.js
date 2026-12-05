import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A4, createDoc, createSection, createTextBlock, findBlock, insertBlock, updateBlock, removeBlock,
  replaceBlock, insertSection, removeSection, splitBlockAtLine, newId,
} from '../../extension/core/doc.js';
import { band, textBlock, section, docOf, deepFreeze } from './helpers.js';

test('createDoc starts with one blank A4 page', () => {
  const doc = createDoc({ title: 'Lab' });
  assert.equal(doc.format, 'pdff');
  assert.equal(doc.version, 1);
  assert.equal(doc.meta.title, 'Lab');
  assert.equal(doc.sections.length, 1);
  assert.equal(doc.sections[0].width, A4.width);
  assert.equal(doc.sections[0].contentLeft, 72);
  assert.deepEqual(doc.sections[0].blocks, []);
});

test('newId values are unique', () => {
  const ids = new Set(Array.from({ length: 500 }, () => newId('t')));
  assert.equal(ids.size, 500);
});

test('createTextBlock uses the section text column and optional flags', () => {
  const s = createSection();
  const b = createTextBlock(s, { text: 'hi', draft: true, ai: { command: 'ai' }, style: { size: 14 } });
  assert.equal(b.type, 'text');
  assert.equal(b.style.x, 72);
  assert.equal(b.style.size, 14);
  assert.equal(b.draft, true);
  assert.deepEqual(b.ai, { command: 'ai' });
  const plain = createTextBlock(s);
  assert.equal('draft' in plain, false);
  assert.equal('ai' in plain, false);
});

test('edits never mutate the original document', () => {
  const doc = deepFreeze(docOf(section([band('a', 50, 20), textBlock('t', 'x')])));
  const inserted = insertBlock(doc, 0, 1, textBlock('n', 'new'));
  const updated = updateBlock(doc, 't', { text: 'y', style: { size: 12 } });
  const removed = removeBlock(doc, 'a');
  assert.deepEqual(inserted.sections[0].blocks.map((b) => b.id), ['a', 'n', 't']);
  assert.equal(updated.sections[0].blocks[1].text, 'y');
  assert.equal(updated.sections[0].blocks[1].style.size, 12);
  assert.equal(updated.sections[0].blocks[1].style.family, 'sans');
  assert.deepEqual(removed.sections[0].blocks.map((b) => b.id), ['t']);
  assert.equal(doc.sections[0].blocks.length, 2);
});

test('updateBlock merges ai metadata and ignores unknown ids', () => {
  const doc = docOf(section([textBlock('t', 'x', {}, { ai: { command: 'code', status: 'streaming' } })]));
  const done = updateBlock(doc, 't', { ai: { status: 'done' } });
  assert.deepEqual(done.sections[0].blocks[0].ai, { command: 'code', status: 'done' });
  assert.equal(updateBlock(doc, 'missing', { text: 'z' }), doc);
  assert.equal(replaceBlock(doc, 'missing', []), doc);
});

test('findBlock and replaceBlock work across sections', () => {
  const doc = docOf(section([band('a', 50, 20)]), section([band('b', 50, 20), band('c', 80, 20)], { id: 's2' }));
  assert.deepEqual(findBlock(doc, 'c'), { sectionIndex: 1, blockIndex: 1, block: doc.sections[1].blocks[1] });
  assert.equal(findBlock(doc, 'zzz'), null);
  const replaced = replaceBlock(doc, 'b', [textBlock('x', '1'), textBlock('y', '2')]);
  assert.deepEqual(replaced.sections[1].blocks.map((b) => b.id), ['x', 'y', 'c']);
});

test('insertBlock clamps the index into range', () => {
  const doc = docOf(section([band('a', 50, 20)]));
  assert.deepEqual(insertBlock(doc, 0, 99, band('z', 1, 1)).sections[0].blocks.map((b) => b.id), ['a', 'z']);
  assert.deepEqual(insertBlock(doc, 0, -5, band('z', 1, 1)).sections[0].blocks.map((b) => b.id), ['z', 'a']);
});

test('insertSection and removeSection keep at least one page', () => {
  const doc = docOf(section([band('a', 50, 20)]));
  const two = insertSection(doc, 1, section([], { id: 's2' }));
  assert.deepEqual(two.sections.map((s) => s.id), ['s1', 's2']);
  assert.deepEqual(removeSection(two, 0).sections.map((s) => s.id), ['s2']);
  const last = removeSection(doc, 0);
  assert.equal(last.sections.length, 1);
  assert.deepEqual(last.sections[0].blocks, []);
  assert.equal(last.sections[0].width, 600);
});

test('splitBlockAtLine removes the command line and splits around it', () => {
  const doc = docOf(section([band('a', 50, 20), textBlock('t', 'first\n/code hello\n\nlast', { gapBefore: 9 })]));
  const result = splitBlockAtLine(doc, 't', 1);
  const blocks = result.doc.sections[0].blocks;
  assert.deepEqual(blocks.slice(1).map((b) => b.text), ['first', 'last']);
  assert.equal(blocks[1].id, 't');
  assert.notEqual(blocks[2].id, 't');
  assert.equal(blocks[2].style.gapBefore, 4);
  assert.equal(result.index, 2);
  assert.equal(result.gapBefore, 6);
});

test('splitBlockAtLine on a draft holding only the command removes the draft', () => {
  const doc = docOf(section([band('a', 50, 20), textBlock('t', '/ai hi', { gapBefore: 9 }, { draft: true })]));
  const result = splitBlockAtLine(doc, 't', 0);
  assert.deepEqual(result.doc.sections[0].blocks.map((b) => b.id), ['a']);
  assert.equal(result.index, 1);
  assert.equal(result.gapBefore, 9);
});

test('splitBlockAtLine only works on text blocks', () => {
  const doc = docOf(section([band('a', 50, 20)]));
  assert.equal(splitBlockAtLine(doc, 'a', 0), null);
  assert.equal(splitBlockAtLine(doc, 'nope', 0), null);
});
