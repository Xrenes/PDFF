// Flow layout: turns each section's block list into pages.
// Blocks stack top to bottom. When a page is full, the rest of that section
// continues on a generated continuation page, so later pages never move.
// The editor and the PDF export both draw from this output.
import { parseSegments } from './segments.js';
import { wrapText } from './wrap.js';
import { blockChanges } from './diff.js';

export const LINE_HEIGHT = 1.3;
export const CODE_PAD = 4;
const BLANK_LINE = 0.6;
const SEGMENT_GAP = 3;
const MIN_GAP_AFTER_TEXT = 4;
const CONTINUATION_TOP = 72;
const EPS = 0.01;
// The line marking where code was taken out of a changed program.
const REMOVED_MARK_H = 1.5;

/** Font id such as "sans", "serif-bold", "mono-bolditalic". */
export function fontKey(family, bold = false, italic = false) {
  const style = `${bold ? 'bold' : ''}${italic ? 'italic' : ''}`;
  return style ? `${family}-${style}` : family;
}

/**
 * @param {object} doc PDFF document
 * @param {{width: Function, sanitize: Function}} metrics font metrics
 * @param {{rawBlockId?: string|null}} options rawBlockId: block shown as plain lines (being edited)
 * @returns {object[]} pages with positioned items
 */
export function layoutDocument(doc, metrics, options = {}) {
  const pages = [];
  doc.sections.forEach((section, sectionIndex) => {
    layoutSection(section, sectionIndex, metrics, options).forEach((page) => {
      pages.push({ ...page, index: pages.length });
    });
  });
  return pages;
}

function layoutSection(section, sectionIndex, metrics, options) {
  const ctx = { section, sectionIndex, metrics, options, pages: [], page: null, y: 0, fresh: true, last: null };
  startPage(ctx);
  for (const block of section.blocks) {
    if (block.type === 'band') placeBand(ctx, block);
    else if (block.type === 'text') placeText(ctx, block);
  }
  return ctx.pages;
}

function startPage(ctx) {
  const { section } = ctx;
  const n = ctx.pages.length;
  ctx.page = {
    key: `${section.id}:${n}`,
    sectionId: section.id,
    sectionIndex: ctx.sectionIndex,
    pageInSection: n,
    width: section.width,
    height: section.height,
    items: [],
  };
  ctx.pages.push(ctx.page);
  ctx.y = n === 0 ? section.flowTop : Math.min(section.flowTop, CONTINUATION_TOP);
  ctx.fresh = true;
}

/** Starts a new page if `height` (plus gap) does not fit. Returns the gap to use. */
function ensureSpace(ctx, gap, height) {
  if (ctx.fresh) return 0;
  if (ctx.y + gap + height <= ctx.section.flowBottom + EPS) return gap;
  startPage(ctx);
  return 0;
}

function take(ctx, gap, height) {
  const top = ctx.y + gap;
  ctx.y = top + height;
  ctx.fresh = false;
  return top;
}

function emit(ctx, item) {
  ctx.page.items.push(item);
}

function bandItem(ctx, block, top) {
  return {
    kind: 'band',
    blockId: block.id,
    x: 0,
    y: top,
    w: ctx.section.width,
    h: block.crop.h,
    origPage: block.origPage,
    cropY: block.crop.y,
  };
}

function placeBand(ctx, block) {
  if (block.pinned) {
    ctx.pages[0].items.push(bandItem(ctx, block, block.crop.y));
    return;
  }
  const base = block.gapBefore ?? 0;
  const wanted = ctx.last === 'text' ? Math.max(base, MIN_GAP_AFTER_TEXT) : base;
  const gap = ensureSpace(ctx, wanted, block.crop.h);
  emit(ctx, bandItem(ctx, block, take(ctx, gap, block.crop.h)));
  ctx.last = 'band';
}

function placeText(ctx, block) {
  const style = block.style;
  const raw = ctx.options.rawBlockId === block.id;
  const segments = parseSegments(block.text, { raw });
  const status = block.ai?.status;
  // A changed program shows what changed, once the AI has finished writing it.
  const changes = raw || status === 'streaming' ? null : blockChanges(block);
  let codeLine = 0; // where the next code segment starts in the block's code (see codeOf)
  let gap = style.gapBefore ?? 0;
  let prev = null;
  for (const seg of segments) {
    if (seg.type === 'gap') {
      gap += style.size * BLANK_LINE;
    } else {
      const switching = prev && (prev === 'code' || seg.type === 'code') && prev !== seg.type;
      const segGap = gap + (switching ? SEGMENT_GAP : 0);
      if (seg.type === 'code') {
        placeCode(ctx, block, seg, segGap, changes, codeLine);
        codeLine += seg.lines.length + 1;
      } else {
        placeTextSegment(ctx, block, seg, segGap);
      }
      prev = seg.type;
      gap = 0;
    }
  }
  if (!prev && status !== 'error') placeNote(ctx, block, gap, status === 'streaming' ? 'pending' : 'empty', '');
  if (status === 'error') placeNote(ctx, block, prev ? 2 : gap, 'error', block.ai.error || 'The AI request failed.');
  ctx.last = 'text';
}

function placeTextSegment(ctx, block, seg, gap) {
  const st = block.style;
  const heading = seg.kind === 'heading';
  const size = heading ? Math.round(st.size * 120) / 100 : st.size;
  const bold = Boolean(st.bold || heading);
  const italic = Boolean(st.italic);
  const font = fontKey(st.family, bold, italic);
  const measure = (s) => ctx.metrics.width(s, font, size);
  const marker = seg.marker ? `${ctx.metrics.sanitize(seg.marker)} ` : '';
  const indent = marker ? measure(marker) : 0;
  const text = ctx.metrics.sanitize(seg.text);
  const lines = wrapText(text, st.w - indent, measure, { preserve: seg.kind === 'raw' });
  const lh = size * LINE_HEIGHT;
  lines.forEach((line, i) => {
    const top = take(ctx, ensureSpace(ctx, i === 0 ? gap : 0, lh), lh);
    const first = i === 0;
    emit(ctx, {
      kind: 'line',
      blockId: block.id,
      x: first ? st.x : st.x + indent,
      y: top,
      w: first ? st.w : st.w - indent,
      h: lh,
      text: first ? marker + line : line,
      font,
      family: st.family,
      bold,
      italic,
      size,
      color: st.color,
      code: false,
      ai: block.source === 'ai',
    });
  });
}

/** What a line of a changed program shows when pointed at: what it was, and what was taken out above it. */
function changeTitle(mark, removed) {
  const parts = [];
  if (mark?.kind === 'changed') parts.push(`Changed. It was:\n${mark.was}`);
  if (mark?.kind === 'added') parts.push('New line');
  if (removed) parts.push(`Taken out above this line:\n${removed.join('\n')}`);
  return parts.join('\n\n');
}

function removedMark(ctx, block, y, removed) {
  emit(ctx, {
    kind: 'mark', change: 'removed', blockId: block.id, x: block.style.x, y: y - REMOVED_MARK_H / 2,
    w: block.style.w, h: REMOVED_MARK_H, title: `Taken out here:\n${removed.join('\n')}`,
  });
}

/**
 * `changes` (from blockChanges) marks the lines of a changed program that differ from the
 * original; `firstLine` is where this segment starts in the block's code.
 */
function placeCode(ctx, block, seg, gap, changes = null, firstLine = 0) {
  const st = block.style;
  const size = Math.max(7, st.size - 1);
  const font = fontKey('mono');
  const measure = (s) => ctx.metrics.width(s, font, size);
  const innerW = st.w - 2 * CODE_PAD;
  const wrapped = seg.lines.flatMap((l, i) => wrapText(ctx.metrics.sanitize(l), innerW, measure, { preserve: true })
    .map((text) => ({ text, line: firstLine + i })));
  const rows = wrapped.length ? wrapped : [{ text: '', line: firstLine }];
  const lh = size * LINE_HEIGHT;
  let run = null;
  rows.forEach(({ text, line }, i) => {
    const last = i === rows.length - 1;
    let gapNow = ensureSpace(ctx, i === 0 ? gap : 0, lh + CODE_PAD * (last ? 2 : 1));
    if (!run || run.page !== ctx.page) {
      if (run) closeCodeRun(block, run);
      run = { page: ctx.page, top: take(ctx, gapNow, CODE_PAD), bottom: 0 };
      gapNow = 0;
    }
    const top = take(ctx, gapNow, lh);
    run.bottom = top + lh;
    const startsLine = i === 0 || rows[i - 1].line !== line;
    const mark = changes?.lines.get(line);
    const removed = startsLine ? changes?.removed.get(line) : null;
    if (mark) emit(ctx, { kind: 'mark', change: mark.kind, blockId: block.id, x: st.x, y: top, w: st.w, h: lh });
    if (removed) removedMark(ctx, block, top, removed);
    const title = mark || removed ? changeTitle(mark, removed) : '';
    emit(ctx, {
      kind: 'line', blockId: block.id, x: st.x + CODE_PAD, y: top, w: innerW, h: lh,
      text, font, family: 'mono', bold: false, italic: false, size, color: st.color, code: true, ai: block.source === 'ai',
      ...(title ? { title } : {}),
    });
  });
  const removedAtEnd = changes?.removed.get(firstLine + seg.lines.length);
  if (removedAtEnd) removedMark(ctx, block, run.bottom, removedAtEnd);
  run.bottom = take(ctx, 0, CODE_PAD) + CODE_PAD;
  closeCodeRun(block, run);
}

function closeCodeRun(block, run) {
  run.page.items.push({
    kind: 'codebg', blockId: block.id, x: block.style.x, y: run.top, w: block.style.w, h: run.bottom - run.top, ai: block.source === 'ai',
  });
}

function placeNote(ctx, block, gap, kind, text) {
  const st = block.style;
  const lh = st.size * LINE_HEIGHT;
  const top = take(ctx, ensureSpace(ctx, gap, lh), lh);
  emit(ctx, {
    kind, blockId: block.id, x: st.x, y: top, w: st.w, h: lh, text,
    font: fontKey(st.family), family: st.family, bold: false, italic: kind === 'pending', size: st.size, color: st.color,
    ai: block.source === 'ai',
  });
}

/** Vertical extent of every flow block on one page, in block order. */
export function blockSpans(doc, page) {
  const section = doc.sections[page.sectionIndex];
  const order = new Map(section.blocks.map((b, i) => [b.id, i]));
  const spans = new Map();
  for (const item of page.items) {
    const index = order.get(item.blockId);
    if (index === undefined || section.blocks[index].pinned) continue;
    const span = spans.get(item.blockId);
    spans.set(item.blockId, span
      ? { index, top: Math.min(span.top, item.y), bottom: Math.max(span.bottom, item.y + item.h) }
      : { index, top: item.y, bottom: item.y + item.h });
  }
  return [...spans.values()].sort((a, b) => a.index - b.index);
}

/**
 * Where a click at height y (points) on a page should insert a new block:
 * before the first block whose middle is below the click, else after the last.
 */
export function insertionPoint(doc, page, y) {
  const section = doc.sections[page.sectionIndex];
  const spans = blockSpans(doc, page);
  if (!spans.length) {
    const footer = section.blocks.findIndex((b) => b.pinned === 'footer');
    return { sectionIndex: page.sectionIndex, index: footer === -1 ? section.blocks.length : footer };
  }
  const hit = spans.find((s) => y < (s.top + s.bottom) / 2);
  return { sectionIndex: page.sectionIndex, index: hit ? hit.index : spans[spans.length - 1].index + 1 };
}
