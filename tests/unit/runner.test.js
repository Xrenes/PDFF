// The AI runner with a fake Groq stream that the test feeds piece by piece.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiRunner, settleAnswers } from '../../extension/app/ai-runner.js';
import { createStore } from '../../extension/app/store.js';
import { DEFAULT_SETTINGS } from '../../extension/app/settings.js';
import { parseCommand } from '../../extension/core/commands.js';
import { findBlock } from '../../extension/core/doc.js';
import { codeTargetAt } from '../../extension/core/listing.js';
import { blockChanges } from '../../extension/core/diff.js';
import { textBlock, band, section, docOf, listingBand } from './helpers.js';

const SETTINGS = Object.freeze({ ...DEFAULT_SETTINGS, apiKey: 'gsk_fake_for_tests' });
const FLUSHED_MS = 90; // more than the runner's 40 ms flush

const wait = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/** A fetch whose streamed answer the test writes with send() and end(). */
function fakeGroq() {
  const encoder = new TextEncoder();
  let body = null;
  const requests = [];
  const fetchImpl = async (url, { signal, body: sent }) => {
    requests.push(JSON.parse(sent));
    const stream = new ReadableStream({
      start(controller) {
        body = controller;
      },
    });
    signal.addEventListener('abort', () => body.error(new DOMException('Stopped', 'AbortError')));
    return new Response(stream, { status: 200 });
  };
  const event = (data) => body.enqueue(encoder.encode(`data: ${data}\n\n`));
  return {
    fetchImpl,
    requests,
    send: (content) => event(JSON.stringify({ choices: [{ delta: { content } }] })),
    end: () => {
      event('[DONE]');
      body.close();
    },
  };
}

function setup(blocks, { now } = {}) {
  const groq = fakeGroq();
  const store = createStore();
  store.load(docOf(section(blocks)));
  const runner = createAiRunner({ store, getSettings: () => SETTINGS, fetchImpl: groq.fetchImpl, now });
  const block = (id) => findBlock(store.doc, id)?.block;
  return { groq, store, runner, block };
}

const oldAnswer = () => textBlock('a', 'old answer', {}, {
  source: 'ai', ai: { command: 'ai', prompt: 'say hi', status: 'done' },
});

test('an answer streams into a new block and is one undo step', async () => {
  const { groq, store, runner, block } = setup([textBlock('q', 'Question 1')]);
  const { blockId, error } = runner.start({ command: parseCommand('/ai say hi'), doc: store.doc, sectionIndex: 0, index: 1 });
  assert.equal(error, undefined);
  assert.equal(block(blockId).ai.status, 'streaming');
  groq.send('Hello');
  await wait(FLUSHED_MS);
  assert.equal(block(blockId).text, 'Hello', 'text shows while it streams');
  groq.send(' world');
  groq.end();
  await wait(FLUSHED_MS);
  assert.equal(runner.isRunning(blockId), false);
  assert.deepEqual([block(blockId).text, block(blockId).ai.status], ['Hello world', 'done']);
  store.undo();
  assert.equal(block(blockId), undefined, 'one undo removes the whole answer');
});

test('undo while the AI rewrites a block stops the rewrite and keeps the undone text', async () => {
  const { groq, store, runner, block } = setup([oldAnswer()]);
  assert.equal(runner.regenerate('a'), 'a');
  groq.send('new');
  await wait(FLUSHED_MS);
  assert.equal(block('a').text, 'new');
  store.undo();
  assert.equal(block('a').text, 'old answer');
  groq.send(' text');
  await wait(FLUSHED_MS);
  assert.equal(block('a').text, 'old answer', 'the stream does not overwrite the undo');
  assert.equal(block('a').ai.status, 'done');
  assert.equal(runner.isRunning('a'), false, 'the rewrite stopped');
});

test('stopOrphans stops answers whose block was undone, right away', async () => {
  const { store, runner, block } = setup([oldAnswer()]);
  runner.regenerate('a');
  store.undo();
  runner.stopOrphans();
  await wait(10);
  assert.equal(runner.isRunning('a'), false);
  assert.equal(block('a').text, 'old answer');
});

const program = (id, prompt, code, at) => textBlock(id, code, {}, {
  source: 'ai', ai: { command: 'code', prompt, status: 'done', at },
});

test('a code request remembers the programs written earlier in the document', async () => {
  let clock = 500;
  const { groq, store, runner, block } = setup(
    [textBlock('q', 'Question 1: scheduling'), program('a', 'FCFS for 3 processes', '```c\nfcfs();\n```', 100)],
    { now: () => clock },
  );
  const followUp = { name: 'code', prompt: 'now round robin, quantum 4', ready: true };
  const { blockId } = runner.start({ command: followUp, doc: store.doc, sectionIndex: 0, index: 2 });
  await wait(10);
  assert.equal(block(blockId).ai.at, 500, 'the answer remembers when it was asked');
  const { messages } = groq.requests.at(-1);
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(messages[1].content, 'Request: FCFS for 3 processes');
  assert.equal(messages[2].content, '```c\nfcfs();\n```');
  assert.match(messages[3].content, /Question 1: scheduling/);
  assert.doesNotMatch(messages[3].content, /fcfs\(\)/, 'remembered code is not sent again as page text');
  assert.match(messages[3].content, /Request: now round robin, quantum 4$/);
  groq.send('```c\nrr();\n```');
  groq.end();
  await wait(FLUSHED_MS);

  clock = 900;
  runner.start({ command: { name: 'code', prompt: 'print the Gantt chart', ready: true }, doc: store.doc, sectionIndex: 0, index: 3 });
  await wait(10);
  const second = groq.requests.at(-1).messages;
  assert.deepEqual(second.slice(1, -1).map((m) => m.content), [
    'Request: FCFS for 3 processes', '```c\nfcfs();\n```', 'Request: now round robin, quantum 4', '```c\nrr();\n```',
  ]);
  runner.stopAll();
  await wait(10);
});

test('only code requests use the memory', async () => {
  const { groq, store, runner } = setup([program('a', 'FCFS', '```c\nx\n```', 1)]);
  runner.start({ command: parseCommand('/ai what does FCFS mean'), doc: store.doc, sectionIndex: 0, index: 1 });
  await wait(10);
  assert.equal(groq.requests.at(-1).messages.length, 2);
  runner.stopAll();
  await wait(10);
});

test('asking again for an answer remembers only what was asked before it', async () => {
  const { groq, runner, block } = setup([
    program('a', 'FCFS', 'A', 100), program('b', 'now SJF', 'B', 200), program('c', 'now RR', 'C', 300),
  ]);
  assert.equal(runner.regenerate('b'), 'b');
  await wait(10);
  const { messages } = groq.requests.at(-1);
  assert.deepEqual(messages.slice(1, -1).map((m) => m.content), ['Request: FCFS', '```\nA\n```']);
  assert.match(messages.at(-1).content, /Request: now SJF$/);
  assert.equal(block('b').ai.at, 200, 'it keeps its place in the conversation');
  runner.stopAll();
  await wait(10);
  assert.equal(block('b').text, 'B', 'stopped before any text: the old program comes back');
});

const BANKER = ['int n = 3;', 'int main(void)', '{', '    run(n);', '    return 0;', '}'];

test('a change request swaps the printed program for the AI\'s new version, with the changes marked', async () => {
  const { groq, store, runner, block } = setup([
    textBlock('title', '2.4 The Program'),
    textBlock('req', 'the teacher uses 5 processes'),
    listingBand('l1', BANKER, { gapBefore: 7 }),
    band('f', 806, 10, 0, { pinned: 'footer' }),
  ]);
  const target = codeTargetAt(store.doc, 'l1');
  const { blockId, error } = runner.change({ doc: store.doc, target, request: 'the teacher uses 5 processes' });
  assert.equal(error, undefined);
  assert.deepEqual(store.doc.sections[0].blocks.map((b) => b.id), ['title', 'req', blockId, 'f'], 'in the listing\'s place');
  assert.deepEqual([block(blockId).changedFrom, block(blockId).style.size, block(blockId).ai.status], [BANKER.join('\n'), 10, 'streaming']);
  await wait(10);
  const { messages } = groq.requests.at(-1);
  assert.equal(messages.length, 2, 'no memory of other programs: the program itself is sent');
  assert.match(messages[1].content, /Program to change:\n```\nint n = 3;\nint main\(void\)/);
  assert.match(messages[1].content, /Request: the teacher uses 5 processes$/);
  groq.send(`\`\`\`c\n${BANKER.join('\n').replace('n = 3', 'n = 5')}\n\`\`\``);
  groq.end();
  await wait(FLUSHED_MS);
  assert.equal(block(blockId).ai.status, 'done');
  assert.deepEqual([...blockChanges(block(blockId)).lines], [[0, { kind: 'changed', was: 'int n = 3;' }]]);
  const again = codeTargetAt(store.doc, blockId);
  assert.deepEqual([again.kind, again.original], ['text', BANKER.join('\n')], 'changing it again still compares with the handout');
  assert.equal(runner.change({ doc: store.doc, target: again, request: 'x' }).error, undefined);
  assert.equal(runner.change({ doc: store.doc, target: again, request: 'y' }).error, 'The AI is still writing that code. Wait for it to finish.');
  runner.stopAll();
  await wait(10);
  store.undo();
  store.undo();
  assert.deepEqual(store.doc.sections[0].blocks.map((b) => b.id), ['title', 'req', 'l1', 'f'], 'undo brings the printed listing back');
});

test('a change that fails gives the program back as code, and a code block changes in place', async () => {
  const answer = textBlock('a', `\`\`\`\n${BANKER.join('\n')}\n\`\`\``, {}, { source: 'ai', ai: { command: 'code', prompt: 'banker', status: 'done', at: 1 } });
  const { groq, store, runner, block } = setup([answer]);
  const { blockId } = runner.change({ doc: store.doc, target: codeTargetAt(store.doc, 'a'), request: 'use 5' });
  assert.equal(blockId, 'a');
  assert.deepEqual([block('a').text, block('a').changedFrom, block('a').ai.command], ['', BANKER.join('\n'), 'change']);
  runner.stop('a');
  await wait(10);
  assert.deepEqual([block('a').text, block('a').ai.status], [answer.text, 'done'], 'stopped early: the program is back');
  assert.equal(runner.regenerate('a'), 'a', 'asking again sends the same program');
  await wait(10);
  assert.match(groq.requests.at(-1).messages[1].content, /Program to change:\n```\nint n = 3;/);
  runner.stopAll();
  await wait(10);
});

test('settleAnswers finishes answers that nothing is writing any more', () => {
  const streaming = (id, text, ai = {}) => textBlock(id, text, {}, {
    source: 'ai', ai: { command: 'ai', status: 'streaming', ...ai },
  });
  const doc = docOf(section([
    streaming('partial', 'half an answer'),
    streaming('rewrite', '', { previous: 'the old code' }),
    streaming('empty', ''),
    streaming('live', 'still coming'),
    textBlock('plain', 'typed'),
  ]));
  const isRunning = (id) => id === 'live';
  const settled = settleAnswers(doc, isRunning);
  const byId = Object.fromEntries(settled.sections[0].blocks.map((b) => [b.id, b]));
  assert.deepEqual([byId.partial.text, byId.partial.ai.status], ['half an answer', 'done']);
  assert.deepEqual([byId.rewrite.text, byId.rewrite.ai.status, byId.rewrite.ai.previous], ['the old code', 'done', undefined]);
  assert.equal(byId.empty.ai.status, 'error');
  assert.match(byId.empty.ai.error, /stopped before/);
  assert.equal(byId.live.ai.status, 'streaming');
  assert.equal(doc.sections[0].blocks[0].ai.status, 'streaming', 'the original document is unchanged');
  assert.equal(settleAnswers(settled, isRunning), settled, 'nothing to settle returns the same document');
});

test('a model Groq no longer offers is swapped for one the key can use, and the request is sent again', async () => {
  const sent = [];
  const encoder = new TextEncoder();
  const fetchImpl = async (url, { body }) => {
    const { model } = JSON.parse(body);
    sent.push(model);
    if (model === 'old-model') return new Response('{"error":{"message":"The model `old-model` does not exist"}}', { status: 404 });
    return new Response(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello' } }] })}\n\ndata: [DONE]\n\n`), { status: 200 });
  };
  const store = createStore();
  store.load(docOf(section([textBlock('q', 'Q')])));
  const asked = [];
  const runner = createAiRunner({
    store, fetchImpl, getSettings: () => ({ ...SETTINGS, model: 'old-model' }),
    onModelMissing: async (missing) => { asked.push(missing); return 'new-model'; },
  });
  const { blockId } = runner.start({ command: parseCommand('/ai hi'), doc: store.doc, sectionIndex: 0, index: 1 });
  await wait(FLUSHED_MS);
  const answer = findBlock(store.doc, blockId).block;
  assert.deepEqual([sent, asked, answer.text, answer.ai.model, answer.ai.status], [['old-model', 'new-model'], ['old-model'], 'Hello', 'new-model', 'done']);

  const none = createAiRunner({ store, fetchImpl, getSettings: () => ({ ...SETTINGS, model: 'old-model' }) });
  const { blockId: failed } = none.start({ command: parseCommand('/ai hi'), doc: store.doc, sectionIndex: 0, index: 1 });
  await wait(FLUSHED_MS);
  assert.match(findBlock(store.doc, failed).block.ai.error, /Model not available/, 'no other model: the error shows');
});
