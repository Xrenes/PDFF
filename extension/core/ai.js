// Groq chat completions (OpenAI-compatible API) with streaming.

import { CSE324_KNOWLEDGE } from './knowledge/cse324.js';

export const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
export const DEFAULT_MODEL = 'openai/gpt-oss-120b';

// Models to switch to when the chosen one is gone (Groq retires models), best first.
export const PREFERRED_MODELS = Object.freeze([
  'openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'moonshotai/kimi-k2-instruct', 'qwen/qwen3-32b',
  'openai/gpt-oss-20b', 'llama-3.1-8b-instant',
]);
// Not for chat: speech, moderation and guard models.
const NOT_CHAT = /whisper|tts|guard|playai|orpheus|distil|prompt-guard|safeguard|compound/i;

/**
 * A model to use instead of `current` from the models a key can use: the first
 * preferred one available, else any chat model. Null when there is none.
 */
export function pickModel(available, current = '') {
  const chat = (available ?? []).filter((id) => id && id !== current && !NOT_CHAT.test(id));
  return PREFERRED_MODELS.find((id) => chat.includes(id)) ?? chat[0] ?? null;
}

export class AiError extends Error {
  constructor(message, code = 'ai_error') {
    super(message);
    this.name = 'AiError';
    this.code = code;
  }
}

const BASE_RULES = [
  "You write content that is inserted directly into a document at the user's cursor.",
  'Output only the content itself: no greetings, no "Here is", no closing remarks.',
  'Use plain text. Put code inside ``` fences. Do not use markdown headings, bold or tables.',
  'Use short paragraphs, and simple "- " lists when they help.',
].join(' ');

const COMMAND_RULES = {
  ai: 'Write exactly what the user asks, clearly and concisely.',
  q: 'Answer the question clearly and concisely, as a good student would in an assignment.',
  code: 'Output only one complete, correct, compilable program in a single ``` fenced block, with no comments in the code. '
    + 'No text outside the fence. If no language is given, infer it from the document; default to C.',
  explain: 'Explain the given text from the document in plain, simple English that a student can follow.',
  fix: 'Fix every bug in the given code and make it complete and compilable. Output the full corrected code '
    + 'in one ``` fenced block, then one short line saying what you changed.',
  change: 'You are given a program and a change to make to it, described in words or given as code to put in. '
    + 'Output the whole updated program in one ``` fenced block, and nothing outside the fence. Change only what '
    + 'the request needs and keep every other line exactly as it is. Code given in the request goes where it '
    + 'belongs in the program. The result must compile and be correct.',
};

// The course notes ask for whole programs without comments; a change keeps the program as it is.
const CHANGE_OVERRIDE = "For this request these rules come before the course notes above: keep the program's own "
  + 'comments, spacing and line breaks, and add no new comments. If you are given only part of a program '
  + '(say, one function), output only that part, changed.';

/** Commands whose answer is a program: they get the course notes, and their answer is code. */
const WRITES_CODE = new Set(['code', 'fix', 'change']);

const DEFAULT_REQUEST = {
  explain: 'Explain this.',
  fix: 'Fix this code.',
};

const MEMORY_RULE = 'The earlier messages are requests made in this document and the programs you wrote for them, '
  + 'oldest first. A follow-up request (for example "now make it round robin with quantum 4") changes the latest '
  + 'program it refers to: output the whole updated program.';

function fenced(code) {
  return code.includes('```') ? code : `\`\`\`\n${code}\n\`\`\``;
}

/**
 * Builds the chat messages for one command. `history` holds earlier requests and the
 * programs written for them in this document (oldest first), sent as earlier turns.
 */
export function buildMessages({ command, prompt = '', before = '', after = '', target = '', title = '', history = [] }) {
  let system = `${BASE_RULES} ${COMMAND_RULES[command] ?? COMMAND_RULES.ai}`;
  if (WRITES_CODE.has(command)) system += `\n\n${CSE324_KNOWLEDGE}`;
  if (command === 'change') system += `\n\n${CHANGE_OVERRIDE}`;
  if (history.length) system += `\n\n${MEMORY_RULE}`;
  const parts = [];
  if (title) parts.push(`Document title: ${title}`);
  if (before) parts.push(`Document text before the cursor:\n"""\n${before}\n"""`);
  if (after) parts.push(`Document text after the cursor:\n"""\n${after}\n"""`);
  if (target && command === 'change') parts.push(`Program to change:\n${fenced(target)}`);
  else if (target) parts.push(`${command === 'fix' ? 'Code to fix' : 'Text to explain'}:\n"""\n${target}\n"""`);
  parts.push(`Request: ${prompt || DEFAULT_REQUEST[command] || 'Continue the document.'}`);
  const turns = history.flatMap((turn) => [
    { role: 'user', content: `Request: ${turn.prompt}` },
    { role: 'assistant', content: fenced(turn.code) },
  ]);
  return [
    { role: 'system', content: system },
    ...turns,
    { role: 'user', content: parts.join('\n\n') },
  ];
}

/** Makes sure code-only answers render as code even if the model forgot the fence. */
export function normalizeOutput(command, text) {
  const trimmed = String(text ?? '').replace(/^\s+/, '');
  if (WRITES_CODE.has(command) && trimmed && !trimmed.startsWith('`') && !trimmed.includes('```')) return `\`\`\`\n${trimmed}`;
  return trimmed;
}

/** Turns an HTTP error into a message a student can act on. */
export function errorFromResponse(status, body) {
  let detail = '';
  try {
    detail = JSON.parse(body)?.error?.message ?? '';
  } catch {
    detail = String(body ?? '').slice(0, 200);
  }
  if (status === 401 || status === 403) return new AiError('Groq rejected the API key. Open Settings (⋮ menu) and check it.', 'auth');
  if (status === 429) return new AiError('Groq rate limit reached. Wait a few seconds and try again.', 'rate_limit');
  if (status === 404 || (status === 400 && /model/i.test(detail))) {
    return new AiError(`Model not available: ${detail || 'choose another model in Settings.'}`, 'model');
  }
  if (status >= 500) return new AiError('Groq is having problems right now. Try again shortly.', 'server');
  return new AiError(`Groq error ${status}: ${detail || 'request failed'}`, 'http');
}

/**
 * Parses server-sent events. Returns text deltas, the unfinished remainder and
 * whether the stream signalled [DONE].
 */
export function parseSse(buffer) {
  const lines = buffer.split('\n');
  const rest = lines.pop();
  const deltas = [];
  let done = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (data === '[DONE]') {
      done = true;
      continue;
    }
    let json;
    try {
      json = JSON.parse(data);
    } catch {
      continue; // keep-alive or partial noise: not an event we can use
    }
    if (json.error) throw new AiError(json.error.message || 'The AI stopped with an error.', 'stream_error');
    const delta = json.choices?.[0]?.delta?.content;
    if (delta) deltas.push(delta);
  }
  return { deltas, rest, done };
}

async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

async function request(fetchImpl, url, options) {
  try {
    return await fetchImpl(url, options);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AiError("Can't reach Groq. Check your internet connection.", 'network');
  }
}

/**
 * Streams a chat completion. Yields text pieces as they arrive.
 * @throws {AiError} with a friendly message; AbortError when stopped
 */
export async function* streamChat({ apiKey, model, messages, signal, fetchImpl = globalThis.fetch?.bind(globalThis) }) {
  if (!apiKey) throw new AiError('No Groq API key. Open Settings (⋮ menu) and paste your key.', 'no_key');
  const response = await request(fetchImpl, GROQ_CHAT_URL, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: model || DEFAULT_MODEL, messages, stream: true, temperature: 0.3 }),
  });
  if (!response.ok) throw errorFromResponse(response.status, await safeText(response));
  if (!response.body) throw new AiError('Groq sent an empty response.', 'empty');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSse(buffer);
      buffer = parsed.rest;
      yield* parsed.deltas;
      if (parsed.done) return;
    }
  } catch (err) {
    if (err?.name === 'AbortError' || err instanceof AiError) throw err;
    throw new AiError('The connection to Groq was lost while the AI was writing.', 'network');
  }
  yield* parseSse(`${buffer}\n`).deltas;
}

/** Lists model ids available to this API key (for the settings page). */
export async function fetchModels(apiKey, fetchImpl = globalThis.fetch?.bind(globalThis)) {
  if (!apiKey) throw new AiError('Enter your Groq API key first.', 'no_key');
  const response = await request(fetchImpl, GROQ_MODELS_URL, { headers: { Authorization: `Bearer ${apiKey}` } });
  if (!response.ok) throw errorFromResponse(response.status, await safeText(response));
  const json = await response.json();
  return (json.data ?? []).filter((m) => m.active !== false && m.id).map((m) => m.id).sort();
}
