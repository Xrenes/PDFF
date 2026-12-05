import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatherContext, paragraphAbove, findCodeAbove } from '../../extension/core/context.js';
import { band, textBlock, section, docOf } from './helpers.js';

const doc = docOf(
  section([
    band('a', 50, 12, 0, { text: 'Q1. What is a process?' }),
    band('b', 66, 12, 4, { text: 'Explain with an example.' }),
    band('c', 100, 12, 22, { text: 'Q2. Write FCFS.' }),
  ]),
  section([band('d', 50, 12, 0, { text: 'Q3. Deadlocks.' })], { id: 's2' }),
);

test('gatherContext returns the text before and after the cursor', () => {
  const ctx = gatherContext(doc, 0, 2);
  assert.equal(ctx.before, 'Q1. What is a process?\nExplain with an example.');
  assert.equal(ctx.after, 'Q2. Write FCFS.\nQ3. Deadlocks.');
  const short = gatherContext(doc, 1, 0, { before: 10, after: 5 });
  assert.equal(short.before.length, 10);
  assert.equal(short.after, 'Q3. D');
  assert.equal(gatherContext(doc, 1, 1).after, '');
});

test('paragraphAbove collects the lines of the paragraph above the cursor', () => {
  assert.equal(paragraphAbove(doc, 0, 2), 'Q1. What is a process?\nExplain with an example.');
  assert.equal(paragraphAbove(doc, 0, 3), 'Q2. Write FCFS.');
  assert.equal(paragraphAbove(doc, 0, 0), '');
  assert.equal(paragraphAbove(doc, 5, 1), '');
});

test('paragraphAbove treats a text block as a whole paragraph and skips footers', () => {
  const d = docOf(section([
    band('a', 50, 12, 0, { text: 'line one' }),
    textBlock('t', 'An AI answer'),
    band('f', 780, 10, 0, { pinned: 'footer', text: 'Page 1' }),
  ]));
  assert.equal(paragraphAbove(d, 0, 3), 'An AI answer');
});

test('findCodeAbove finds the code right above the cursor', () => {
  const withCode = docOf(section([
    textBlock('k', '```\nint x\n```'), band('pic', 60, 10, 4),
    band('f', 700, 10, 0, { pinned: 'footer', text: '1' }), band('z', 80, 10, 4, { text: 'note' }),
  ]));
  assert.equal(findCodeAbove(withCode, 0, 3)?.id, 'k', 'pictures and footers are skipped');
  assert.equal(findCodeAbove(withCode, 0, 4), null, 'text in between: the code is not right above');
  assert.equal(findCodeAbove(doc, 0, 3), null);
  const aiCode = docOf(section([textBlock('m', 'int y;', {}, { ai: { command: 'code' } })]));
  assert.equal(findCodeAbove(aiCode, 0, 1)?.id, 'm');
  assert.equal(findCodeAbove(aiCode, 9, 1), null);
});
