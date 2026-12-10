// Collects document text around the cursor so the AI knows what the page is about.
import { bandToTextBlock } from './textify.js';

const PARAGRAPH_GAP = 8;
const MAX_PARAGRAPH_BLOCKS = 12;
const MIN_AUTO_SIZE = 8;
const MAX_AUTO_SIZE = 14;

function textOf(block) {
  return (block.text ?? '').trim();
}

function flatten(doc) {
  return doc.sections.flatMap((section, si) => section.blocks.map((block, bi) => ({ si, bi, block })));
}

/**
 * Text before and after an insertion point (section index + block index).
 * `skip` holds ids of blocks to leave out (programs the AI already has in its memory).
 * @returns {{before: string, after: string}}
 */
export function gatherContext(doc, sectionIndex, index, { before = 2500, after = 800, skip = null } = {}) {
  const all = flatten(doc).filter((e) => !skip?.has(e.block.id));
  const cut = all.findIndex((e) => e.si > sectionIndex || (e.si === sectionIndex && e.bi >= index));
  const split = cut === -1 ? all.length : cut;
  const beforeText = all.slice(0, split).map((e) => textOf(e.block)).filter(Boolean).join('\n');
  const afterText = all.slice(split).map((e) => textOf(e.block)).filter(Boolean).join('\n');
  return { before: beforeText.slice(-before), after: afterText.slice(0, after) };
}

/**
 * The paragraph right above the cursor (e.g. the question to explain).
 * Original page lines are grouped until a bigger vertical gap starts a paragraph.
 */
export function paragraphAbove(doc, sectionIndex, index, maxChars = 1500) {
  const blocks = doc.sections[sectionIndex]?.blocks ?? [];
  const picked = [];
  for (let i = Math.min(index, blocks.length) - 1; i >= 0 && picked.length < MAX_PARAGRAPH_BLOCKS; i -= 1) {
    const block = blocks[i];
    if (!block.pinned) {
      const text = textOf(block);
      if (text) picked.unshift(text);
      if (picked.join('\n').length >= maxChars) break;
      const startsParagraph = block.type !== 'band' || (block.gapBefore ?? 0) > PARAGRAPH_GAP;
      if (text && startsParagraph) break;
    }
  }
  return picked.join('\n').slice(-maxChars);
}

/**
 * The code right above the cursor, for /fix: the closest block with text (headers,
 * footers and pictures are skipped), when it is editable code. Null otherwise.
 */
export function findCodeAbove(doc, sectionIndex, index) {
  const blocks = doc.sections[sectionIndex]?.blocks ?? [];
  for (let i = Math.min(index, blocks.length) - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (block.pinned || !textOf(block)) continue;
    const isCode = block.type === 'text'
      && (block.text.includes('```') || ['code', 'fix', 'change'].includes(block.ai?.command));
    return isCode ? block : null;
  }
  return null;
}

function styleOf(block, section) {
  if (block.pinned) return null;
  if (block.type === 'text') return block.text.trim() ? block.style : null;
  if (block.type === 'band') return bandToTextBlock(block, section, () => 'probe')?.style ?? null;
  return null;
}

/**
 * Font family and size of the closest text above the cursor, so new text blends in.
 * Sizes are kept within a normal body-text range. Null when there is no text above.
 */
export function nearbyTextStyle(doc, sectionIndex, index) {
  const section = doc.sections[sectionIndex];
  const blocks = section?.blocks ?? [];
  for (let i = Math.min(index, blocks.length) - 1; i >= 0; i -= 1) {
    const style = styleOf(blocks[i], section);
    if (style) return { family: style.family, size: Math.min(MAX_AUTO_SIZE, Math.max(MIN_AUTO_SIZE, style.size)) };
  }
  return null;
}
