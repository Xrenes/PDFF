// The AI runner with a fake Groq stream that the test feeds piece by piece.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiRunner, settleAnswers } from '../../extension/app/ai-runner.js';
import { createStore } from '../../extension/app/store.js';
import { DEFAULT_SETTINGS } from '../../extension/app/settings.js';
import { parseCommand } from '../../extension/core/commands.js';
import { findBlock } from '../../extension/core/doc.js';
import { textBlock, section, docOf } from './helpers.js';

const SETTINGS = Object.freeze({ ...DEFAULT_SETTINGS, apiKey: 'gsk_fake_for_tests' });
const FLUSHED_MS = 90; // more than the runner's 40 ms flush

const wait = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/** A fetch whose streamed answer the test writes with send() and end(). */
function fakeGroq() {
  const encoder = new TextEncoder();
  let body = null;
  const fetchImpl = async (url, { signal }) => {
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
    send: (content) => event(JSON.stringify({ choices: [{ delta: { content } }] })),
    end: () => {
      event('[DONE]');
      body.close();
    },
  };
}

function setup(blocks) {
  const groq = fakeGroq();
  const store = createStore();
  store.load(docOf(section(blocks)));
  const runner = createAiRunner({ store, getSettings: () => SETTINGS, fetchImpl: groq.fetchImpl });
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
