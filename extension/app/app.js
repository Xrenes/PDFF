// The PDFF editor page: a PDF viewer (toolbar, page thumbnails, pages on a grey desk)
// with writing on top. Click to type; keywords and Alt+C ask the AI; all of it undoes.
import * as PDFLib from '../lib/pdf-lib.esm.min.js';
import { createMetrics } from '../core/metrics.js';
import { layoutDocument } from '../core/layout.js';
import {
  findBlock, createTextBlock, insertBlock, removeBlock, replaceBlock, updateBlock, splitBlockAtLine, newId,
} from '../core/doc.js';
import { bandToTextBlock } from '../core/textify.js';
import { codeHistory, forgetMemory } from '../core/memory.js';
import { codeOf } from '../core/segments.js';
import { codeTargetAt } from '../core/listing.js';
import { diffLines, changeSummary, pastedVersion } from '../core/diff.js';
import { createStore, sameContent } from './store.js';
import { createRenderer, PX_PER_PT } from './render.js';
import { createThumbnails } from './thumbs.js';
import { createEditor } from './editor.js';
import { createAiRunner, blockStyle, settleAnswers, replaceProgram } from './ai-runner.js';
import { createDocuments, FileAccessError } from './documents.js';
import { loadSettings, saveSettings, watchSettings, DEFAULT_SETTINGS } from './settings.js';
import { fetchModels, pickModel } from '../core/ai.js';
import { fileKind, pickFile } from './files.js';
import { takeFile } from './handoff.js';
import { toast, setBusy, errorMessage } from './ui.js';
import {
  clampZoom, nextZoom, parseZoom, parsePage, fitZoom, createPageTracker,
} from './viewer.js';

const USER_TEXT_COLOR = '#000000';
const FOLLOW_MARGIN_PX = 48;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);
const FIT_MARGIN_PX = 16; // room around a page fitted to the window (the stage's padding)
const PAGE_GAP_PX = 8; // room above a page that was jumped to
const WHEEL_ZOOM_PX = 500; // Ctrl+wheel: this much scrolling zooms by a factor of e
const LINE_PX = 33; // a wheel "line" in pixels
const SIDEBAR_KEY = 'pdff.sidebar';
const NARROW_PX = 900;
const DOC_CONTROLS = Object.freeze([
  'btn-save', 'btn-save-as', 'btn-export', 'btn-print', 'btn-code',
  'btn-zoom-in', 'btn-zoom-out', 'btn-fit', 'btn-rotate', 'zoom-input', 'page-input',
]);

const $ = (id) => document.getElementById(id);

// Page state. The document itself lives in the store and is never mutated.
const view = {
  zoom: 1, fit: null, rotation: 0, pages: [], editingId: null, follow: new Set(), pointer: null,
};
let settings = DEFAULT_SETTINGS;
let metrics = null;
let printing = null; // the view to go back to after printing
// ?file=<file URL> or ?handoff=<id> say what to open; ?job=<id> reports to the launcher window.
const address = new URLSearchParams(window.location.search);
const job = address.get('job');

const store = createStore({ onChange: () => render() });
const renderer = createRenderer($('pages'));
const thumbs = createThumbnails({ container: $('thumbs'), onPick: (index) => goToPage(index) });
const documents = createDocuments({
  store,
  PDFLib,
  getMetrics: () => metrics,
  setBusy,
  onImagesChanged: () => render(),
  onError: (message) => toast(message, 'error'),
  onProgress: (n, total) => report({ type: 'pdff-progress', n, total }),
});
// An answer starting or ending changes which items show the writing cursor, so redraw.
const runner = createAiRunner({ store, getSettings: () => settings, onChange: () => render(), onModelMissing });
const tracker = createPageTracker({ viewport: $('viewport'), pagesEl: $('pages'), onChange: () => updatePageField() });
const editor = createEditor({ stage: $('stage'), pagesEl: $('pages'), overlay: $('overlay'), app: editorApi() });

/**
 * The chosen model is not available to the key (Groq retired it, or the account can't use it):
 * pick one it can use, save it as the new choice, and say so. Null when there is none.
 */
async function onModelMissing(missing) {
  const next = pickModel(await fetchModels(settings.apiKey), missing);
  if (!next) return null;
  settings = { ...settings, model: next };
  try {
    settings = await saveSettings(settings);
  } catch {
    // outside the extension (tests): used for this session only
  }
  toast(`The model ${missing} is not available, so PDFF switched to ${next}. You can change it in Settings.`);
  return next;
}

/** Tells the launcher window that opened this tab (if any) how opening its file goes. */
function report(message) {
  if (!job || !globalThis.chrome?.runtime?.sendMessage) return;
  globalThis.chrome.runtime.sendMessage({ ...message, job }).catch(() => {}); // the launcher may be closed
}

// ----- drawing -----

const bandTexts = new WeakMap(); // document -> Map(band id -> its text pieces)

function textOf(doc) {
  let pieces = bandTexts.get(doc);
  if (!pieces) {
    pieces = new Map();
    for (const section of doc.sections) {
      for (const block of section.blocks) if (block.type === 'band') pieces.set(block.id, block.items);
    }
    bandTexts.set(doc, pieces);
  }
  return (blockId) => pieces.get(blockId);
}

function render() {
  const doc = store.doc;
  document.body.classList.toggle('has-doc', Boolean(doc));
  $('welcome').hidden = Boolean(doc);
  $('stage').hidden = !doc;
  view.pages = doc ? layoutDocument(doc, metrics, { rawBlockId: view.editingId }) : [];
  const images = documents.images();
  renderer.render({
    pages: view.pages,
    zoom: view.zoom,
    images,
    rotation: view.rotation,
    textOf: doc ? textOf(doc) : () => undefined,
  });
  thumbs.update({ pages: view.pages, images, rotation: view.rotation });
  editor.afterRender();
  followAnswers();
  tracker.refresh();
  updateChrome();
}

function statusText(doc, dirty) {
  if (!doc) return '';
  const writing = runner.count();
  if (writing) return `AI writing${writing > 1 ? ` (${writing})` : ''}…`;
  return dirty ? 'Unsaved changes' : 'Saved';
}

function updateChrome() {
  const doc = store.doc;
  const dirty = store.isDirty();
  for (const id of DOC_CONTROLS) $(id).disabled = !doc;
  $('btn-undo').disabled = !store.canUndo();
  $('btn-redo').disabled = !store.canRedo();
  if (document.activeElement !== $('zoom-input')) $('zoom-input').value = `${Math.round(view.zoom * 100)}%`;
  const fitNext = view.fit === 'page' ? 'width' : 'page';
  const fitLabel = fitNext === 'page' ? 'Fit to page' : 'Fit to width';
  $('btn-fit').dataset.next = fitNext;
  $('btn-fit').title = `${fitLabel} (Ctrl+\\)`;
  $('btn-fit').setAttribute('aria-label', fitLabel);
  const name = doc ? documents.fileName() ?? doc.meta?.title ?? 'Untitled' : '';
  const title = $('doc-title');
  title.dataset.title = name;
  title.title = name;
  title.dataset.dirty = String(dirty);
  $('status').textContent = statusText(doc, dirty);
  $('key-banner').hidden = Boolean(settings.apiKey);
  updatePageField();
  document.title = doc ? `${dirty ? '• ' : ''}${name} – PDFF` : 'PDFF';
}

/** "page N / total" in the toolbar, and the highlighted thumbnail. */
function updatePageField() {
  const total = view.pages.length;
  const index = Math.min(tracker.current(), Math.max(0, total - 1));
  const field = $('page-input');
  $('page-total').dataset.total = String(total);
  if (document.activeElement !== field) field.value = total ? String(index + 1) : '';
  field.style.width = `${Math.max(2, String(total).length) + 1.5}ch`;
  thumbs.setCurrent(index);
}

/** Keeps the end of a streaming answer in view until the user scrolls. */
function followAnswers() {
  const viewport = $('viewport');
  for (const blockId of view.follow) {
    if (!runner.isRunning(blockId)) {
      view.follow.delete(blockId);
      continue;
    }
    const els = $('pages').querySelectorAll(`.item[data-block-id="${CSS.escape(blockId)}"]`);
    const last = els[els.length - 1];
    if (!last) continue;
    const overflow = last.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom + FOLLOW_MARGIN_PX;
    if (overflow > 0) viewport.scrollTop += overflow;
  }
}

// ----- editing operations used by the editor -----

function insertDraft({ sectionIndex, index }, styleChanges = {}) {
  const doc = store.doc;
  const style = blockStyle(doc, sectionIndex, index, settings, { color: USER_TEXT_COLOR, ...styleChanges });
  const block = createTextBlock(doc.sections[sectionIndex], { draft: true, style });
  store.beginEdit();
  store.set(insertBlock(doc, sectionIndex, index, block), { history: false });
  return block.id;
}

function withoutDraft(block) {
  return Object.fromEntries(Object.entries(block).filter(([key]) => key !== 'draft'));
}

function finishEdit(blockId) {
  view.editingId = null;
  const found = findBlock(store.doc, blockId);
  if (found && !found.block.text.trim()) store.set(removeBlock(store.doc, blockId), { history: false });
  else if (found?.block.draft) store.set(replaceBlock(store.doc, blockId, [withoutDraft(found.block)]), { history: false });
  else render();
  store.endEdit({ commit: true });
  updateChrome();
}

function checkCommand(blockId, lineIndex, command) {
  const split = splitBlockAtLine(store.doc, blockId, lineIndex);
  if (!split) return 'This text is no longer there.';
  return runner.check(split.doc, command, split.sectionIndex, split.index);
}

function runCommand(blockId, lineIndex, command) {
  const problem = checkCommand(blockId, lineIndex, command);
  if (problem) {
    toast(problem, 'error');
    finishEdit(blockId); // what was typed stays, as its own undo step
    return;
  }
  view.editingId = null;
  const base = store.endEdit({ commit: false });
  const split = splitBlockAtLine(store.doc, blockId, lineIndex);
  // The check above passed on this same document, so starting cannot fail here.
  const { blockId: answerId } = runner.start({ command, doc: split.doc, base, ...split });
  view.follow.add(answerId);
}

/** Alt+C: the request typed in the code prompt becomes a program, written where the prompt was. */
function runPrompt(blockId, prompt) {
  const found = findBlock(store.doc, blockId);
  if (!found) return;
  view.editingId = null;
  const base = store.endEdit({ commit: false });
  const command = { name: 'code', prompt, ready: true };
  const { sectionIndex, blockIndex } = found;
  const position = { sectionIndex, index: blockIndex, gapBefore: found.block.style.gapBefore };
  const { blockId: answerId, error } = runner.start({ command, doc: removeBlock(store.doc, blockId), base, ...position });
  if (error) {
    store.set(removeBlock(store.doc, blockId), { history: false });
    toast(error, 'error');
    return;
  }
  view.follow.add(answerId);
}

/**
 * Pasted code that is a new version of the program: it takes the program's place as it
 * is, with no AI, and the request box goes. Same code (spacing and comments aside): nothing changes.
 */
function pasteVersion(draftId, target, code, base) {
  const withoutRequest = removeBlock(store.doc, draftId);
  const diff = diffLines(target.code.split('\n'), code.split('\n'));
  if (!diff.changedCount && !diff.removedCount) {
    store.set(base && sameContent(base, withoutRequest) ? base : withoutRequest, { history: false });
    toast('That is the same code as on the page (spacing and comments aside).');
    return;
  }
  const { sectionIndex, blockIndex } = findBlock(withoutRequest, target.ids[0]);
  const style = blockStyle(withoutRequest, sectionIndex, blockIndex, settings, {
    color: USER_TEXT_COLOR, size: target.size, gapBefore: target.gapBefore,
  });
  const changes = { text: `\`\`\`\n${code}\n\`\`\``, source: 'user', ai: undefined };
  store.set(replaceProgram(withoutRequest, target, changes, style).doc, { history: true, base });
  toast(`Code updated: ${changeSummary(diff)}. The changes are marked.`, 'ok');
}

/**
 * A change request typed above a program (Alt+C over it). Pasted code that is a new version
 * of the program replaces it as it is; anything else goes to the AI, and the request stays
 * above the program as a note of what changed.
 */
function runChange(draftId, request, targetId) {
  const found = findBlock(store.doc, draftId);
  const target = found ? codeTargetAt(store.doc, targetId) : null;
  if (!target) {
    if (found) store.set(updateBlock(store.doc, draftId, { text: '' }), { history: false });
    finishEdit(draftId);
    toast('That code is no longer on the page.', 'error');
    return;
  }
  view.editingId = null;
  const base = store.endEdit({ commit: false });
  const pasted = pastedVersion(request, target.code);
  if (pasted !== null) {
    pasteVersion(draftId, target, pasted, base);
    return;
  }
  const doc = replaceBlock(store.doc, draftId, [{ ...withoutDraft(found.block), text: request }]);
  const { blockId, error } = runner.change({ doc, base, target, request });
  if (error) {
    store.set(removeBlock(store.doc, draftId), { history: false });
    toast(error, 'error');
    return;
  }
  view.follow.add(blockId);
}

function convertBand(blockId) {
  const found = findBlock(store.doc, blockId);
  if (!found || found.block.type !== 'band') return null;
  if (found.block.pinned) {
    toast('Page headers and footers stay as they are.');
    return null;
  }
  const block = bandToTextBlock(found.block, store.doc.sections[found.sectionIndex], newId);
  if (!block) {
    toast("This part is a picture or a drawing, so it can't be edited as text.");
    return null;
  }
  store.set(replaceBlock(store.doc, blockId, [block]));
  return block.id;
}

function deleteBlock(blockId) {
  runner.stop(blockId);
  store.set(removeBlock(store.doc, blockId));
}

function regenerate(blockId) {
  if (runner.regenerate(blockId)) view.follow.add(blockId);
}

async function copyCode(blockId) {
  const block = findBlock(store.doc, blockId)?.block;
  if (!block) return;
  try {
    await navigator.clipboard.writeText(codeOf(block.text));
    toast('Code copied.', 'ok');
  } catch {
    toast("Couldn't copy. Select the code and press Ctrl+C.", 'error');
  }
}

/** The end of the page in view: where Alt+C writes when nothing else says where. */
function defaultPoint() {
  const index = tracker.current();
  const page = view.pages[index];
  return page ? { pageIndex: index, y: page.height } : null;
}

/** Shows a block as plain lines to edit it. Pages turned for viewing turn back first. */
function setEditing(blockId) {
  view.editingId = blockId;
  const turned = view.rotation !== 0;
  if (turned) {
    view.rotation = 0;
    if (view.fit) view.zoom = fittedZoom(view.fit);
  }
  render();
  if (turned) revealBlock(blockId);
}

function revealBlock(blockId) {
  const el = $('pages').querySelector(`.item[data-block-id="${CSS.escape(blockId)}"]`);
  if (!el) return;
  const viewport = $('viewport');
  const box = viewport.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (r.top < box.top || r.bottom > box.bottom) viewport.scrollTop += r.top - box.top - box.height / 3;
}

function editorApi() {
  return {
    getDoc: () => store.doc,
    getPages: () => view.pages,
    scale: () => view.zoom * PX_PER_PT,
    rotation: () => view.rotation,
    defaultPoint,
    beginEdit: () => store.beginEdit(),
    setEditing,
    insertDraft,
    updateText: (blockId, text) => store.set(updateBlock(store.doc, blockId, { text }), { history: false }),
    finishEdit,
    checkCommand,
    runCommand,
    runPrompt,
    codeTarget: (blockId) => codeTargetAt(store.doc, blockId),
    runChange,
    convertBand,
    deleteBlock,
    regenerate,
    copyCode,
    stop: (blockId) => runner.stop(blockId),
    isRunning: (blockId) => runner.isRunning(blockId),
    runningIds: () => runner.runningIds(),
    notify: (message) => toast(message),
  };
}

/** Alt+C, or the code button: a code prompt at the pointer (Alt+C) or where it was last clicked. */
function writeCode(atPointer) {
  if (!store.doc) {
    toast('Open a PDF first.');
    return;
  }
  editor.writeCode(atPointer ? view.pointer : null);
}

// ----- the AI's memory of this document -----

function memoryCount() {
  return store.doc ? codeHistory(store.doc).length : 0;
}

function onForget() {
  const n = memoryCount();
  if (!n) return;
  store.set(forgetMemory(store.doc));
  toast(`The AI forgot ${n === 1 ? 'the earlier program' : `the ${n} earlier programs`} of this document.`, 'ok');
}

// ----- history -----

/**
 * After undo/redo: stop answers whose block was undone, and make sure an answer that
 * nothing is writing any more does not look "in progress".
 */
function settleOrphans() {
  runner.stopOrphans();
  const doc = settleAnswers(store.doc, runner.isRunning);
  if (doc !== store.doc) store.set(doc, { history: false });
}

function undo() {
  editor.close();
  if (store.undo()) settleOrphans();
}

function redo() {
  editor.close();
  if (store.redo()) settleOrphans();
}

// ----- pages, zoom, fitting and turning -----

function goToPage(index, gap = PAGE_GAP_PX) {
  view.follow.clear();
  tracker.goTo(index, gap);
}

/** The page under a point of the window (or the nearest one), and where on it the point is. */
function spotAt(point) {
  let best = null;
  for (const el of $('pages').children) {
    const r = el.getBoundingClientRect();
    const distance = Math.max(0, r.top - point.y, point.y - r.bottom);
    if (!best || distance < best.distance) best = { el, r, distance };
    if (!distance) break;
  }
  return best && { el: best.el, fx: (point.x - best.r.left) / best.r.width, fy: (point.y - best.r.top) / best.r.height };
}

/**
 * Changes the zoom and keeps the spot under `at` (window pixels; default: the middle of
 * the pages) where it is. `fit` marks a fitted zoom, which then follows the window size.
 */
function setZoom(zoom, { fit = null, at = null } = {}) {
  view.fit = fit;
  const next = clampZoom(zoom);
  if (Math.abs(next - view.zoom) < 1e-4) {
    updateChrome();
    return;
  }
  const viewport = $('viewport');
  const box = viewport.getBoundingClientRect();
  const point = at ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const spot = spotAt(point);
  view.zoom = next;
  render();
  if (!spot) return;
  const r = spot.el.getBoundingClientRect();
  viewport.scrollTop += r.top + spot.fy * r.height - point.y;
  viewport.scrollLeft += r.left + spot.fx * r.width - point.x;
}

function stepZoom(direction, at = null) {
  if (store.doc) setZoom(nextZoom(view.zoom, direction), { at });
}

function fittedZoom(mode) {
  const viewport = $('viewport');
  const page = view.pages[tracker.current()] ?? view.pages[0];
  const box = { width: viewport.clientWidth - 2 * FIT_MARGIN_PX, height: viewport.clientHeight - 2 * FIT_MARGIN_PX };
  return page ? fitZoom(mode, page, view.rotation, box, PX_PER_PT) : view.zoom;
}

/** Fits the page in view to the window: its 'width', or the whole 'page'. */
function fit(mode) {
  if (!store.doc) return;
  const index = tracker.current();
  setZoom(fittedZoom(mode), { fit: mode });
  if (mode === 'page') goToPage(index, FIT_MARGIN_PX);
}

function toggleFit() {
  fit(view.fit === 'page' ? 'width' : 'page');
}

/** Turns the pages for viewing: -1 counterclockwise (the toolbar button), 1 clockwise. */
function rotate(direction) {
  if (!store.doc) return;
  editor.close();
  const index = tracker.current();
  view.rotation = (view.rotation + (direction < 0 ? 270 : 90)) % 360;
  if (view.fit) view.zoom = fittedZoom(view.fit);
  render();
  goToPage(index);
}

// ----- printing: the pages at their real size, one per sheet -----

async function onPrint() {
  if (!store.doc) return;
  editor.close();
  setBusy('Getting the pages ready…');
  try {
    await documents.imagesReady();
  } finally {
    setBusy(null);
  }
  window.print();
}

/** One @page size for each page size in the document. */
function preparePrintPages() {
  const names = new Map();
  [...$('pages').children].forEach((el, i) => {
    const page = view.pages[i];
    if (!page) return;
    const size = `${page.width}pt ${page.height}pt`;
    if (!names.has(size)) names.set(size, `pdff-${names.size}`);
    el.style.setProperty('page', names.get(size));
  });
  const rules = [...names].map(([size, name]) => `@page ${name} { size: ${size}; margin: 0; }`);
  if (view.pages[0]) rules.unshift(`@page { size: ${view.pages[0].width}pt ${view.pages[0].height}pt; margin: 0; }`);
  $('print-pages').textContent = rules.join('\n');
}

function beforePrint() {
  if (!store.doc || printing) return;
  editor.close();
  printing = { zoom: view.zoom, fit: view.fit, rotation: view.rotation, page: tracker.current() };
  view.zoom = 1;
  view.rotation = 0;
  render();
  preparePrintPages();
}

function afterPrint() {
  if (!printing) return;
  const { zoom, fit: fitted, rotation, page } = printing;
  printing = null;
  Object.assign(view, { zoom, fit: fitted, rotation });
  render();
  goToPage(page);
}

// ----- files -----

function confirmDiscard() {
  if (!store.doc || !store.isDirty()) return true;
  return window.confirm('Your changes are not saved. Continue anyway?');
}

function resetSession() {
  editor.reset();
  runner.stopAll();
  view.follow.clear();
  view.rotation = 0;
}

/** After a document opened: show it from its first page. */
function afterOpen() {
  $('viewport').scrollTop = 0;
  $('file-help').hidden = true;
  if (view.fit) fit(view.fit);
  tracker.refresh();
}

async function openFile(file, handle = null) {
  if (!fileKind(file.name)) {
    toast('PDFF opens .pdf and .pdff files.', 'error');
    return false;
  }
  if (!confirmDiscard()) return false;
  resetSession();
  try {
    if (!(await documents.openFile(file, handle))) return false; // a file opened later won
    afterOpen();
    return true;
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
}

async function onOpenClick() {
  try {
    const picked = await pickFile($('file-input'));
    if (picked) await openFile(picked.file, picked.handle);
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

function onFileInput(event) {
  const [file] = event.target.files ?? [];
  event.target.value = '';
  if (file) openFile(file);
}

function onNewClick() {
  if (!confirmDiscard()) return;
  resetSession();
  documents.newBlank();
  afterOpen();
}

async function onSave(saveAs = false) {
  if (!store.doc) return;
  try {
    const result = await documents.save({ saveAs });
    if (result.saved) toast(`Saved ${result.name}`, 'ok');
  } catch (error) {
    toast(`Couldn't save: ${errorMessage(error)}`, 'error');
  }
  updateChrome();
}

async function onExport() {
  if (!store.doc) return;
  try {
    const result = await documents.exportFile();
    if (result.saved) toast(`Exported ${result.name}`, 'ok');
  } catch (error) {
    toast(`Couldn't export: ${errorMessage(error)}`, 'error');
  }
}

/**
 * app/index.html?file=file:///…/x.pdf (a .pdff opened in Chrome, or a path typed in the
 * launcher) or ?handoff=<id> (a file picked in the launcher).
 */
async function openFromAddress() {
  const handoff = address.get('handoff');
  const url = address.get('file');
  if (!handoff && !url) return;
  // A reload opens the same file:// address again; a hand-off works only once.
  window.history.replaceState(null, '', url ? `?file=${encodeURIComponent(url)}` : window.location.pathname);
  let opened = false;
  let failure = null;
  try {
    if (handoff) {
      const file = await takeFile(handoff);
      if (!file) throw new Error('The file from the PDFF window is no longer there. Pick it again.');
      opened = await documents.openFile(file);
    } else {
      opened = await documents.openFromUrl(url);
    }
  } catch (error) {
    failure = error;
  }
  if (opened) {
    afterOpen();
    report({ type: 'pdff-opened', pages: view.pages.length });
    return;
  }
  const access = failure instanceof FileAccessError;
  if (access) {
    $('file-help-name').textContent = failure.fileName || 'the file';
    $('file-help').hidden = false;
  } else if (failure) {
    toast(errorMessage(failure), 'error');
  }
  report({ type: 'pdff-failed', access, message: failure ? errorMessage(failure) : 'The file was not opened.' });
}

function openSettings() {
  if (globalThis.chrome?.runtime?.openOptionsPage) globalThis.chrome.runtime.openOptionsPage();
  else window.open('../options/options.html', '_blank', 'noopener');
}

// ----- the sidebar and the menu -----

function showSidebar(open, remember = false) {
  document.body.classList.toggle('sidebar-open', open);
  const button = $('btn-sidebar');
  button.setAttribute('aria-pressed', String(open));
  button.title = open ? 'Hide page thumbnails' : 'Show page thumbnails';
  if (!remember) return;
  try {
    localStorage.setItem(SIDEBAR_KEY, open ? 'open' : 'closed');
  } catch {
    // storage turned off: the choice is just not remembered
  }
}

function sidebarWanted() {
  let saved = null;
  try {
    saved = localStorage.getItem(SIDEBAR_KEY);
  } catch {
    saved = null;
  }
  return saved ? saved === 'open' : window.innerWidth >= NARROW_PX;
}

function setMenu(open) {
  const menu = $('menu');
  if (open === !menu.hidden) return;
  menu.hidden = !open;
  $('btn-more').setAttribute('aria-expanded', String(open));
  if (!open) return;
  const n = memoryCount();
  const forget = $('btn-forget');
  forget.disabled = n === 0;
  forget.firstElementChild.textContent = n
    ? `Forget the AI's memory (${n} program${n === 1 ? '' : 's'})`
    : 'The AI remembers no programs here yet';
  menu.querySelector('button:not(:disabled)')?.focus();
}

function onMenuKey(event) {
  const items = [...$('menu').querySelectorAll('button:not(:disabled)')];
  const at = items.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  } else if (event.key === 'Escape' || event.key === 'Tab') {
    event.stopPropagation();
    setMenu(false);
    if (event.key === 'Escape') {
      event.preventDefault();
      $('btn-more').focus();
    }
  }
}

// ----- wiring -----

function isAltC(event) {
  return event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    && (event.code === 'KeyC' || event.key.toLowerCase() === 'c');
}

function turnPage(event, typing) {
  const viewport = $('viewport');
  const sideways = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  if (typing || !sideways || !store.doc || viewport.scrollWidth > viewport.clientWidth) return false;
  const step = event.key === 'ArrowRight' ? 1 : -1;
  goToPage(Math.min(view.pages.length - 1, Math.max(0, tracker.current() + step)));
  return true;
}

function onKeyDown(event) {
  if (isAltC(event)) {
    event.preventDefault();
    writeCode(true);
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const typing = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
  const shortcuts = {
    s: () => onSave(event.shiftKey),
    o: () => onOpenClick(),
    p: () => onPrint(),
    '=': () => stepZoom(1),
    '+': () => stepZoom(1),
    '-': () => stepZoom(-1),
    0: () => store.doc && setZoom(1),
    '\\': () => toggleFit(),
    '[': () => rotate(-1),
    ']': () => rotate(1),
    ...(typing ? {} : { z: () => (event.shiftKey ? redo() : undo()), y: () => redo() }),
  };
  if (mod && !event.altKey && shortcuts[key]) {
    event.preventDefault();
    shortcuts[key]();
    return;
  }
  if (!mod && !event.altKey && turnPage(event, typing)) {
    event.preventDefault();
    return;
  }
  if (!typing && SCROLL_KEYS.has(event.key)) view.follow.clear();
}

function bindDrop() {
  const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
  document.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    document.body.classList.add('dropping');
  });
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) document.body.classList.remove('dropping');
  });
  document.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    document.body.classList.remove('dropping');
    const [file] = event.dataTransfer.files;
    if (file) openFile(file);
  });
}

function bindFields() {
  const pageField = $('page-input');
  const zoomField = $('zoom-input');
  pageField.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    const index = event.key === 'Enter' ? parsePage(pageField.value, view.pages.length) : null;
    pageField.blur();
    if (index !== null) goToPage(index);
    updatePageField();
  });
  zoomField.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    const zoom = event.key === 'Enter' ? parseZoom(zoomField.value) : null;
    zoomField.blur();
    if (zoom) setZoom(zoom);
    else updateChrome();
  });
  for (const field of [pageField, zoomField]) {
    field.addEventListener('focus', () => field.select());
    field.addEventListener('blur', () => updateChrome());
  }
}

function bindViewport() {
  const viewport = $('viewport');
  const stopFollowing = () => view.follow.clear();
  viewport.addEventListener('wheel', stopFollowing, { passive: true });
  viewport.addEventListener('touchmove', stopFollowing, { passive: true });
  viewport.addEventListener('pointermove', (event) => {
    view.pointer = { x: event.clientX, y: event.clientY };
  }, { passive: true });
  viewport.addEventListener('pointerleave', () => {
    view.pointer = null;
  });
  // Ctrl+wheel (and pinching a touchpad) zooms the pages around the pointer, not the page UI.
  let wheel = { delta: 0, at: null, frame: 0 };
  viewport.addEventListener('wheel', (event) => {
    if (!(event.ctrlKey || event.metaKey) || !store.doc) return;
    event.preventDefault();
    wheel.delta += event.deltaMode === 1 ? event.deltaY * LINE_PX : event.deltaY;
    wheel.at = { x: event.clientX, y: event.clientY };
    wheel.frame ||= requestAnimationFrame(() => {
      const { delta, at } = wheel;
      wheel = { delta: 0, at: null, frame: 0 };
      setZoom(view.zoom * Math.exp(-delta / WHEEL_ZOOM_PX), { at });
    });
  }, { passive: false });
  // A fitted zoom follows the window; wait a frame so resizing never loops.
  let frame = 0;
  new ResizeObserver(() => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (view.fit && store.doc && !printing) setZoom(fittedZoom(view.fit), { fit: view.fit });
    });
  }).observe(viewport);
}

function bindControls() {
  const clicks = {
    'btn-sidebar': () => showSidebar(!document.body.classList.contains('sidebar-open'), true),
    'btn-open': onOpenClick,
    'welcome-open': onOpenClick,
    'btn-new': onNewClick,
    'welcome-new': onNewClick,
    'btn-save': () => onSave(false),
    'btn-save-as': () => onSave(true),
    'btn-export': onExport,
    'btn-print': onPrint,
    'btn-code': () => writeCode(false),
    'btn-undo': undo,
    'btn-redo': redo,
    'btn-zoom-in': () => stepZoom(1),
    'btn-zoom-out': () => stepZoom(-1),
    'btn-fit': toggleFit,
    'btn-rotate': () => rotate(-1),
    'btn-more': () => setMenu($('menu').hidden),
    'btn-forget': onForget,
    'btn-shortcuts': () => $('shortcuts').showModal(),
    'btn-settings': openSettings,
    'banner-settings': openSettings,
  };
  for (const [id, handler] of Object.entries(clicks)) $(id).addEventListener('click', handler);
  // Toolbar buttons never take the focus, so an open text box stays open while zooming.
  $('toolbar').addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault();
  });
  $('menu').addEventListener('click', (event) => {
    if (event.target.closest('button')) setMenu(false);
  });
  $('menu').addEventListener('keydown', onMenuKey);
  document.addEventListener('mousedown', (event) => {
    if (!event.target.closest?.('#menu, #btn-more')) setMenu(false);
  });
  $('file-input').addEventListener('change', onFileInput);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('beforeprint', beforePrint);
  window.addEventListener('afterprint', afterPrint);
  window.addEventListener('beforeunload', (event) => {
    if (!store.isDirty() && !runner.count()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  bindFields();
  bindViewport();
  bindDrop();
}

/** Lets the automated tests drive and inspect the editor; only this page can reach it. */
function exposeTestHooks() {
  window.pdffApp = Object.freeze({
    ready: true,
    getDoc: () => store.doc,
    getPages: () => view.pages,
    scale: () => view.zoom * PX_PER_PT,
    zoom: () => view.zoom,
    fit: () => view.fit,
    rotation: () => view.rotation,
    currentPage: () => tracker.current(),
    memory: () => codeHistory(store.doc),
    isDirty: () => store.isDirty(),
    aiRunning: () => runner.count(),
    openBytes: (name, bytes) => documents.openBytes(name, Uint8Array.from(bytes)),
    saveBytes: async () => Array.from(await documents.packBytes()),
    exportBytes: async () => Array.from(await documents.buildPdf()),
  });
}

async function start() {
  [settings, metrics] = await Promise.all([loadSettings(), createMetrics(PDFLib)]);
  watchSettings((next) => {
    settings = next;
    updateChrome();
  });
  bindControls();
  showSidebar(sidebarWanted());
  render();
  exposeTestHooks();
  await openFromAddress();
}

start().catch((error) => {
  toast(`PDFF could not start: ${errorMessage(error)}`, 'error');
  report({ type: 'pdff-failed', message: `PDFF could not start: ${errorMessage(error)}` });
});
