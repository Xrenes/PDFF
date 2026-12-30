import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMessages, normalizeOutput, errorFromResponse, parseSse, streamChat, fetchModels,
  AiError, GROQ_CHAT_URL, DEFAULT_MODEL,
} from '../../extension/core/ai.js';

function sseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      chunks.forEach((c) => controller.enqueue(encoder.encode(c)));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

const event = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

async function collect(stream) {
  const out = [];
  for await (const piece of stream) out.push(piece);
  return out;
}

test('buildMessages includes the rules, the page context and the request', () => {
  const [system, user] = buildMessages({ command: 'code', prompt: 'bubble sort', before: 'Q1', after: 'Q2', title: 'Lab 3' });
  assert.equal(system.role, 'system');
  assert.match(system.content, /compilable/);
  assert.match(system.content, /default to C/);
  assert.match(user.content, /Document title: Lab 3/);
  assert.match(user.content, /before the cursor:\n"""\nQ1/);
  assert.match(user.content, /after the cursor:\n"""\nQ2/);
  assert.match(user.content, /Request: bubble sort$/);
});

test('buildMessages for /fix and /explain includes the target text', () => {
  const [, fix] = buildMessages({ command: 'fix', target: 'int main(' });
  assert.match(fix.content, /Code to fix:\n"""\nint main\(/);
  assert.match(fix.content, /Request: Fix this code\./);
  const [, explain] = buildMessages({ command: 'explain', target: 'paging' });
  assert.match(explain.content, /Text to explain/);
  const [unknown, plain] = buildMessages({ command: 'nonsense' });
  assert.match(unknown.content, /exactly what the user asks/);
  assert.match(plain.content, /Request: Continue the document\./);
});

test('buildMessages for a change sends the program and keeps its comments, over the course notes', () => {
  const [system, user] = buildMessages({ command: 'change', prompt: 'use 5 processes', target: 'int n = 3; /* processes */' });
  assert.match(system.content, /whole updated program in one ``` fenced block/);
  assert.match(system.content, /COURSE: CSE 324/, 'the course notes, for how the course writes its programs');
  assert.ok(system.content.indexOf("keep the program's own comments") > system.content.indexOf('COURSE: CSE 324'), 'and the override after them');
  assert.match(user.content, /Program to change:\n```\nint n = 3; \/\* processes \*\/\n```/);
  assert.match(user.content, /Request: use 5 processes$/);
  const [plain] = buildMessages({ command: 'code', prompt: 'x' });
  assert.doesNotMatch(plain.content, /program's own comments/);
});

test('normalizeOutput wraps bare code for code commands only', () => {
  assert.equal(normalizeOutput('code', '\n#include <stdio.h>'), '```\n#include <stdio.h>');
  assert.equal(normalizeOutput('change', 'int x;'), '```\nint x;');
  assert.equal(normalizeOutput('code', '```c\nx'), '```c\nx');
  assert.equal(normalizeOutput('code', '``'), '``');
  assert.equal(normalizeOutput('fix', 'note\n```c\nx```'), 'note\n```c\nx```');
  assert.equal(normalizeOutput('ai', '  plain'), 'plain');
  assert.equal(normalizeOutput('fix', ''), '');
  assert.equal(normalizeOutput('ai', undefined), '');
});

test('errorFromResponse gives messages a student can act on', () => {
  assert.equal(errorFromResponse(401, '{}').code, 'auth');
  assert.equal(errorFromResponse(403, '').code, 'auth');
  assert.equal(errorFromResponse(429, '').code, 'rate_limit');
  assert.equal(errorFromResponse(404, '').code, 'model');
  const model = errorFromResponse(400, '{"error":{"message":"The model `x` does not exist"}}');
  assert.equal(model.code, 'model');
  assert.match(model.message, /does not exist/);
  assert.equal(errorFromResponse(503, 'oops').code, 'server');
  const other = errorFromResponse(418, 'teapot');
  assert.equal(other.code, 'http');
  assert.match(other.message, /418: teapot/);
  assert.ok(other instanceof AiError);
});

test('parseSse handles partial lines, [DONE] and keep-alives', () => {
  const r = parseSse(`${event('Hel')}: keep-alive\n${event('lo')}data: [DONE]\n\ndata: {"choi`);
  assert.deepEqual(r.deltas, ['Hel', 'lo']);
  assert.equal(r.done, true);
  assert.equal(r.rest, 'data: {"choi');
  assert.throws(() => parseSse('data: {"error":{"message":"bad things"}}\n'), /bad things/);
  assert.deepEqual(parseSse('data: not json\n').deltas, []);
});

test('streamChat yields text pieces from a streamed response', async () => {
  let seen;
  const split = event(' wor');
  const fetchImpl = async (url, options) => {
    seen = { url, options };
    return sseResponse([event('Hello'), split.slice(0, 10), split.slice(10), event('ld'), 'data: [DONE]\n\n', event('ignored')]);
  };
  const out = await collect(streamChat({ apiKey: 'k', model: 'm', messages: [{ role: 'user', content: 'x' }], fetchImpl }));
  assert.equal(out.join(''), 'Hello world');
  assert.equal(seen.url, GROQ_CHAT_URL);
  assert.equal(seen.options.headers.Authorization, 'Bearer k');
  const body = JSON.parse(seen.options.body);
  assert.equal(body.stream, true);
  assert.equal(body.model, 'm');
});

test('streamChat without [DONE] still returns the last piece', async () => {
  const fetchImpl = async () => sseResponse([event('a'), event('b').trimEnd()]);
  assert.deepEqual(await collect(streamChat({ apiKey: 'k', messages: [], fetchImpl })), ['a', 'b']);
});

test('streamChat uses the default model when none is set', async () => {
  let body;
  const fetchImpl = async (url, options) => {
    body = JSON.parse(options.body);
    return sseResponse(['data: [DONE]\n\n']);
  };
  await collect(streamChat({ apiKey: 'k', model: '', messages: [], fetchImpl }));
  assert.equal(body.model, DEFAULT_MODEL);
});

test('streamChat reports a missing key, network failures and HTTP errors', async () => {
  await assert.rejects(collect(streamChat({ apiKey: '', messages: [] })), (e) => e instanceof AiError && e.code === 'no_key');
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(collect(streamChat({ apiKey: 'k', messages: [], fetchImpl: offline })), (e) => e.code === 'network');
  const denied = async () => new Response('{"error":{"message":"Invalid API Key"}}', { status: 401 });
  await assert.rejects(collect(streamChat({ apiKey: 'k', messages: [], fetchImpl: denied })), (e) => e.code === 'auth');
  const empty = async () => ({ ok: true, body: null });
  await assert.rejects(collect(streamChat({ apiKey: 'k', messages: [], fetchImpl: empty })), (e) => e.code === 'empty');
});

test('streamChat reports errors sent inside the stream and lost connections', async () => {
  const inStream = async () => sseResponse([event('a'), 'data: {"error":{"message":"overloaded"}}\n\n']);
  await assert.rejects(collect(streamChat({ apiKey: 'k', messages: [], fetchImpl: inStream })), /overloaded/);
  const broken = async () => ({
    ok: true,
    body: { getReader: () => ({ read: async () => { throw new TypeError('network reset'); } }) },
  });
  await assert.rejects(collect(streamChat({ apiKey: 'k', messages: [], fetchImpl: broken })), (e) => e.code === 'network');
});

test('streamChat passes a user stop (abort) straight through', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetchImpl = async (url, { signal }) => {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    return sseResponse([]);
  };
  await assert.rejects(collect(streamChat({ apiKey: 'k', messages: [], signal: controller.signal, fetchImpl })), (e) => e.name === 'AbortError');
});

test('fetchModels lists the active models, sorted', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ data: [{ id: 'b', active: true }, { id: 'a' }, { id: 'old', active: false }] }));
  assert.deepEqual(await fetchModels('k', fetchImpl), ['a', 'b']);
  await assert.rejects(fetchModels('', fetchImpl), (e) => e.code === 'no_key');
  const denied = async () => new Response('{}', { status: 401 });
  await assert.rejects(fetchModels('k', denied), (e) => e.code === 'auth');
});

test('pickModel switches to a preferred chat model the key can use', async () => {
  const { pickModel } = await import('../../extension/core/ai.js');
  assert.equal(pickModel(['whisper-large-v3', 'qwen/qwen3-32b', 'openai/gpt-oss-120b'], 'llama-3.3-70b-versatile'), 'openai/gpt-oss-120b');
  assert.equal(pickModel(['whisper-large-v3', 'some/new-model'], 'gone'), 'some/new-model', 'any chat model when none is preferred');
  assert.equal(pickModel(['openai/gpt-oss-120b'], 'openai/gpt-oss-120b'), null, 'never the missing one again');
  assert.equal(pickModel(['llama-guard-4-12b'], 'x'), null);
  assert.equal(pickModel(undefined), null);
});
