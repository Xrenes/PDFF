// The document's AI memory, the follow-up messages it becomes, and file paths typed in the launcher.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeHistory, forgetMemory, MEMORY_TURNS, MEMORY_CHARS } from '../../extension/core/memory.js';
import { buildMessages } from '../../extension/core/ai.js';
import { gatherContext } from '../../extension/core/context.js';
import { codeOf } from '../../extension/core/segments.js';
import { pathToFileUrl } from '../../extension/core/paths.js';
import { textBlock, section, docOf, deepFreeze } from './helpers.js';

const answer = (id, prompt, code, at, ai = {}) => textBlock(id, code, {}, {
  source: 'ai', ai: { command: 'code', prompt, status: 'done', at, ...ai },
});

test('codeHistory returns finished code answers in the order they were asked', () => {
  const doc = deepFreeze(docOf(
    section([
      textBlock('q', 'Question 1: FCFS'),
      answer('late', 'make it SJF', '```c\nsjf\n```', 300),
      answer('early', 'FCFS with 3 processes', '```c\nfcfs\n```', 100),
    ]),
    section([answer('mid', 'add waiting time', '```c\nwait\n```', 200)], { id: 's2' }),
  ));
  assert.deepEqual(codeHistory(doc), [
    { id: 'early', prompt: 'FCFS with 3 processes', code: '```c\nfcfs\n```' },
    { id: 'mid', prompt: 'add waiting time', code: '```c\nwait\n```' },
    { id: 'late', prompt: 'make it SJF', code: '```c\nsjf\n```' },
  ]);
});

test('codeHistory skips what is not a finished code answer', () => {
  const doc = docOf(section([
    textBlock('typed', 'my own notes'),
    answer('streaming', 'p', 'half', 1, { status: 'streaming' }),
    answer('failed', 'p', 'x', 2, { status: 'error' }),
    answer('explain', 'p', 'words', 3, { command: 'explain' }),
    answer('no-prompt', '  ', 'code', 4),
    answer('no-code', 'p', '   ', 5),
    { id: 'pic', type: 'band', origPage: 1, crop: { y: 0, h: 10 }, gapBefore: 0, text: 'Q', items: [], ai: { command: 'code', status: 'done', prompt: 'p' } },
    answer('ok', ' trimmed prompt ', '\n code \n', 6),
  ]));
  assert.deepEqual(codeHistory(doc), [{ id: 'ok', prompt: 'trimmed prompt', code: 'code' }]);
  assert.deepEqual(codeHistory(null), []);
  assert.deepEqual(codeHistory({}), []);
});

test('codeHistory also remembers programs the AI changed on request', () => {
  const doc = docOf(section([
    answer('first', 'FCFS', '```c\nfcfs\n```', 100),
    answer('changed', 'the teacher uses 5 processes', '```c\nfcfs5\n```', 200, { command: 'change' }),
  ]));
  assert.deepEqual(codeHistory(doc).map((turn) => turn.id), ['first', 'changed']);
});

test('codeHistory keeps answers without a time in document order, before timed ones', () => {
  const doc = docOf(section([
    answer('b', 'second', 'B', undefined),
    answer('timed', 'third', 'C', 50),
    answer('c', 'also old', 'D', 'not a number'),
  ]));
  assert.deepEqual(codeHistory(doc).map((t) => t.id), ['b', 'c', 'timed']);
});

test('codeHistory leaves out the answer being rewritten and anything asked after it', () => {
  const doc = docOf(section([
    answer('one', 'FCFS', 'A', 100),
    answer('two', 'now SJF', 'B', 200),
    answer('three', 'now round robin', 'C', 300),
  ]));
  assert.deepEqual(codeHistory(doc, { exclude: 'two', before: 200 }).map((t) => t.id), ['one']);
  assert.deepEqual(codeHistory(doc, { exclude: 'three' }).map((t) => t.id), ['one', 'two']);
});

test('codeHistory keeps the newest answers within the turn and size limits', () => {
  const blocks = Array.from({ length: MEMORY_TURNS + 2 }, (_, i) => answer(`a${i}`, `request ${i}`, `code ${i}`, i + 1));
  const doc = docOf(section(blocks));
  const ids = codeHistory(doc).map((t) => t.id);
  assert.equal(ids.length, MEMORY_TURNS);
  assert.deepEqual(ids, blocks.slice(-MEMORY_TURNS).map((b) => b.id), 'the oldest ones are dropped');
  assert.deepEqual(codeHistory(doc, { turns: 2 }).map((t) => t.id), ['a4', 'a5']);

  const big = 'x'.repeat(MEMORY_CHARS);
  const sized = docOf(section([answer('old', 'p', 'small', 1), answer('huge', 'p', big, 2)]));
  assert.deepEqual(codeHistory(sized).map((t) => t.id), ['huge'], 'the newest answer stays even when it is too long');
  assert.deepEqual(codeHistory(sized, { chars: MEMORY_CHARS * 2 }).map((t) => t.id), ['old', 'huge']);
});

test('forgetMemory clears the memory from that moment on and keeps the rest', () => {
  const doc = deepFreeze(docOf(section([answer('one', 'FCFS', 'A', 100), answer('two', 'SJF', 'B', 200)])));
  const forgotten = forgetMemory(doc, 200);
  assert.equal(forgotten.meta.title, 'Test');
  assert.equal(forgotten.meta.memoryFrom, 200);
  assert.equal(forgotten.sections, doc.sections, 'the pages are untouched');
  assert.deepEqual(codeHistory(forgotten), []);
  const later = docOf(section([...doc.sections[0].blocks, answer('three', 'RR', 'C', 201)]));
  later.meta.memoryFrom = 200;
  assert.deepEqual(codeHistory(later).map((t) => t.id), ['three'], 'new answers are remembered again');
  assert.equal(typeof forgetMemory(doc).meta.memoryFrom, 'number');
});

test('buildMessages sends the memory as earlier turns, before the new request', () => {
  const history = [
    { id: 'a', prompt: 'FCFS with 3 processes', code: '```c\nint main(){}\n```' },
    { id: 'b', prompt: 'add waiting time', code: 'int main(){ return 0; }' },
  ];
  const messages = buildMessages({ command: 'code', prompt: 'now round robin, quantum 4', before: 'Q2', history });
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user']);
  assert.match(messages[0].content, /round robin with quantum 4/, 'the system rule explains follow-ups');
  assert.equal(messages[1].content, 'Request: FCFS with 3 processes');
  assert.equal(messages[2].content, '```c\nint main(){}\n```');
  assert.equal(messages[4].content, '```\nint main(){ return 0; }\n```', 'bare code is fenced');
  assert.match(messages.at(-1).content, /before the cursor:\n"""\nQ2/);
  assert.match(messages.at(-1).content, /Request: now round robin, quantum 4$/);
  const fresh = buildMessages({ command: 'code', prompt: 'x' });
  assert.equal(fresh.length, 2);
  assert.doesNotMatch(fresh[0].content, /earlier messages/);
});

test('gatherContext can leave out blocks, so remembered code is not sent twice', () => {
  const doc = docOf(section([textBlock('q', 'Question'), answer('a', 'p', 'CODE', 1), textBlock('n', 'Next')]));
  assert.deepEqual(gatherContext(doc, 0, 2), { before: 'Question\nCODE', after: 'Next' });
  assert.deepEqual(gatherContext(doc, 0, 2, { skip: new Set(['a']) }), { before: 'Question', after: 'Next' });
  assert.deepEqual(gatherContext(doc, 0, 1, { skip: new Set(['q']) }), { before: '', after: 'CODE\nNext' });
});

test('codeOf copies only the code of an answer', () => {
  assert.equal(codeOf('```c\nint x;\nint y;\n```'), 'int x;\nint y;');
  assert.equal(codeOf('Fixed:\n```c\na();\n```\nand\n```\nb();\n```'), 'a();\n\nb();');
  assert.equal(codeOf('```c\nstill streaming'), 'still streaming');
  assert.equal(codeOf('  no fences here \n'), 'no fences here');
  assert.equal(codeOf(undefined), '');
});

test('pathToFileUrl turns typed paths into file URLs', () => {
  assert.equal(pathToFileUrl('C:\\Users\\me\\Lab 5.pdf'), 'file:///C:/Users/me/Lab%205.pdf');
  assert.equal(pathToFileUrl('"D:\\New folder\\CSE324 Lab#6.pdf"'), 'file:///D:/New%20folder/CSE324%20Lab%236.pdf');
  assert.equal(pathToFileUrl("  'c:/x/y.pdf'  "), 'file:///C:/x/y.pdf');
  assert.equal(pathToFileUrl('C:\\\\double\\\\slashes.pdf'), 'file:///C:/double/slashes.pdf');
  assert.equal(pathToFileUrl('/home/me/os lab.pdf'), 'file:///home/me/os%20lab.pdf');
  assert.equal(pathToFileUrl('\\\\server\\share\\lab.pdf'), 'file://server/share/lab.pdf');
  assert.equal(pathToFileUrl('file:///C:/Users/me/a.pdf'), 'file:///C:/Users/me/a.pdf');
  assert.equal(pathToFileUrl('FILE:///home/me/a.pdf'), 'file:///home/me/a.pdf');
  assert.equal(pathToFileUrl('C:\\Users\\me\\ünï.pdf'), 'file:///C:/Users/me/%C3%BCn%C3%AF.pdf');
});

test('pathToFileUrl refuses what cannot be a full path', () => {
  for (const bad of ['', '   ', '""', null, undefined, 'lab.pdf', './lab.pdf', '~/lab.pdf', 'C:', 'C:\\', '/', '//',
    'https://example.com/a.pdf', 'file://[bad']) {
    assert.equal(pathToFileUrl(bad), null, `for ${JSON.stringify(bad)}`);
  }
});
