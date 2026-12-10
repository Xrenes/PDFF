// The AI's memory of one document: the programs it wrote for it so far, oldest first.
// Each code answer keeps the request that produced it, so the memory lives inside the
// document itself: it is saved with the .pdff, follows undo and redo, forgets an answer
// that is deleted, and a new document starts with none.

export const MEMORY_TURNS = 4;
// Answers that are programs: code written for a request, and programs changed on request.
const PROGRAM_COMMANDS = new Set(['code', 'change']);
export const MEMORY_CHARS = 12000;

/**
 * Earlier code requests and answers, for follow-ups such as "now make it round robin".
 * Only finished answers count. The newest ones are kept, up to `turns` answers and about
 * `chars` characters; the newest answer is always kept, however long it is.
 * @param {object} doc
 * @param {{exclude?: string|null, before?: number, turns?: number, chars?: number}} [options]
 *   exclude: the answer being written; before: only answers asked before this time (ms)
 * @returns {{id: string, prompt: string, code: string}[]} oldest first
 */
export function codeHistory(doc, { exclude = null, before = Infinity, turns = MEMORY_TURNS, chars = MEMORY_CHARS } = {}) {
  const since = Number(doc?.meta?.memoryFrom) || 0;
  const answers = [];
  for (const section of doc?.sections ?? []) {
    for (const block of section.blocks) {
      const { ai } = block;
      if (block.type !== 'text' || block.id === exclude || !PROGRAM_COMMANDS.has(ai?.command) || ai.status !== 'done') continue;
      const at = Number(ai.at) || 0;
      const prompt = String(ai.prompt ?? '').trim();
      const code = String(block.text ?? '').trim();
      const forgotten = since > 0 && at <= since;
      if (prompt && code && at < before && !forgotten) answers.push({ id: block.id, at, order: answers.length, prompt, code });
    }
  }
  answers.sort((a, b) => a.at - b.at || a.order - b.order);
  const kept = [];
  let used = 0;
  for (let i = answers.length - 1; i >= 0 && kept.length < turns; i -= 1) {
    const { id, prompt, code } = answers[i];
    used += prompt.length + code.length;
    if (kept.length && used > chars) break;
    kept.unshift({ id, prompt, code });
  }
  return kept;
}

/** The same document, with the AI's memory of its earlier programs cleared from `now` on. */
export function forgetMemory(doc, now = Date.now()) {
  return { ...doc, meta: { ...doc.meta, memoryFrom: now } };
}
