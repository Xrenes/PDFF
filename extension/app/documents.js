// Opening, converting, saving and exporting. Also keeps what belongs to the open
// document but is not part of it: the original PDF bytes and the page images.
import { packPdff, unpackPdff, cleanForSave, MIMETYPE, LIMITS, sizeText } from '../core/format.js';
import { exportPdf } from '../core/export.js';
import { layoutDocument } from '../core/layout.js';
import { createDoc } from '../core/doc.js';
import { convertPdf, renderImages, cropToPng, revokeImages } from './convert.js';
import { fileKind, baseName, saveFile, readFileUrl, nameFromUrl } from './files.js';

const WRONG_KIND = 'PDFF opens .pdf and .pdff files.';

/** Chrome refused to read a local file (usually "Allow access to file URLs" is off). */
export class FileAccessError extends Error {
  constructor(fileName) {
    super(`Chrome did not let PDFF read ${fileName || 'this file'}.`);
    this.name = 'FileAccessError';
    this.fileName = fileName;
  }
}

function emptyState(fileName = null) {
  return { originalPdf: null, fileName, handle: null, images: new Map(), imagesReady: Promise.resolve() };
}

function rasterBand(images, origPage, cropY, h) {
  const image = images.get(origPage);
  if (!image) throw new Error(`Page ${origPage} of the original PDF could not be drawn.`);
  return cropToPng(image, cropY, h);
}

/**
 * @param {{store: object, PDFLib: object, getMetrics: () => object,
 *   setBusy: (message: string|null) => void, onImagesChanged: () => void,
 *   onError: (message: string) => void, onProgress?: (page: number, pages: number) => void}} deps
 *   onProgress: called while a PDF is converted (page n of pages)
 */
export function createDocuments({
  store, PDFLib, getMetrics, setBusy, onImagesChanged, onError, onProgress = () => {},
}) {
  let state = emptyState();
  let generation = 0; // grows each time a different document is shown
  let requests = 0; // grows with every request to open something; only the newest may finish

  function replaceState(next) {
    revokeImages(state.images);
    state = next;
    generation += 1;
    return generation;
  }

  /** Starts a request to open something. The result tells whether a newer request replaced it. */
  function beginOpen() {
    requests += 1;
    const mine = requests;
    return () => mine !== requests;
  }

  async function convert(name, bytes, stale) {
    if (bytes.length > LIMITS.pdfBytes) {
      throw new Error(`This PDF is larger than ${sizeText(LIMITS.pdfBytes)}, which is more than PDFF can open.`);
    }
    const title = baseName(name);
    const result = await convertPdf(bytes, {
      title,
      onProgress: (n, total) => {
        if (stale()) return;
        setBusy(`Converting page ${n} of ${total}…`);
        onProgress(n, total);
      },
      isCancelled: stale,
    });
    if (!result) return false;
    if (stale()) {
      revokeImages(result.images);
      return false;
    }
    replaceState({ ...emptyState(`${title}.pdff`), originalPdf: bytes, images: result.images });
    store.load(result.doc, { saved: false });
    return true;
  }

  function drawOriginalPages(originalPdf, images, mine) {
    const current = () => mine === generation;
    return renderImages(originalPdf, (n, image) => {
      if (!current()) {
        URL.revokeObjectURL(image.url);
        return;
      }
      images.set(n, image);
      onImagesChanged();
    }, { isCancelled: () => !current() })
      .catch((error) => {
        // A file the user has already left needs no message.
        if (current()) onError(`Couldn't draw the original pages: ${error.message}`);
      });
  }

  async function openPdff(name, bytes, handle, stale) {
    const { doc, originalPdf } = await unpackPdff(globalThis.JSZip, bytes);
    if (stale()) return false;
    const images = new Map();
    const mine = replaceState({ ...emptyState(name), originalPdf, handle, images });
    store.load(doc, { saved: true });
    if (originalPdf) state = { ...state, imagesReady: drawOriginalPages(originalPdf, images, mine) };
    return true;
  }

  /**
   * Opens a .pdf (converted to PDFF) or a .pdff file. Resolves to false when a file
   * opened later got there first: the newest request always wins.
   */
  async function openBytes(name, bytes, handle = null, stale = beginOpen()) {
    const kind = fileKind(name);
    if (!kind) throw new Error(WRONG_KIND);
    setBusy(kind === 'pdf' ? 'Reading the PDF…' : 'Opening…');
    try {
      return kind === 'pdf' ? await convert(name, bytes, stale) : await openPdff(name, bytes, handle, stale);
    } finally {
      if (!stale()) setBusy(null);
    }
  }

  /** Opens a file the user picked or dropped. */
  async function openFile(file, handle = null) {
    const stale = beginOpen();
    if (!fileKind(file.name)) throw new Error(WRONG_KIND);
    const bytes = new Uint8Array(await file.arrayBuffer());
    return stale() ? false : openBytes(file.name, bytes, handle, stale);
  }

  /** Opens a local file: URL, e.g. a .pdff file that was opened in Chrome. */
  async function openFromUrl(url) {
    const stale = beginOpen();
    const name = nameFromUrl(url);
    if (!fileKind(name)) throw new Error(WRONG_KIND);
    let bytes;
    try {
      bytes = await readFileUrl(url);
    } catch {
      throw new FileAccessError(name);
    }
    return stale() ? false : openBytes(name, bytes, null, stale);
  }

  function newBlank() {
    beginOpen();
    setBusy(null);
    replaceState(emptyState('Untitled.pdff'));
    store.load(createDoc({ title: 'Untitled' }), { saved: true });
  }

  const packBytes = () => packPdff(globalThis.JSZip, store.doc, state.originalPdf);

  /** Saves the .pdff, to the file it came from when possible. */
  async function save({ saveAs = false } = {}) {
    // Read everything before the first await: another file could be opened meanwhile.
    const doc = store.doc;
    const mine = generation;
    const { originalPdf, fileName, handle } = state;
    const bytes = await packPdff(globalThis.JSZip, doc, originalPdf);
    const result = await saveFile({
      bytes,
      name: fileName ?? 'Untitled.pdff',
      mime: MIMETYPE,
      ext: 'pdff',
      description: 'PDFF document',
      handle: saveAs ? null : handle,
    });
    if (result.saved && mine === generation) {
      state = { ...state, handle: result.handle, fileName: result.name };
      store.markSaved(doc);
    }
    return result;
  }

  /** The document as a normal PDF (bytes). */
  async function buildPdf() {
    const { images, imagesReady, originalPdf } = state;
    const doc = cleanForSave(store.doc);
    await imagesReady;
    const pages = layoutDocument(doc, getMetrics());
    return exportPdf({
      PDFLib, doc, pages, originalPdf, rasterBand: (origPage, cropY, h) => rasterBand(images, origPage, cropY, h),
    });
  }

  async function exportFile() {
    const name = `${baseName(state.fileName ?? 'document')}-edited.pdf`;
    setBusy('Making the PDF…');
    let bytes;
    try {
      bytes = await buildPdf();
    } finally {
      setBusy(null);
    }
    return saveFile({ bytes, name, mime: 'application/pdf', ext: 'pdf', description: 'PDF document' });
  }

  return {
    openBytes,
    openFile,
    openFromUrl,
    newBlank,
    save,
    exportFile,
    buildPdf,
    packBytes,
    images: () => state.images,
    /** Resolves once every page image of the open document is drawn (printing needs them). */
    imagesReady: () => state.imagesReady,
    fileName: () => state.fileName,
  };
}
