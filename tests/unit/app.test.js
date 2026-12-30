// Unit tests for the editor-page helpers that do not need a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, sameContent, HISTORY_LIMIT } from '../../extension/app/store.js';
import { validateSettings, DEFAULT_SETTINGS } from '../../extension/app/settings.js';
import { fileKind, baseName, nameFromUrl } from '../../extension/app/files.js';
import { resolveTarget, blockStyle } from '../../extension/app/ai-runner.js';
import { caretLine, toolsFor } from '../../extension/app/editor.js';
import { pageLabel } from '../../extension/app/render.js';
import { nearbyTextStyle } from '../../extension/core/context.js';
import { band, textBlock, section, docOf } from './helpers.js';

const item = (s, x, y, size, extra = {}) => ({
  s, x, y, size, w: s.length * size * 0.5, family: 'serif', bold: false, italic: false, ...extra,
});

test('store: undo and redo walk the history, and dirty follows the saved copy', () => {
  const seen = [];
  const store = createStore({ onChange: (doc) => seen.push(doc) });
  const [a, b, c] = [{ v: 'a' }, { v: 'b' }, { v: 'c' }];
  assert.equal(store.isDirty(), false, 'nothing open');
  store.load(a);
  assert.equal(store.isDirty(), false);
  store.set(b);
  store.set(c);
  assert.equal(store.isDirty(), true);
  assert.equal(store.undo(), true);
  assert.equal(store.doc, b);
  assert.equal(store.redo(), true);
  assert.equal(store.doc, c);
  store.undo();
  store.undo();
  assert.equal(store.doc, a);
  assert.equal(store.isDirty(), false, 'back at the saved version');
  assert.equal(store.undo(), false);
  assert.equal(store.canUndo(), false);
  assert.equal(store.canRedo(), true);
  store.set(b);
  assert.equal(store.canRedo(), false, 'a new change clears redo');
  assert.equal(store.redo(), false);
  assert.equal(seen.at(-1), b);
});

test('store: live edits undo as one step, and an untouched edit leaves no step', () => {
  const store = createStore();
  const a = { v: 0 };
  store.load(a, { saved: false });
  assert.equal(store.isDirty(), true, 'a converted PDF starts unsaved');
  store.beginEdit();
  store.set({ v: 1 }, { history: false });
  store.beginEdit(); // nested call keeps the first base
  store.set({ v: 2 }, { history: false });
  assert.equal(store.endEdit(), a);
  store.undo();
  assert.equal(store.doc, a);
  store.beginEdit();
  store.endEdit();
  assert.equal(store.canUndo(), false);
  store.beginEdit();
  store.set({ v: 3 }, { history: false });
  assert.equal(store.endEdit({ commit: false }), a);
  assert.equal(store.canUndo(), false, 'commit:false leaves no step');
});

test('store: a text box closed empty leaves no undo step and no unsaved change', () => {
  const store = createStore();
  const q = textBlock('q', 'Question 1');
  const opened = docOf(section([q]));
  store.load(opened);
  store.beginEdit();
  const draft = docOf(section([q, textBlock('d', '')]));
  store.set(draft, { history: false });
  const closed = { ...opened, sections: [{ ...opened.sections[0], blocks: [q] }] };
  store.set(closed, { history: false });
  assert.equal(store.endEdit(), opened);
  assert.equal(store.doc, opened, 'the document from before the edit comes back');
  assert.equal(store.canUndo(), false);
  assert.equal(store.isDirty(), false);

  store.beginEdit();
  const typed = docOf(section([q, textBlock('d', 'int main')]));
  typed.meta = opened.meta;
  store.set(typed, { history: false });
  store.endEdit();
  assert.equal(store.doc, typed);
  assert.equal(store.canUndo(), true, 'real text is one undo step');
});

test('sameContent compares blocks by identity, section by section', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const meta = { title: 'x' };
  const doc = { meta, sections: [{ id: 's1', blocks: [a, b] }] };
  assert.equal(sameContent(doc, doc), true);
  assert.equal(sameContent(doc, { meta, sections: [{ id: 's1', blocks: [a, b] }] }), true);
  assert.equal(sameContent(doc, { meta, sections: [{ id: 's1', blocks: [a, { ...b }] }] }), false, 'a changed block');
  assert.equal(sameContent(doc, { meta, sections: [{ id: 's1', blocks: [a] }] }), false, 'a removed block');
  assert.equal(sameContent(doc, { meta, sections: [{ id: 's2', blocks: [a, b] }] }), false, 'another section');
  assert.equal(sameContent(doc, { meta: { ...meta }, sections: doc.sections }), false, 'changed meta (title, memory)');
  assert.equal(sameContent(doc, { meta, sections: [...doc.sections, doc.sections[0]] }), false);
  assert.equal(sameContent({ v: 1 }, { v: 1 }), false, 'not documents');
  assert.equal(sameContent(null, doc), false);
});

test('store: an explicit base becomes the undo step; history is capped; markSaved', () => {
  const store = createStore({ limit: 3 });
  const base = { v: 'base' };
  store.set({ v: 'ignored' }); // no document yet: nothing to remember
  assert.equal(store.canUndo(), false);
  store.load({ v: 0 });
  store.set({ v: 1 }, { history: false });
  store.set({ v: 2 }, { base });
  store.undo();
  assert.equal(store.doc, base);
  for (let i = 0; i < 6; i += 1) store.set({ v: i });
  let steps = 0;
  while (store.undo()) steps += 1;
  assert.equal(steps, 3);
  store.markSaved();
  assert.equal(store.isDirty(), false);
  const same = store.doc;
  store.set(same);
  assert.equal(store.canRedo(), true, 'setting the same document changes nothing');
  assert.equal(HISTORY_LIMIT, 100);
});

test('validateSettings keeps good values and replaces bad ones', () => {
  assert.deepEqual(validateSettings(null), { ...DEFAULT_SETTINGS });
  assert.deepEqual(
    validateSettings({ apiKey: '  gsk_x  ', model: ' m ', aiColor: '#1D3F91', fontFamily: 'serif', fontSize: '12.3', extra: 1 }),
    { apiKey: 'gsk_x', model: 'm', aiColor: '#1d3f91', fontFamily: 'serif', fontSize: 12.5, openOnStart: DEFAULT_SETTINGS.openOnStart },
  );
  assert.deepEqual(
    validateSettings({ apiKey: 5, model: '', aiColor: 'blue', fontFamily: 'comic', fontSize: 99 }),
    { ...DEFAULT_SETTINGS },
  );
});

test('file helpers read kinds, names and file URLs', () => {
  assert.equal(fileKind('Lab 3.PDF'), 'pdf');
  assert.equal(fileKind('x.pdff'), 'pdff');
  assert.equal(fileKind('x.docx'), null);
  assert.equal(fileKind(''), null);
  assert.equal(fileKind(undefined), null);
  assert.equal(baseName('C:\\work\\Lab 3.pdf'), 'Lab 3');
  assert.equal(baseName('a/b/notes.v2.pdff'), 'notes.v2');
  assert.equal(baseName(''), 'document');
  assert.equal(nameFromUrl('file:///C:/My%20Files/lab%203.pdff'), 'lab 3.pdff');
  assert.equal(nameFromUrl('not a url'), '');
});

test('resolveTarget finds what /explain and /fix work on', () => {
  const doc = docOf(section([
    band('q', 50, 20, 0, { text: 'Explain paging.' }),
    textBlock('c', '```c\nint main( {\n```', {}, { source: 'ai', ai: { command: 'code' } }),
  ]));
  assert.deepEqual(resolveTarget(doc, { name: 'explain' }, 0, 1), { target: 'Explain paging.', replaceId: null });
  assert.deepEqual(resolveTarget(doc, { name: 'fix' }, 0, 2), { target: '```c\nint main( {\n```', replaceId: 'c' });
  assert.deepEqual(resolveTarget(doc, { name: 'code', prompt: 'x' }, 0, 2), { target: '', replaceId: null });
  assert.match(resolveTarget(docOf(section([])), { name: 'explain' }, 0, 0).error, /no text above to explain/);
  const printed = docOf(section([band('p', 50, 20, 0, { text: 'for (i = 0; i < 5; i++)' })]));
  assert.deepEqual(resolveTarget(printed, { name: 'fix' }, 0, 1), { target: 'for (i = 0; i < 5; i++)', replaceId: null });
});

test('blockStyle matches the nearby text unless the settings choose a font', () => {
  const doc = docOf(section([band('q', 50, 20, 0, { text: 'Q1', items: [item('Q1', 72, 66, 12)] })]));
  const auto = { ...DEFAULT_SETTINGS, aiColor: '#123456' };
  assert.deepEqual(blockStyle(doc, 0, 1, auto, { gapBefore: 6 }), { family: 'serif', size: 12, color: '#123456', gapBefore: 6 });
  assert.deepEqual(blockStyle(doc, 0, 1, { ...auto, fontFamily: 'mono', fontSize: 9 }), { family: 'mono', size: 9, color: '#123456' });
  assert.deepEqual(blockStyle(docOf(section([])), 0, 0, auto), { family: 'sans', size: 11, color: '#123456' });
});

test('nearbyTextStyle skips headers, pictures and empty text, and keeps sizes readable', () => {
  const doc = docOf(section([
    band('h', 10, 10, 0, { pinned: 'header', text: 'Head', items: [item('Head', 72, 18, 8, { family: 'sans' })] }),
    band('title', 60, 30, 0, { text: 'Big title', items: [item('Big title', 72, 84, 28)] }),
    band('pic', 100, 80, 10),
    textBlock('empty', '  '),
  ]));
  assert.deepEqual(nearbyTextStyle(doc, 0, 4), { family: 'serif', size: 14 });
  assert.equal(nearbyTextStyle(doc, 0, 1), null);
  assert.equal(nearbyTextStyle(doc, 5, 0), null);
  const small = docOf(section([textBlock('t', 'hi', { family: 'mono', size: 6 })]));
  assert.deepEqual(nearbyTextStyle(small, 0, 1), { family: 'mono', size: 8 });
});

test('caretLine finds the line under the caret', () => {
  assert.deepEqual(caretLine('', 0), { line: '', lineIndex: 0 });
  assert.deepEqual(caretLine('/code x', 3), { line: '/code x', lineIndex: 0 });
  assert.deepEqual(caretLine('intro\n/ai go\nafter', 9), { line: '/ai go', lineIndex: 1 });
  assert.deepEqual(caretLine('intro\n', 6), { line: '', lineIndex: 1 });
  assert.deepEqual(caretLine('\nabc', 0), { line: '', lineIndex: 0 });
});

test('toolsFor offers the right actions for each kind of block', () => {
  const actions = (block, running = false) => toolsFor(block, running).map(([action]) => action);
  assert.deepEqual(actions({ type: 'text' }, true), ['stop']);
  assert.deepEqual(actions({ type: 'text', ai: { command: 'code' } }), ['regenerate', 'edit', 'delete']);
  assert.deepEqual(actions({ type: 'text' }), ['edit', 'delete']);
  assert.deepEqual(actions({ type: 'band', text: 'Q1' }), ['convert', 'delete']);
  assert.deepEqual(actions({ type: 'band', text: 'Page 1', pinned: 'footer' }), ['delete']);
  assert.deepEqual(actions({ type: 'band', text: '' }), ['delete']);
  assert.deepEqual(actions({ type: 'text', text: '```c\nint x;\n```', ai: { command: 'code' } }), ['change', 'regenerate', 'copy', 'edit', 'delete']);
  assert.deepEqual(actions({ type: 'text', text: 'my code:\n```\nx\n```' }), ['change', 'copy', 'edit', 'delete'], 'typed code too');
  assert.deepEqual(actions({ type: 'text', text: 'A.\n\n```\nx\n```\n\nB.' }), ['copy', 'edit', 'delete'], 'prose with some code');
  assert.deepEqual(actions({ type: 'text', text: 'Paging is…', ai: { command: 'explain' } }), ['regenerate', 'edit', 'delete']);
  assert.deepEqual(actions({ type: 'text', text: '  ', ai: { command: 'fix' } }), ['regenerate', 'edit', 'delete']);
  const code = (s, x) => ({ s, x, y: 110, size: 8.77, w: s.length * 5.28, family: 'mono', bold: false, italic: false });
  const listing = { type: 'band', text: 'int x = 1;', items: [code('int', 80), code('x', 101), code('=', 112), code('1;', 122)] };
  assert.deepEqual(actions(listing), ['change', 'convert', 'delete'], 'a program printed in the PDF can be changed');
});

test('pageLabel names original and continued pages', () => {
  assert.equal(pageLabel({ sectionIndex: 0, pageInSection: 0 }), 'Page 1');
  assert.equal(pageLabel({ sectionIndex: 2, pageInSection: 1 }), 'Page 3 · continued');
});
