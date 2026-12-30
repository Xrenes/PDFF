// Runs keyword commands and code requests: asks Groq and streams the answer into the page.
// Code requests also send the document's memory: the earlier requests and programs.
import { buildMessages, normalizeOutput, streamChat } from '../core/ai.js';
import { gatherContext, paragraphAbove, findCodeAbove, nearbyTextStyle } from '../core/context.js';
import { createTextBlock, findBlock, insertBlock, updateBlock, removeBlock } from '../core/doc.js';
import { codeHistory } from '../core/memory.js';
import { replaceListing } from '../core/listing.js';

const FLUSH_MS = 40;
const DEFAULT_SIZE = 11;
const ANSWER_GAP = 4;
const STILL_WRITING = 'The AI is still writing that code. Wait for it to finish.';

function fenced(code) {
  return `\`\`\`\n${code}\n\`\`\``;
}

/**
 * The document with a program (from codeTargetAt) swapped for a new version of it: a code
 * listing printed in the PDF makes way for one code block, and a code block is rewritten
 * in place. `changes` is merged into the block: its text, source, ai and so on.
 * `changedFrom` keeps the original program, so the page can show what changed.
 * @returns {{doc: object, blockId: string}}
 */
export function replaceProgram(doc, target, changes, style) {
  if (target.kind === 'text') {
    const [id] = target.ids;
    return { doc: updateBlock(doc, id, { ...changes, changedFrom: target.original }), blockId: id };
  }
  const first = findBlock(doc, target.ids[0]);
  const block = { ...createTextBlock(doc.sections[first.sectionIndex], { style }), ...changes, changedFrom: target.original };
  return { doc: replaceListing(doc, target.ids, block), blockId: block.id };
}

/** Font, size and colour for new text: the settings, or the text around the cursor when set to auto. */
export function blockStyle(doc, sectionIndex, index, settings, overrides = {}) {
  const near = nearbyTextStyle(doc, sectionIndex, index);
  return {
    family: settings.fontFamily === 'auto' ? near?.family ?? 'sans' : settings.fontFamily,
    size: settings.fontSize || near?.size || DEFAULT_SIZE,
    color: settings.aiColor,
    ...overrides,
  };
}

/**
 * What /explain and /fix work on. Returns {target, replaceId} or {error}.
 * /fix rewrites the nearest editable code block above in place; otherwise it reads the
 * text above (for example code printed in the original PDF) and writes the fix below it.
 */
export function resolveTarget(doc, command, sectionIndex, index) {
  const { name } = command;
  if (name === 'fix') {
    const code = findCodeAbove(doc, sectionIndex, index);
    if (code) return { target: code.text, replaceId: code.id };
  }
  if (name !== 'fix' && name !== 'explain') return { target: '', replaceId: null };
  const target = paragraphAbove(doc, sectionIndex, index);
  if (!target) return { error: `There is no text above to ${name}. Put /${name} right below it.` };
  return { target, replaceId: null };
}

function titleOf(doc) {
  return doc.meta?.title ?? '';
}

/** What a request sends besides the command: the memory (code only) and the text around it. */
function requestContext(doc, command, sectionIndex, index, memory) {
  const history = command === 'code' ? codeHistory(doc, memory) : [];
  const skip = new Set(history.map((turn) => turn.id));
  return { history, ...gatherContext(doc, sectionIndex, index, { skip }), title: titleOf(doc) };
}

const STOPPED_EARLY = 'The AI stopped before writing anything.';

/** True while a block is an answer that is still being written. */
function isStreaming(doc, blockId) {
  return findBlock(doc, blockId)?.block.ai?.status === 'streaming';
}

function settled(block) {
  if (block.text) return { ai: { status: 'done', previous: undefined } };
  if (block.ai.previous !== undefined) return { text: block.ai.previous, ai: { status: 'done', previous: undefined } };
  return { ai: { status: 'error', error: STOPPED_EARLY } };
}

/**
 * Finishes answers marked "streaming" that nothing is writing any more, for example
 * after undo or redo. A rewrite that never got any text gets its old text back.
 */
export function settleAnswers(doc, isRunning) {
  let next = doc;
  for (const section of doc?.sections ?? []) {
    for (const block of section.blocks) {
      if (block.ai?.status === 'streaming' && !isRunning(block.id)) next = updateBlock(next, block.id, settled(block));
    }
  }
  return next;
}

/**
 * @param {{store: object, getSettings: () => object, onChange?: () => void, fetchImpl?: Function,
 *   now?: () => number}} deps
 */
export function createAiRunner({
  store, getSettings, onChange = () => {}, fetchImpl, now = Date.now, onModelMissing = async () => null,
}) {
  const running = new Map(); // blockId -> AbortController

  /** Writes into an answer only while it is still being written: undo or delete win. */
  function patch(blockId, changes) {
    if (!isStreaming(store.doc, blockId)) return false;
    store.set(updateBlock(store.doc, blockId, changes), { history: false });
    return true;
  }

  function check(doc, command, sectionIndex, index) {
    const result = resolveTarget(doc, command, sectionIndex, index);
    if (result.replaceId && running.has(result.replaceId)) return { error: STILL_WRITING };
    return result;
  }

  function insertBlocks(doc, command, position, ai, settings) {
    const { sectionIndex, index, gapBefore } = position;
    const section = doc.sections[sectionIndex];
    const style = blockStyle(doc, sectionIndex, index, settings, { gapBefore });
    if (command.name !== 'q') {
      const block = createTextBlock(section, { source: 'ai', style, ai });
      return { doc: insertBlock(doc, sectionIndex, index, block), blockId: block.id };
    }
    const question = createTextBlock(section, { text: command.prompt, source: 'user', style: { ...style, bold: true } });
    const answer = createTextBlock(section, { source: 'ai', style: { ...style, gapBefore: ANSWER_GAP }, ai });
    const withQuestion = insertBlock(doc, sectionIndex, index, question);
    return { doc: insertBlock(withQuestion, sectionIndex, index + 1, answer), blockId: answer.id };
  }

  function finish(blockId, text, failure) {
    if (!isStreaming(store.doc, blockId)) return; // deleted or undone while the AI was writing
    const { previous } = findBlock(store.doc, blockId).block.ai;
    const stopped = failure?.name === 'AbortError';
    const error = failure && !stopped ? failure.message || 'The AI request failed.' : undefined;
    const status = error ? 'error' : 'done';
    if (!text && previous !== undefined) {
      patch(blockId, { text: previous, ai: { status, error, previous: undefined } }); // put the old text back
    } else if (!text && stopped) {
      store.set(removeBlock(store.doc, blockId), { history: false });
    } else if (!text && !error) {
      patch(blockId, { ai: { status: 'error', error: 'The AI sent back an empty answer. Try again.', previous: undefined } });
    } else {
      patch(blockId, { text, ai: { status, error, previous: undefined } });
    }
  }

  async function stream(blockId, request) {
    const controller = new AbortController();
    running.set(blockId, controller);
    onChange();
    const { apiKey } = getSettings();
    let { model } = getSettings();
    let text = '';
    let timer = null;
    let failure = null;
    const flush = () => {
      timer = null;
      if (!patch(blockId, { text: normalizeOutput(request.command, text) })) controller.abort();
    };
    const messages = buildMessages(request);
    // A model Groq no longer offers: switch once to one the key can use, and ask again.
    for (let tries = 0; tries < 2; tries += 1) {
      failure = null;
      try {
        for await (const piece of streamChat({ apiKey, model, messages, signal: controller.signal, fetchImpl })) {
          text += piece;
          timer ??= setTimeout(flush, FLUSH_MS);
        }
      } catch (error) {
        failure = error;
      }
      if (failure?.code !== 'model' || text || tries > 0 || controller.signal.aborted) break;
      const next = await onModelMissing(model).catch(() => null);
      if (!next || next === model) break;
      model = next;
      patch(blockId, { ai: { model } });
    }
    clearTimeout(timer);
    try {
      finish(blockId, normalizeOutput(request.command, text), failure);
    } finally {
      running.delete(blockId);
      onChange();
    }
  }

  /**
   * Starts a command. `doc` is the document to start from (with the command line already
   * removed) and `base` the document an undo goes back to.
   * @returns {{blockId?: string, error?: string}}
   */
  function start({ command, doc, base = null, sectionIndex, index, gapBefore = 8 }) {
    const settings = getSettings();
    const { target, replaceId, error } = check(doc, command, sectionIndex, index);
    if (error) return { error };
    const context = requestContext(doc, command.name, sectionIndex, index, {});
    const ai = { command: command.name, prompt: command.prompt, target, status: 'streaming', model: settings.model, at: now() };
    let next;
    let blockId;
    if (replaceId) {
      const old = findBlock(doc, replaceId).block;
      next = updateBlock(doc, replaceId, { text: '', source: 'ai', ai: { ...ai, error: undefined, previous: old.text } });
      blockId = replaceId;
    } else {
      ({ doc: next, blockId } = insertBlocks(doc, command, { sectionIndex, index, gapBefore }, ai, settings));
    }
    store.set(next, { history: true, base });
    stream(blockId, { command: command.name, prompt: command.prompt, target, ...context });
    return { blockId };
  }

  /**
   * Has the AI rewrite a program (`target`, from codeTargetAt) as `request` says. The new
   * version streams in where the program was; if the AI fails, the program comes back as
   * a code block. `doc` is the document to start from, `base` what an undo goes back to.
   * @returns {{blockId?: string, error?: string}}
   */
  function change({ doc, base = null, target, request, gapBefore = ANSWER_GAP }) {
    if (target.ids.some((id) => running.has(id))) return { error: STILL_WRITING };
    const settings = getSettings();
    const ai = {
      command: 'change', prompt: request, target: target.code, status: 'streaming', model: settings.model, at: now(),
      error: undefined, previous: fenced(target.code),
    };
    const position = findBlock(doc, target.ids[0]);
    const style = blockStyle(doc, position.sectionIndex, position.blockIndex, settings, { size: target.size, gapBefore });
    const { doc: next, blockId } = replaceProgram(doc, target, { text: '', source: 'ai', ai }, style);
    store.set(next, { history: true, base });
    const found = findBlock(next, blockId);
    const context = requestContext(next, 'change', found.sectionIndex, found.blockIndex, {});
    stream(blockId, { command: 'change', prompt: request, target: target.code, ...context });
    return { blockId };
  }

  /**
   * Asks again for an AI block; if that fails, the current text comes back. The answer
   * keeps its place in the conversation: it remembers only what was asked before it.
   */
  function regenerate(blockId) {
    if (running.has(blockId)) return null;
    const found = findBlock(store.doc, blockId);
    const ai = found?.block.ai;
    if (!ai?.command) return null;
    const { model } = getSettings();
    const previous = found.block.text || undefined;
    store.set(updateBlock(store.doc, blockId, { text: '', ai: { status: 'streaming', error: undefined, model, previous } }));
    const memory = { exclude: blockId, before: Number(ai.at) || Infinity };
    const context = requestContext(store.doc, ai.command, found.sectionIndex, found.blockIndex, memory);
    stream(blockId, { command: ai.command, prompt: ai.prompt, target: ai.target, ...context });
    return blockId;
  }

  return {
    start,
    change,
    regenerate,
    /** Error text when the command can't run at that position, else null. */
    check: (doc, command, sectionIndex, index) => check(doc, command, sectionIndex, index).error ?? null,
    stop: (blockId) => running.get(blockId)?.abort(),
    stopAll: () => running.forEach((controller) => controller.abort()),
    /** Stops answers whose block was undone, deleted or replaced. */
    stopOrphans: () => running.forEach((controller, blockId) => {
      if (!isStreaming(store.doc, blockId)) controller.abort();
    }),
    isRunning: (blockId) => running.has(blockId),
    runningIds: () => [...running.keys()],
    count: () => running.size,
  };
}
