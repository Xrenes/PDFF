// The .pdff file: a zip archive (like .docx) holding
//   mimetype       "application/x-pdff" (stored first, uncompressed)
//   document.json  the document model (see doc.js)
//   original.pdf   the untouched source PDF, used to draw original page slices
import { FORMAT, VERSION, A4, DEFAULT_MARGIN, newId } from './doc.js';

export const MIMETYPE = 'application/x-pdff';
export const DOC_FILE = 'document.json';
export const ORIGINAL_FILE = 'original.pdf';

const FAMILIES = ['sans', 'serif', 'mono'];
const MB = 1024 * 1024;
// The PDF format's own limits on a page side, in points.
const MIN_PAGE_PT = 3;
const MAX_PAGE_PT = 14400;
const MAX_TITLE_CHARS = 300;

/**
 * The most a .pdff file may hold. Far above real documents, but they stop a crafted
 * file (a zip bomb, millions of pages) from freezing or crashing the tab.
 * pdfBytes and pages also bound the PDFs that PDFF converts, so every saved file reopens.
 */
export const LIMITS = Object.freeze({
  fileBytes: 640 * MB, // the .pdff file itself
  docBytes: 128 * MB, // document.json, once inflated
  pdfBytes: 512 * MB, // original.pdf, once inflated
  pages: 5000,
  blocksPerPage: 5000,
  textChars: 1000000, // per block
  itemsPerBand: 5000, // text pieces in one page slice
});

export class PdffError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PdffError';
  }
}

/** "512 MB", or "1 KB" for the small limits used in tests. */
export function sizeText(bytes) {
  return bytes >= MB ? `${Math.round(bytes / MB)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

function num(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function cleanBlock(block) {
  const { draft, ...rest } = block;
  if (rest.ai?.status === 'streaming') return { ...rest, ai: { ...rest.ai, status: 'done' } };
  return rest;
}

/** Drops editor-only state (empty drafts, "streaming" flags) before saving. */
export function cleanForSave(doc) {
  return {
    ...doc,
    meta: { ...doc.meta, modified: new Date().toISOString() },
    sections: doc.sections.map((s) => ({
      ...s,
      blocks: s.blocks.filter((b) => !(b.type === 'text' && !b.text.trim() && !b.ai)).map(cleanBlock),
    })),
  };
}

export async function packPdff(JSZip, doc, originalPdf) {
  const zip = new JSZip();
  zip.file('mimetype', MIMETYPE, { compression: 'STORE' });
  zip.file(DOC_FILE, JSON.stringify(cleanForSave(doc)));
  if (originalPdf) zip.file(ORIGINAL_FILE, originalPdf);
  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    mimeType: MIMETYPE,
  });
}

function joinChunks(chunks) {
  const out = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Inflates one zip entry, giving up as soon as it grows past maxBytes. */
function readEntry(entry, maxBytes, what) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const stream = entry.internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        total += chunk.length;
        if (total <= maxBytes) {
          chunks.push(chunk);
          return;
        }
        stream.pause();
        reject(new PdffError(`This .pdff file is too large to open: its ${what} is larger than ${sizeText(maxBytes)}.`));
      })
      .on('error', () => reject(new PdffError(`This .pdff file is damaged: its ${what} could not be read.`)))
      .on('end', () => resolve(joinChunks(chunks)))
      .resume();
  });
}

/**
 * Reads a .pdff file. `limits` defaults to LIMITS (tests pass smaller ones).
 * @returns {Promise<{doc: object, originalPdf: Uint8Array|null}>}
 */
export async function unpackPdff(JSZip, bytes, limits = LIMITS) {
  if (bytes.length > limits.fileBytes) {
    throw new PdffError(`This .pdff file is too large to open (over ${sizeText(limits.fileBytes)}).`);
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new PdffError('This is not a valid .pdff file (it could not be opened as a PDFF archive).');
  }
  const docFile = zip.file(DOC_FILE);
  if (!docFile) throw new PdffError('This .pdff file is missing document.json.');
  const json = await readEntry(docFile, limits.docBytes, 'document');
  let raw;
  try {
    raw = JSON.parse(new TextDecoder().decode(json));
  } catch {
    throw new PdffError('This .pdff file has a damaged document.json.');
  }
  const doc = validateDoc(raw, limits);
  const pdfFile = zip.file(ORIGINAL_FILE);
  const originalPdf = pdfFile ? await readEntry(pdfFile, limits.pdfBytes, 'original PDF') : null;
  const needsPdf = doc.sections.some((s) => s.blocks.some((b) => b.type === 'band'));
  if (needsPdf && !originalPdf) throw new PdffError('This .pdff file is missing its original PDF pages.');
  return { doc, originalPdf };
}

function validStyle(style) {
  const s = style && typeof style === 'object' ? style : {};
  return {
    ...s,
    family: FAMILIES.includes(s.family) ? s.family : 'sans',
    size: Math.min(96, Math.max(4, num(s.size, 11))),
    bold: Boolean(s.bold),
    italic: Boolean(s.italic),
    color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#000000',
    x: num(s.x, DEFAULT_MARGIN),
    w: Math.max(20, num(s.w, A4.width - 2 * DEFAULT_MARGIN)),
    gapBefore: Math.max(0, num(s.gapBefore, 8)),
  };
}

function validText(value, pageIndex, limits) {
  const text = str(value);
  if (text.length > limits.textChars) {
    throw new PdffError(`Some text on page ${pageIndex + 1} is too long to open (over ${limits.textChars} characters).`);
  }
  return text;
}

/** A text piece of a page slice (used to turn it into editable text); null if unusable. */
function validItem(item) {
  if (!item || typeof item !== 'object' || typeof item.s !== 'string') return null;
  if (![item.x, item.y, item.size, item.w].every(Number.isFinite)) return null;
  return {
    s: item.s,
    x: item.x,
    y: item.y,
    size: item.size,
    w: item.w,
    family: FAMILIES.includes(item.family) ? item.family : 'sans',
    bold: Boolean(item.bold),
    italic: Boolean(item.italic),
  };
}

function validItems(items, where, limits) {
  if (!Array.isArray(items)) return [];
  if (items.length > limits.itemsPerBand) throw new PdffError(`Damaged page slice (${where}): too many text pieces.`);
  return items.map(validItem).filter(Boolean);
}

function validBlock(block, i, j, limits) {
  const where = `page ${i + 1}, block ${j + 1}`;
  if (!block || typeof block !== 'object') throw new PdffError(`Damaged block (${where}).`);
  if (block.type === 'band') {
    const ok = Number.isInteger(block.origPage) && block.crop
      && Number.isFinite(block.crop.y) && Number.isFinite(block.crop.h);
    if (!ok) throw new PdffError(`Damaged page slice (${where}).`);
    return {
      ...block,
      id: str(block.id) || newId('b'),
      gapBefore: Math.max(0, num(block.gapBefore, 0)),
      text: validText(block.text, i, limits),
      items: validItems(block.items, where, limits),
    };
  }
  if (block.type === 'text') {
    return {
      ...block,
      id: str(block.id) || newId('t'),
      text: validText(block.text, i, limits),
      source: str(block.source) || 'user',
      style: validStyle(block.style),
    };
  }
  throw new PdffError(`Unknown block type "${String(block.type)}" (${where}).`);
}

function validSection(section, i, limits) {
  if (!section || typeof section !== 'object' || !Array.isArray(section.blocks)) {
    throw new PdffError(`Page ${i + 1} of this .pdff file is damaged.`);
  }
  if (section.blocks.length > limits.blocksPerPage) {
    throw new PdffError(`Page ${i + 1} of this .pdff file has more than ${limits.blocksPerPage} parts, which is more than PDFF can open.`);
  }
  const width = clamp(num(section.width, A4.width), MIN_PAGE_PT, MAX_PAGE_PT);
  const height = clamp(num(section.height, A4.height), MIN_PAGE_PT, MAX_PAGE_PT);
  const flowTop = clamp(num(section.flowTop, DEFAULT_MARGIN), 0, height);
  const contentLeft = clamp(num(section.contentLeft, DEFAULT_MARGIN), 0, width);
  return {
    id: str(section.id) || newId('s'),
    origPage: Number.isInteger(section.origPage) ? section.origPage : null,
    width,
    height,
    rotation: num(section.rotation, 0),
    flowTop,
    flowBottom: clamp(num(section.flowBottom, height - DEFAULT_MARGIN), flowTop, height),
    contentLeft,
    contentWidth: clamp(num(section.contentWidth, width - 2 * DEFAULT_MARGIN), 1, Math.max(1, width - contentLeft)),
    blocks: section.blocks.map((b, j) => validBlock(b, i, j, limits)),
  };
}

/** Checks a parsed document.json and fills in safe defaults. */
export function validateDoc(raw, limits = LIMITS) {
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT) throw new PdffError('This file is not a PDFF document.');
  if (!Number.isInteger(raw.version) || raw.version < 1) throw new PdffError('This PDFF document has an invalid version.');
  if (raw.version > VERSION) throw new PdffError(`This file needs a newer version of PDFF (file version ${raw.version}).`);
  if (!Array.isArray(raw.sections) || !raw.sections.length) throw new PdffError('This PDFF document has no pages.');
  if (raw.sections.length > limits.pages) {
    throw new PdffError(`This PDFF document has more than ${limits.pages} pages, which is more than PDFF can open.`);
  }
  const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
  return {
    format: FORMAT,
    version: raw.version,
    meta: { ...meta, title: str(meta.title).slice(0, MAX_TITLE_CHARS) || 'Untitled' },
    sections: raw.sections.map((s, i) => validSection(s, i, limits)),
  };
}
