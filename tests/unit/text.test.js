import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, commandHint } from '../../extension/core/commands.js';
import { parseSegments, stripInline } from '../../extension/core/segments.js';
import { wrapText } from '../../extension/core/wrap.js';
import { itemsToLines, lineText, itemsToText, bandToTextBlock } from '../../extension/core/textify.js';

const measure = (s) => [...s].length * 5;

test('parseCommand recognises keywords at the start of a line', () => {
  assert.deepEqual(parseCommand('/code bubble sort in C'), { name: 'code', prompt: 'bubble sort in C', ready: true });
  assert.deepEqual(parseCommand('  /AI   Hello there '), { name: 'ai', prompt: 'Hello there', ready: true });
  assert.deepEqual(parseCommand('/explain'), { name: 'explain', prompt: '', ready: true });
  assert.deepEqual(parseCommand('/q What is paging?'), { name: 'q', prompt: 'What is paging?', ready: true });
  assert.deepEqual(parseCommand('/code'), { name: 'code', prompt: '', ready: false });
  assert.equal(parseCommand('write /code here'), null);
  assert.equal(parseCommand('/usr/bin/gcc'), null);
  assert.equal(parseCommand('/unknown thing'), null);
  assert.equal(parseCommand(42), null);
});

test('commandHint guides the user while typing', () => {
  assert.match(commandHint('/co'), /\/code/);
  assert.match(commandHint('/'), /\/ai/);
  assert.match(commandHint('/code'), /Type what you want/);
  assert.match(commandHint('/code sort'), /Press Enter/);
  assert.equal(commandHint('hello'), null);
  assert.equal(commandHint('/zzz'), null);
  assert.equal(commandHint('/zz top'), null);
  assert.equal(commandHint(null), null);
});

test('parseSegments splits text, code and gaps', () => {
  const segs = parseSegments('Intro line\n\n```c\nint x;\n\tif (x) {}\n```\nAfter');
  assert.deepEqual(segs.map((s) => s.type), ['text', 'gap', 'code', 'text']);
  assert.deepEqual(segs[2].lines, ['int x;', '    if (x) {}']);
});

test('an unclosed fence keeps streaming code as code', () => {
  const segs = parseSegments('```c\n#include <stdio.h>\nint main');
  assert.equal(segs.length, 1);
  assert.equal(segs[0].type, 'code');
  assert.deepEqual(segs[0].lines, ['#include <stdio.h>', 'int main']);
});

test('lists, headings and inline markdown', () => {
  const segs = parseSegments('# Title\n- **bold** item\n2) second\nplain `x`\r\n* star');
  assert.deepEqual(segs.map((s) => [s.kind, s.marker ?? null, s.text]), [
    ['heading', null, 'Title'],
    ['bullet', '•', 'bold item'],
    ['number', '2)', 'second'],
    ['body', null, 'plain x'],
    ['bullet', '•', 'star'],
  ]);
});

test('blank lines collapse and are trimmed at the ends', () => {
  assert.deepEqual(parseSegments('\n\na\n\n\n\nb\n\n').map((s) => s.type), ['text', 'gap', 'text']);
  assert.deepEqual(parseSegments(''), []);
  assert.deepEqual(parseSegments(null), []);
});

test('raw mode keeps every line exactly as typed', () => {
  assert.deepEqual(parseSegments('```\n  x\n```', { raw: true }).map((s) => s.text), ['```', '  x', '```']);
  assert.deepEqual(parseSegments('', { raw: true }).map((s) => s.text), ['']);
});

test('stripInline removes light markdown', () => {
  assert.equal(stripInline('a **b** __c__ `d`'), 'a b c d');
});

test('wrapText fills lines greedily', () => {
  assert.deepEqual(wrapText('aaa bbb ccc ddd', 40, measure), ['aaa bbb', 'ccc ddd']);
});

test('wrapText breaks words longer than a line', () => {
  assert.deepEqual(wrapText('abcdefghijkl', 25, measure), ['abcde', 'fghij', 'kl']);
  assert.deepEqual(wrapText('hi abcdefghijkl', 25, measure), ['hi', 'abcde', 'fghij', 'kl']);
});

test('wrapText collapses spaces unless preserving them', () => {
  assert.deepEqual(wrapText('  a   b  ', 100, measure), ['a b']);
  assert.deepEqual(wrapText('    if (x) {', 100, measure, { preserve: true }), ['    if (x) {']);
  assert.deepEqual(wrapText('', 100, measure), ['']);
  assert.deepEqual(wrapText('   ', 100, measure, { preserve: true }), ['']);
});

test('preserved code wraps at spaces and keeps leading indentation', () => {
  assert.deepEqual(wrapText('  printf("a b c");', 60, measure, { preserve: true }), ['  printf("a', 'b c");']);
});

const items = [
  { s: 'Hello', x: 72, y: 100, size: 12, w: 28, family: 'serif', bold: true, italic: false },
  { s: 'world', x: 104, y: 100.5, size: 12, w: 30, family: 'serif', bold: true, italic: false },
  { s: 'Second', x: 72, y: 115, size: 12, w: 36, family: 'serif', bold: false, italic: false },
];

test('itemsToLines groups items by baseline', () => {
  const lines = itemsToLines(items);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].items.map((i) => i.s), ['Hello', 'world']);
  assert.equal(itemsToText(items), 'Hello world\nSecond');
});

test('lineText only adds spaces for visible gaps', () => {
  assert.equal(lineText([{ s: 'Hel', x: 72, w: 18, size: 12 }, { s: 'lo', x: 90.2, w: 10, size: 12 }]), 'Hello');
  assert.equal(lineText([{ s: 'a ', x: 0, w: 10, size: 12 }, { s: 'b', x: 20, w: 5, size: 12 }]), 'a b');
});

test('bandToTextBlock turns an original line into editable text in the same place', () => {
  const sectionLike = { contentLeft: 72, contentWidth: 451 };
  const bandLike = { crop: { y: 88, h: 30 }, gapBefore: 10, items, origPage: 1 };
  const block = bandToTextBlock(bandLike, sectionLike, (p) => `${p}1`);
  assert.equal(block.id, 't1');
  assert.equal(block.text, 'Hello world\nSecond');
  assert.equal(block.source, 'converted');
  assert.deepEqual(
    [block.style.family, block.style.size, block.style.bold, block.style.x, block.style.w, block.style.gapBefore],
    ['serif', 12, true, 72, 451, 10],
  );
});

test('bandToTextBlock returns null for pictures without text', () => {
  assert.equal(bandToTextBlock({ crop: { y: 0, h: 10 }, items: [] }, { contentLeft: 72, contentWidth: 400 }, () => 'x'), null);
  assert.equal(bandToTextBlock({ crop: { y: 0, h: 10 } }, { contentLeft: 72, contentWidth: 400 }, () => 'x'), null);
});
