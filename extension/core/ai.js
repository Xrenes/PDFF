// Groq chat completions (OpenAI-compatible API) with streaming.

import { CSE324_KNOWLEDGE } from './knowledge/cse324.js';

export const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
export const DEFAULT_MODEL = 'llama-3.3-70b-versatile';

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
};

const DEFAULT_REQUEST = {
  explain: 'Explain this.',
  fix: 'Fix this code.',
};

/** Builds the chat messages for one command. */
export function buildMessages({ command, prompt = '', before = '', after = '', target = '', title = '' }) {
  let system = `${BASE_RULES} ${COMMAND_RULES[command] ?? COMMAND_RULES.ai}`;
  if (command === 'code' || command === 'fix') system += `\n\n${CSE324_KNOWLEDGE}`;
  const parts = [];
  if (title) parts.push(`Document title: ${title}`);
  if (before) parts.push(`Document text before the cursor:\n"""\n${before}\n"""`);
  if (after) parts.push(`Document text after the cursor:\n"""\n${after}\n"""`);
  if (target) parts.push(`${command === 'fix' ? 'Code to fix' : 'Text to explain'}:\n"""\n${target}\n"""`);
  parts.push(`Request: ${prompt || DEFAULT_REQUEST[command] || 'Continue the document.'}`);
  return [
    { role: 'system', content: system },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

/** Makes sure code-only answers render as code even if the model forgot the fence. */
export function normalizeOutput(command, text) {
  const trimmed = String(text ?? '').replace(/^\s+/, '');
  const wantsCode = command === 'code' || command === 'fix';
  if (wantsCode && trimmed && !trimmed.startsWith('`') && !trimmed.includes('```')) return `\`\`\`\n${trimmed}`;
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
  if (status === 401 || status === 403) return new AiError('Groq rejected the API key. Open Settings (⚙) and check it.', 'auth');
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
  if (!apiKey) throw new AiError('No Groq API key. Open Settings (⚙) and paste your key.', 'no_key');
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
