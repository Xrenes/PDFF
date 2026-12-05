// PDFF document model: plain JSON objects that are never mutated.
// Every change returns a new document, which also makes undo/redo trivial.

export const FORMAT = 'pdff';
export const VERSION = 1;
export const A4 = Object.freeze({ width: 595.28, height: 841.89 });
export const DEFAULT_MARGIN = 72;

let idCounter = 0;

/** Returns a short unique id such as "t lq3k2a1x9f". */
export function newId(prefix = 'b') {
  idCounter += 1;
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${rand}`;
}

/** A blank page (A4 by default) with standard 1-inch margins. */
export function createSection({ width = A4.width, height = A4.height } = {}) {
  return {
    id: newId('s'),
    origPage: null,
    width,
    height,
    rotation: 0,
    flowTop: DEFAULT_MARGIN,
    flowBottom: height - DEFAULT_MARGIN,
    contentLeft: DEFAULT_MARGIN,
    contentWidth: width - 2 * DEFAULT_MARGIN,
    blocks: [],
  };
}

export function createDoc({ title = 'Untitled', source = null, sections = null } = {}) {
  const now = new Date().toISOString();
  return {
    format: FORMAT,
    version: VERSION,
    meta: { title, source, created: now, modified: now },
    sections: sections ?? [createSection()],
  };
}

/** A flowing text block placed in the section's text column. */
export function createTextBlock(section, { text = '', source = 'user', style = {}, ai = null, draft = false } = {}) {
  return {
    id: newId('t'),
    type: 'text',
    text,
    source,
    style: {
      family: 'sans',
      size: 11,
      bold: false,
      italic: false,
      color: '#000000',
      x: section.contentLeft,
      w: section.contentWidth,
      gapBefore: 8,
      ...style,
    },
    ...(ai ? { ai } : {}),
    ...(draft ? { draft: true } : {}),
  };
}

/** Finds a block anywhere in the document. */
export function findBlock(doc, blockId) {
  for (let s = 0; s < doc.sections.length; s += 1) {
    const b = doc.sections[s].blocks.findIndex((blk) => blk.id === blockId);
    if (b !== -1) return { sectionIndex: s, blockIndex: b, block: doc.sections[s].blocks[b] };
  }
  return null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function withSection(doc, sectionIndex, fn) {
  return { ...doc, sections: doc.sections.map((s, i) => (i === sectionIndex ? fn(s) : s)) };
}

function mergeBlock(block, patch) {
  return {
    ...block,
    ...patch,
    ...(patch.style ? { style: { ...block.style, ...patch.style } } : {}),
    ...(patch.ai ? { ai: { ...block.ai, ...patch.ai } } : {}),
  };
}

export function insertBlock(doc, sectionIndex, index, block) {
  return withSection(doc, sectionIndex, (s) => {
    const at = clamp(index, 0, s.blocks.length);
    return { ...s, blocks: [...s.blocks.slice(0, at), block, ...s.blocks.slice(at)] };
  });
}

/** Shallow-merges patch into a block; `style` and `ai` are merged one level deeper. */
export function updateBlock(doc, blockId, patch) {
  const found = findBlock(doc, blockId);
  if (!found) return doc;
  return withSection(doc, found.sectionIndex, (s) => ({
    ...s,
    blocks: s.blocks.map((b) => (b.id === blockId ? mergeBlock(b, patch) : b)),
  }));
}

export function replaceBlock(doc, blockId, blocks) {
  const found = findBlock(doc, blockId);
  if (!found) return doc;
  return withSection(doc, found.sectionIndex, (s) => ({
    ...s,
    blocks: [...s.blocks.slice(0, found.blockIndex), ...blocks, ...s.blocks.slice(found.blockIndex + 1)],
  }));
}

export function removeBlock(doc, blockId) {
  return replaceBlock(doc, blockId, []);
}

export function insertSection(doc, index, section) {
  const at = clamp(index, 0, doc.sections.length);
  return { ...doc, sections: [...doc.sections.slice(0, at), section, ...doc.sections.slice(at)] };
}

/** Removes a page. The last page is replaced by a blank one instead. */
export function removeSection(doc, sectionIndex) {
  if (doc.sections.length <= 1) {
    const only = doc.sections[0];
    return { ...doc, sections: [createSection({ width: only.width, height: only.height })] };
  }
  return { ...doc, sections: doc.sections.filter((_, i) => i !== sectionIndex) };
}

/**
 * Removes one line from a text block (the line holding a /command) and splits
 * the block around it. Returns where the AI output should be inserted.
 */
export function splitBlockAtLine(doc, blockId, lineIndex) {
  const found = findBlock(doc, blockId);
  if (!found || found.block.type !== 'text') return null;
  const { block, sectionIndex, blockIndex } = found;
  const lines = block.text.split('\n');
  const beforeText = lines.slice(0, lineIndex).join('\n').replace(/\s+$/, '');
  const afterText = lines.slice(lineIndex + 1).join('\n').replace(/^(\s*\n)+/, '');
  const before = beforeText.trim() ? [{ ...block, text: beforeText, draft: false }] : [];
  const after = afterText.trim()
    ? [{ ...block, id: newId('t'), text: afterText, draft: false, style: { ...block.style, gapBefore: 4 } }]
    : [];
  return {
    doc: replaceBlock(doc, blockId, [...before, ...after]),
    sectionIndex,
    index: blockIndex + before.length,
    gapBefore: before.length ? 6 : block.style.gapBefore,
  };
}
