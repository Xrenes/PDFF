// Programs on the page: code listings printed in the original PDF, and code blocks.
// PDFF reads a listing's program back out of its text pieces (without the line numbers,
// with its indentation), finds every slice of it when it runs over several pages, and
// swaps the slices for one code block when the program changes.
import { itemsToLines } from './textify.js';
import { codeOf, parseSegments } from './segments.js';
import { findBlock, insertBlock, removeBlock, removeSection } from './doc.js';

const MONO_SHARE = 0.8;
const LOOKS_LIKE_C = /[;{}]|#\s*(include|define)\b/;
const NUMBER = /^\d{1,5}$/;
const MAX_BLANK_LINES = 3;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

/**
 * The line numbers printed left of the code, one per line (null where a line has none),
 * or null when the slice has no line numbers: a column of numbers, right-aligned and
 * counting up by one, each standing apart from the code that follows it.
 */
function lineNumbers(lines) {
  const found = lines.map(({ items: [first, next] }) => {
    if (!NUMBER.test(first.s.trim())) return null;
    if (next && next.x - (first.x + first.w) < first.size * 0.3) return null;
    return { value: Number(first.s), right: first.x + first.w };
  });
  const numbers = found.filter(Boolean);
  if (numbers.length < 2 || numbers.length < lines.length * 0.6) return null;
  const right = median(numbers.map((n) => n.right));
  const inColumn = (n) => Math.abs(n.right - right) <= 1.5;
  const steps = numbers.slice(1).filter((n, i) => n.value === numbers[i].value + 1).length;
  if (numbers.filter(inColumn).length < numbers.length * 0.9 || steps < (numbers.length - 1) * 0.8) return null;
  return found.map((n) => (n && inColumn(n) ? n.value : null));
}

/** One slice of a listing: its rows (line number and code pieces) and its type size. */
function readSlice(items) {
  const lines = itemsToLines(items.filter((i) => i.s?.trim()));
  const pieces = lines.flatMap((l) => l.items);
  const mono = pieces.filter((i) => i.family === 'mono');
  const numbers = lineNumbers(lines);
  const rows = lines.map((line, k) => {
    const number = numbers?.[k] ?? null;
    return { y: line.y, number, pieces: number === null ? line.items : line.items.slice(1) };
  });
  const code = rows.flatMap((r) => r.pieces);
  const chars = (list) => list.reduce((n, i) => n + i.s.length, 0);
  const sized = mono.filter((i) => i.s.length >= 2);
  return {
    rows,
    numbered: Boolean(numbers),
    first: rows.find((r) => r.number !== null)?.number ?? null,
    last: rows.findLast((r) => r.number !== null)?.number ?? null,
    monoShare: chars(code) ? chars(code.filter((i) => i.family === 'mono')) / chars(code) : 0,
    charW: median(sized.map((i) => i.w / i.s.length)) || median(mono.map((i) => i.w / i.s.length)) || 5,
    size: median(mono.map((i) => i.size)) || median(pieces.map((i) => i.size)) || 10,
  };
}

const slices = new WeakMap(); // band -> its slice

function sliceOf(band) {
  if (!slices.has(band)) slices.set(band, readSlice(band.items ?? []));
  return slices.get(band);
}

/** One row of code: each piece set at its column, so indentation and alignment come back. */
function rowText(pieces, left, charW) {
  let text = '';
  let end = left;
  for (const piece of pieces) {
    const column = Math.max(0, Math.round((piece.x - left) / charW));
    if (column > text.length) text += ' '.repeat(column - text.length);
    else if (text && !/\s$/.test(text) && piece.x - end > charW * 0.3) text += ' ';
    text += piece.s;
    end = piece.x + piece.w;
  }
  return text.replace(/\s+$/, '');
}

/**
 * The distance between the baselines of two lines next to each other: the closest rows
 * (rows closer than the type size are pieces of one line), and at most a loose 1.4 lines.
 */
function rowPitch(rows, size) {
  const gaps = rows.slice(1).map((row, k) => row.y - rows[k].y).filter((gap) => gap >= size * 0.8);
  return Math.min(size * 1.4, ...gaps);
}

/**
 * The program of a listing, line by line. A blank line shows as a row holding only its
 * line number; in a listing without numbers, a wider gap between rows means blank lines.
 */
export function listingLines(parts) {
  const pieces = parts.flatMap((s) => s.rows.flatMap((r) => r.pieces));
  if (!pieces.length) return [];
  const mono = pieces.filter((p) => p.family === 'mono');
  const left = Math.min(...(mono.length ? mono : pieces).map((p) => p.x));
  const charW = median(parts.map((s) => s.charW));
  const lines = [];
  for (const slice of parts) {
    const pitch = slice.numbered ? 0 : rowPitch(slice.rows, slice.size);
    slice.rows.forEach((row, k) => {
      const blanks = pitch > 0 && k > 0 ? Math.round((row.y - slice.rows[k - 1].y) / pitch) - 1 : 0;
      for (let n = 0; n < Math.min(blanks, MAX_BLANK_LINES); n += 1) lines.push('');
      lines.push(rowText(row.pieces, left, charW));
    });
  }
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

/** True when a slice of the original page is a program: mostly monospace, and it reads like C. */
export function isCodeBand(block) {
  if (block?.type !== 'band' || block.pinned || !block.items?.length) return false;
  const slice = sliceOf(block);
  if (slice.monoShare < MONO_SHARE) return false;
  return LOOKS_LIKE_C.test(slice.rows.map((r) => r.pieces.map((p) => p.s).join(' ')).join('\n'));
}

/**
 * True when a text block is a program (AI code, a changed listing, code typed in fences,
 * or a listing turned into text), and not prose with a little code in it.
 */
export function hasCode(block) {
  if (block?.type !== 'text' || !String(block.text ?? '').trim()) return false;
  if (typeof block.changedFrom === 'string' || ['code', 'change'].includes(block.ai?.command)) return true;
  const segments = parseSegments(block.text);
  if (segments.some((s) => s.type === 'code')) return segments.filter((s) => s.type === 'text').length <= 1;
  return block.style?.family === 'mono' && LOOKS_LIKE_C.test(block.text);
}

/** The flow block next to a position (step 1: after it, -1: before it), also across a page break. */
function neighbour(doc, sectionIndex, blockIndex, step) {
  let s = sectionIndex;
  let b = blockIndex + step;
  for (;;) {
    const { blocks } = doc.sections[s];
    while (b >= 0 && b < blocks.length && blocks[b].pinned) b += step;
    if (b >= 0 && b < blocks.length) return { sectionIndex: s, blockIndex: b, block: blocks[b] };
    s += step;
    if (s < 0 || s >= doc.sections.length) return null;
    b = step > 0 ? 0 : doc.sections[s].blocks.length - 1;
  }
}

/** True when the code slice `later` carries on the listing of `earlier`, the slice before it. */
function continues(earlier, later) {
  if (!isCodeBand(earlier) || !isCodeBand(later)) return false;
  const a = sliceOf(earlier);
  const b = sliceOf(later);
  if (a.numbered && b.numbered) return b.first === a.last + 1;
  return !a.numbered && !b.numbered;
}

/** The ids of the slices that carry on the listing from `start`, going one way (nearest first). */
function walk(doc, start, step) {
  const ids = [];
  let at = start;
  for (;;) {
    const next = neighbour(doc, at.sectionIndex, at.blockIndex, step);
    if (!next || !(step > 0 ? continues(at.block, next.block) : continues(next.block, at.block))) return ids;
    ids.push(next.block.id);
    at = next;
  }
}

/** The ids of every slice of the listing that the band at this position belongs to, in order. */
function listingIds(doc, sectionIndex, blockIndex) {
  const start = { sectionIndex, blockIndex, block: doc.sections[sectionIndex].blocks[blockIndex] };
  return [...walk(doc, start, -1).reverse(), start.block.id, ...walk(doc, start, 1)];
}

/**
 * The program to change when the user points at a block: a listing printed in the PDF (all
 * of its slices, over several pages if it runs on), or a text block holding a program.
 * `code` is the program now; `original` the one it was first changed from (the handout's).
 * `size` and `gapBefore` are for the code block that takes a listing's place.
 * @returns {{kind: 'listing'|'text', ids: string[], code: string, original: string,
 *   sectionIndex: number, index: number, size: number, gapBefore: number}|null}
 */
export function codeTargetAt(doc, blockId) {
  const found = doc && blockId ? findBlock(doc, blockId) : null;
  if (!found) return null;
  const { block, sectionIndex, blockIndex } = found;
  if (block.type === 'text') {
    const code = hasCode(block) ? codeOf(block.text) : '';
    if (!code.trim()) return null;
    return {
      kind: 'text',
      ids: [block.id],
      code,
      original: typeof block.changedFrom === 'string' ? block.changedFrom : code,
      sectionIndex,
      index: blockIndex,
      size: block.style.size,
      gapBefore: block.style.gapBefore ?? 0,
    };
  }
  if (!isCodeBand(block)) return null;
  const ids = listingIds(doc, sectionIndex, blockIndex);
  const parts = ids.map((id) => sliceOf(findBlock(doc, id).block));
  const code = listingLines(parts).join('\n');
  const first = findBlock(doc, ids[0]);
  return {
    kind: 'listing',
    ids,
    code,
    original: code,
    sectionIndex: first.sectionIndex,
    index: first.blockIndex,
    // The code font is one point smaller than the block's: this matches the printed listing.
    size: Math.max(4, Math.round((median(parts.map((s) => s.size)) + 1) * 2) / 2),
    gapBefore: first.block.gapBefore ?? 0,
  };
}

/**
 * The document with a listing's slices taken out and `block` put where the first one was.
 * A page left with nothing but its running header and footer goes too.
 */
export function replaceListing(doc, ids, block) {
  const first = findBlock(doc, ids[0]);
  if (!first) return doc;
  let next = insertBlock(doc, first.sectionIndex, first.blockIndex, block);
  const emptied = new Set();
  for (const id of ids) {
    const found = findBlock(next, id);
    if (found) {
      emptied.add(next.sections[found.sectionIndex].id);
      next = removeBlock(next, id);
    }
  }
  for (const sectionId of emptied) {
    const index = next.sections.findIndex((s) => s.id === sectionId);
    if (index !== -1 && next.sections[index].blocks.every((b) => b.pinned)) next = removeSection(next, index);
  }
  return next;
}
