// Changing a program on the page: reading listings printed in the PDF, comparing two
// versions of a program, and showing what changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  codeKeys, diffLines, changeSummary, blockChanges, pastedVersion,
} from '../../extension/core/diff.js';
import {
  isCodeBand, hasCode, codeTargetAt, replaceListing, listingLines,
} from '../../extension/core/listing.js';
import { layoutDocument } from '../../extension/core/layout.js';
import { fakeMetrics, band, textBlock, section, docOf, listingBand as listing } from './helpers.js';

const prose = (id, s, gapBefore = 10) => band(id, 60, 14, gapBefore, {
  text: s, items: [{ s, x: 72, y: 70, size: 10.9, w: s.length * 5, family: 'serif', bold: false, italic: false }],
});

const PROGRAM = ['#include <stdio.h>', '', 'int main(void)', '{', '    int x = 1;', '    return 0;', '}'];

// ----- comparing versions -----

test('codeKeys compares code without spacing or comments', () => {
  assert.deepEqual(codeKeys(['int  x=1; // one', '    return x ;']), ['int x = 1 ;', 'return x ;']);
  assert.deepEqual(codeKeys(['a(); /* starts', 'still a comment', 'ends */ b();']), ['a ( ) ;', '', 'b ( ) ;']);
  assert.deepEqual(codeKeys(['printf("a  b // c");', 'c = \';\'; s = "say \\"hi\\"";']), [
    'printf ( "a  b // c" ) ;', 'c = \';\' ; s = "say \\"hi\\"" ;',
  ]);
});

test('diffLines finds changed and new lines, and says what a changed line was', () => {
  const after = ['#include <stdio.h>', '', 'int main(void)', '{', '    int x = 5;', '    printf("%d", x);', '    return 0;', '}'];
  const diff = diffLines(PROGRAM, after);
  assert.deepEqual([...diff.lines], [[4, { kind: 'changed', was: 'int x = 1;' }], [5, { kind: 'added' }]]);
  assert.equal(diff.removed.size, 0);
  assert.deepEqual([diff.changedCount, diff.removedCount], [2, 0]);
});

test('diffLines says where lines were taken out: at the start, in the middle and at the end', () => {
  assert.deepEqual([...diffLines(['x();', 'a();'], ['a();']).removed], [[0, ['x();']]]);
  assert.deepEqual([...diffLines(['a();', 'b();', 'c();'], ['a();', 'c();']).removed], [[1, ['b();']]]);
  assert.deepEqual([...diffLines(['a();', 'b();'], ['a();']).removed], [[1, ['b();']]]);
  const mixed = diffLines(['a();', 'b();', 'c();', 'd();'], ['a();', 'B();', 'd();']);
  assert.deepEqual([...mixed.lines], [[1, { kind: 'changed', was: 'b();' }]]);
  assert.deepEqual([...mixed.removed], [[2, ['c();']]]);
  assert.deepEqual([mixed.changedCount, mixed.removedCount], [1, 1]);
});

test('diffLines lines up the code in between: kept lines stay unmarked around new and removed ones', () => {
  const moved = diffLines(['s();', 'x();', 'm();', 'k();', 'e();'], ['s();', 'm();', 'p();', 'k();', 'e();']);
  assert.deepEqual([...moved.lines], [[2, { kind: 'added' }]]);
  assert.deepEqual([...moved.removed], [[1, ['x();']]]);
  const other = diffLines(['s();', 'm();', 'x();', 'e();'], ['s();', 'p();', 'm();', 'e();']);
  assert.deepEqual([...other.lines], [[1, { kind: 'added' }]]);
  assert.deepEqual([...other.removed], [[3, ['x();']]]);
});

test('diffLines ignores spacing, comments and blank lines', () => {
  const diff = diffLines(['int x=1; /* one */', '', 'f();'], ['int x = 1;   // uno', 'f();', '', '// the end']);
  assert.deepEqual([diff.lines.size, diff.removed.size], [0, 0]);
});

test('diffLines on programs too big to line up marks the differing middle as changed', () => {
  const before = Array.from({ length: 2100 }, (_, i) => `a${i}();`);
  const after = Array.from({ length: 2100 }, (_, i) => `b${i}();`);
  const diff = diffLines(['start();', ...before, 'end();'], ['start();', ...after, 'end();']);
  assert.equal(diff.changedCount, 2100);
  assert.deepEqual(diff.lines.get(1), { kind: 'changed', was: 'a0();' });
  assert.equal(diff.lines.has(0), false);
});

test('changeSummary words what changed', () => {
  assert.equal(changeSummary({ changedCount: 2, removedCount: 0 }), '2 lines changed');
  assert.equal(changeSummary({ changedCount: 1, removedCount: 1 }), '1 line changed, 1 line removed');
  assert.equal(changeSummary({ changedCount: 0, removedCount: 3 }), '3 lines removed');
  assert.equal(changeSummary({ changedCount: 0, removedCount: 0 }), 'no code changed');
});

test('blockChanges compares a changed block with its original, once per version of the block', () => {
  assert.equal(blockChanges(textBlock('t', '```\nx();\n```')), null);
  const changed = textBlock('t', '```\na();\nB();\n```', {}, { changedFrom: 'a();\nb();' });
  const diff = blockChanges(changed);
  assert.deepEqual([...diff.lines], [[1, { kind: 'changed', was: 'b();' }]]);
  assert.equal(blockChanges(changed), diff);
});

test('pastedVersion tells a pasted new version from a request for the AI', () => {
  const whole = PROGRAM.join('\n');
  const newer = whole.replace('int x = 1;', 'int x = 2;');
  assert.equal(pastedVersion(newer, whole), newer);
  assert.equal(pastedVersion(`\`\`\`c\n${newer}\n\`\`\``, whole), newer, 'fences come off');
  assert.equal(pastedVersion(`\n\n    int y;\n${newer}\n\n`, whole), `    int y;\n${newer}`, 'blank edges go, indentation stays');
  assert.equal(pastedVersion('change x to 2', whole), null);
  assert.equal(pastedVersion('use five processes\nand print the order\nat the end', whole), null);
  assert.equal(pastedVersion('int f(int a)\n{\n    return a * 2;\n}', whole), null, 'a part of a program is for the AI to fit in');
  const fn = ['int find_victim(int now)', '{', '    int v = 0;', '    for (int i = 1; i < nf; i++)', '        if (used[i] < used[v])', '            v = i;', '    return v;', '}'].join('\n');
  const fn2 = fn.replace('used[i] < used[v]', 'used[i] > used[v]');
  assert.equal(pastedVersion(fn2, fn), fn2, 'a whole new version of a function');
  assert.equal(pastedVersion('if (used[i] > used[v])\n    v = i;\nreturn v;', fn), null, 'a few lines of it are for the AI');
});

// ----- reading listings -----

test('isCodeBand tells program listings from other slices of the page', () => {
  assert.equal(isCodeBand(listing('l', PROGRAM)), true);
  assert.equal(isCodeBand(prose('p', 'Deadlock happens when processes wait for each other;')), false);
  assert.equal(isCodeBand(listing('cmd', ['$ cd Desktop && mkdir lab6'])), false, 'a shell command is not a program');
  assert.equal(isCodeBand(listing('l', PROGRAM, { extra: { pinned: 'footer' } })), false);
  assert.equal(isCodeBand(band('img', 0, 10)), false, 'a picture');
  assert.equal(isCodeBand(textBlock('t', 'int x;')), false);
});

test('a listing reads back as its program: no line numbers, same indentation, blank lines kept', () => {
  const doc = docOf(section([prose('title', '2.4 The Program'), listing('l', PROGRAM, { gapBefore: 7 })]));
  const target = codeTargetAt(doc, 'l');
  assert.equal(target.code, PROGRAM.join('\n'));
  assert.deepEqual(
    [target.kind, target.ids, target.original, target.sectionIndex, target.index, target.size, target.gapBefore],
    ['listing', ['l'], target.code, 0, 1, 10, 7],
  );
});

test('a listing that runs onto the next page is one program; one that starts again at 1 is another', () => {
  const header = band('h2', 18, 16, 0, { pinned: 'header', text: 'Lab 6' });
  const footer = band('f1', 806, 10, 0, { pinned: 'footer', text: '1' });
  const doc = docOf(
    section([prose('title', 'The Program'), listing('l1', PROGRAM.slice(0, 4), { gapBefore: 7 }), footer]),
    section([header, listing('l2', PROGRAM.slice(4), { first: 5 }), listing('l3', ['int y;', 'int z;']), prose('after', 'Run it.')], { id: 's2' }),
  );
  for (const id of ['l1', 'l2']) {
    const target = codeTargetAt(doc, id);
    assert.deepEqual([target.ids, target.sectionIndex, target.index, target.gapBefore], [['l1', 'l2'], 0, 1, 7]);
    assert.equal(target.code, PROGRAM.join('\n'));
  }
  assert.deepEqual(codeTargetAt(doc, 'l3').ids, ['l3']);
});

test('listings without line numbers: blank lines come from wider gaps, and page breaks join them', () => {
  const rows = ['int a;', '', 'int b;', '', '', 'int c;'];
  const doc = docOf(
    section([listing('u1', rows, { numbered: false })]),
    section([listing('u2', ['int d;', '    d = 1;'], { numbered: false })], { id: 's2' }),
  );
  const target = codeTargetAt(doc, 'u2');
  assert.deepEqual(target.ids, ['u1', 'u2']);
  assert.equal(target.code, 'int a;\n\nint b;\n\n\nint c;\nint d;\n    d = 1;');
  assert.deepEqual(listingLines([]), []);
});

test('code blocks are programs to change; prose is not', () => {
  const answer = textBlock('a', '```\nint x;\n```', {}, { source: 'ai', ai: { command: 'code', status: 'done' } });
  const changed = textBlock('c', '```\nint y;\n```', {}, { changedFrom: 'int x;' });
  const doc = docOf(section([answer, changed, textBlock('p', 'Some notes')]));
  assert.deepEqual(
    (({ kind, ids, code, original, index }) => ({ kind, ids, code, original, index }))(codeTargetAt(doc, 'a')),
    { kind: 'text', ids: ['a'], code: 'int x;', original: 'int x;', index: 0 },
  );
  assert.equal(codeTargetAt(doc, 'c').original, 'int x;', 'a changed program keeps the original it came from');
  assert.equal(codeTargetAt(doc, 'p'), null);
  assert.equal(codeTargetAt(doc, 'missing'), null);
  assert.equal(codeTargetAt(null, 'a'), null);
});

test('hasCode: programs, but not prose with a little code in it', () => {
  assert.equal(hasCode(textBlock('t', '```\nint x;\n```\nFixed the type.')), true);
  assert.equal(hasCode(textBlock('t', 'First.\n\n```\nx\n```\n\nSecond paragraph.')), false);
  assert.equal(hasCode(textBlock('t', 'int main(void) {', { family: 'mono' })), true, 'a listing turned into text');
  assert.equal(hasCode(textBlock('t', 'hello', { family: 'mono' })), false);
  assert.equal(hasCode(textBlock('t', '   ', {}, { ai: { command: 'code' } })), false);
  assert.equal(hasCode(textBlock('t', 'x', {}, { ai: { command: 'change' } })), true);
});

test('replaceListing puts the new block where the listing was and drops pages left empty', () => {
  const doc = docOf(
    section([prose('title', 'The Program'), listing('l1', ['int a;']), band('f1', 806, 10, 0, { pinned: 'footer' })]),
    section([band('h2', 18, 16, 0, { pinned: 'header' }), listing('l2', ['int b;'], { first: 2 })], { id: 's2' }),
    section([listing('l3', ['int c;'], { first: 3 }), prose('next', 'Next part')], { id: 's3' }),
  );
  const block = textBlock('new', '```\nint a, b, c;\n```');
  const next = replaceListing(doc, ['l1', 'l2', 'l3'], block);
  assert.deepEqual(next.sections.map((s) => s.blocks.map((b) => b.id)), [['title', 'new', 'f1'], ['next']]);
  assert.equal(replaceListing(doc, ['gone'], block), doc);
});

// ----- showing what changed -----

const changedBlock = (extra = {}) => textBlock('c', '```\na();\nB();\nd();\n```', { size: 10 }, {
  changedFrom: 'a();\nb();\nc();\nd();', ...extra,
});

test('a changed program marks its changed lines, says what they were, and marks where lines went', () => {
  const [page] = layoutDocument(docOf(section([changedBlock()])), fakeMetrics);
  const lines = page.items.filter((i) => i.kind === 'line');
  const marks = page.items.filter((i) => i.kind === 'mark');
  assert.deepEqual(marks.map((m) => m.change), ['changed', 'removed']);
  const [changed, removed] = marks;
  assert.deepEqual([changed.x, changed.y, changed.w, changed.h], [50, lines[1].y, 500, lines[1].h]);
  assert.equal(lines[1].title, 'Changed. It was:\nb();');
  assert.ok(Math.abs(removed.y + removed.h / 2 - lines[2].y) < 1e-9, 'between the changed line and the next');
  assert.equal(removed.title, 'Taken out here:\nc();');
  assert.equal(lines[2].title, 'Taken out above this line:\nc();');
  assert.equal(lines[0].title, undefined);
});

test('no marks while the AI is still writing, or while the block is being edited', () => {
  const streaming = changedBlock({ ai: { command: 'change', status: 'streaming' } });
  const marks = (doc, options) => layoutDocument(doc, fakeMetrics, options)[0].items.filter((i) => i.kind === 'mark');
  assert.equal(marks(docOf(section([streaming]))).length, 0);
  assert.equal(marks(docOf(section([changedBlock()])), { rawBlockId: 'c' }).length, 0);
});

test('marks follow the code across code segments, and lines taken out at the end show below it', () => {
  const block = textBlock('c', '```\na();\n```\n\nThen:\n\n```\nb();\nx();\n```', { size: 10 }, { changedFrom: 'a();\n\nb();\nc();\nd();' });
  const [page] = layoutDocument(docOf(section([block])), fakeMetrics);
  const lines = page.items.filter((i) => i.kind === 'line' && i.code);
  const marks = page.items.filter((i) => i.kind === 'mark');
  assert.deepEqual(marks.map((m) => [m.change, m.y === lines[2].y]), [['changed', true], ['removed', false]]);
  assert.ok(marks[1].y > lines[2].y, 'below the last line');
  assert.equal(marks[1].title, 'Taken out here:\nd();');
});
