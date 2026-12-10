// Compares two versions of a program line by line, to show where it changed.
// Lines are compared by their code alone: spacing and comments are ignored, so
// re-indenting a line or rewording a comment does not count as a change.
import { codeOf } from './segments.js';

// Past this many table cells, the lines between the common start and end all count as changed.
const MAX_CELLS = 4000000;
const WORD = /^[A-Za-z0-9_]+/;
const MAIN = /\bmain\s*\(/;

/**
 * Each line reduced to its code: tokens joined by single spaces, without comments.
 * A blank or comment-only line gives ''. Block comments may run over several lines.
 */
export function codeKeys(lines) {
  let inComment = false;
  return lines.map((line) => {
    const tokens = [];
    let i = 0;
    while (i < line.length) {
      if (inComment) {
        const end = line.indexOf('*/', i);
        inComment = end === -1;
        i = end === -1 ? line.length : end + 2;
      } else if (line.startsWith('//', i)) {
        break;
      } else if (line.startsWith('/*', i)) {
        inComment = true;
        i += 2;
      } else if (/\s/.test(line[i])) {
        i += 1;
      } else if (line[i] === '"' || line[i] === "'") {
        let j = i + 1;
        while (j < line.length && line[j] !== line[i]) j += line[j] === '\\' ? 2 : 1;
        tokens.push(line.slice(i, j + 1));
        i = j + 1;
      } else {
        const word = WORD.exec(line.slice(i))?.[0] ?? line[i];
        tokens.push(word);
        i += word.length;
      }
    }
    return tokens.join(' ');
  });
}

/** Matching positions of the longest common subsequence of a and b: [[i, j], ...] in order. */
function commonLines(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const pairs = [];
  for (let k = 0; k < start; k += 1) pairs.push([k, k]);
  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && (n + 1) * (m + 1) <= MAX_CELLS) {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        table[i * width + j] = a[start + i] === b[start + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        pairs.push([start + i, start + j]);
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }
  for (let k = 0; k < a.length - endA; k += 1) pairs.push([endA + k, endB + k]);
  return pairs;
}

/**
 * Where `after` differs from `before`, both given line by line.
 * @returns {{lines: Map<number, {kind: 'changed'|'added', was?: string}>,
 *   removed: Map<number, string[]>, changedCount: number, removedCount: number}}
 *   lines: lines of `after` that are new ('changed' when they took the place of an old
 *   line, which `was` holds); removed: old lines taken out, by the index of the line of
 *   `after` they were above (after.length when they were at the end)
 */
export function diffLines(before, after) {
  const keysA = codeKeys(before);
  const keysB = codeKeys(after);
  const sigA = keysA.flatMap((key, i) => (key ? [i] : []));
  const sigB = keysB.flatMap((key, i) => (key ? [i] : []));
  const pairs = commonLines(sigA.map((i) => keysA[i]), sigB.map((i) => keysB[i]));
  const lines = new Map();
  const removed = new Map();
  let changedCount = 0;
  let removedCount = 0;
  let prevA = 0;
  let prevB = 0;
  for (const [ia, ib] of [...pairs, [sigA.length, sigB.length]]) {
    const gone = sigA.slice(prevA, ia).map((i) => before[i]);
    const added = sigB.slice(prevB, ib);
    added.forEach((line, k) => {
      lines.set(line, k < gone.length ? { kind: 'changed', was: gone[k].trim() } : { kind: 'added' });
    });
    changedCount += added.length;
    if (gone.length > added.length) {
      const lastB = added.length ? added[added.length - 1] : (prevB > 0 ? sigB[prevB - 1] : -1);
      removed.set(lastB + 1, gone.slice(added.length).map((line) => line.trim()));
      removedCount += gone.length - added.length;
    }
    prevA = ia + 1;
    prevB = ib + 1;
  }
  return { lines, removed, changedCount, removedCount };
}

/** "3 lines changed, 1 removed": what a diff found, for a message. */
export function changeSummary({ changedCount, removedCount }) {
  const parts = [];
  if (changedCount) parts.push(`${changedCount} line${changedCount === 1 ? '' : 's'} changed`);
  if (removedCount) parts.push(`${removedCount} line${removedCount === 1 ? '' : 's'} removed`);
  return parts.join(', ') || 'no code changed';
}

const changes = new WeakMap(); // text block -> its diff against the program it was changed from

/** How a block's code differs from the program it was changed from; null if it was not changed. */
export function blockChanges(block) {
  if (typeof block?.changedFrom !== 'string') return null;
  if (!changes.has(block)) {
    changes.set(block, diffLines(codeOf(block.changedFrom).split('\n'), codeOf(block.text).split('\n')));
  }
  return changes.get(block);
}

/** The text with blank lines taken off its start and end; indentation stays. */
function withoutBlankEdges(text) {
  return String(text ?? '').replace(/^(\s*\n)+/, '').replace(/\s+$/, '');
}

/**
 * The program in `text` when it is a whole new version of `original`, as when the
 * teacher's code is pasted in; null when it is a request for the AI to carry out.
 * A new version is code (three lines or more) and, like the original, a whole program
 * with main(), or else about as long as the original.
 */
export function pastedVersion(text, original) {
  const code = text.includes('```') ? codeOf(text) : withoutBlankEdges(text);
  const lines = code.split('\n').filter((line) => line.trim());
  if (lines.length < 3 || lines.filter((line) => /[;{}()#=]/.test(line)).length < lines.length / 2) return null;
  if (MAIN.test(original)) return MAIN.test(code) ? code : null;
  const size = (program) => codeKeys(program.split('\n')).filter(Boolean).length;
  return size(code) >= size(original) * 0.6 ? code : null;
}
