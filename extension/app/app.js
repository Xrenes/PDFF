// The PDFF editor page: connects the toolbar, the pages, the editor and the AI.
import * as PDFLib from '../lib/pdf-lib.esm.min.js';
import { createMetrics } from '../core/metrics.js';
import { layoutDocument } from '../core/layout.js';
import {
  findBlock, createTextBlock, insertBlock, removeBlock, replaceBlock, updateBlock, splitBlockAtLine, newId,
} from '../core/doc.js';
import { bandToTextBlock } from '../core/textify.js';
import { createStore } from './store.js';
import { createRenderer, PX_PER_PT } from './render.js';
import { createEditor } from './editor.js';
import { createAiRunner, blockStyle, settleAnswers } from './ai-runner.js';
import { createDocuments, FileAccessError } from './documents.js';
import { loadSettings, watchSettings, DEFAULT_SETTINGS } from './settings.js';
import { fileKind, pickFile } from './files.js';
import { toast, setBusy, errorMessage } from './ui.js';

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const USER_TEXT_COLOR = '#000000';
const FOLLOW_MARGIN_PX = 48;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);

const $ = (id) => document.getElementById(id);

// Page state. The document itself lives in the store and is never mutated.
const view = { zoom: 1, pages: [], editingId: null, follow: new Set() };
let settings = DEFAULT_SETTINGS;
let metrics = null;

const store = createStore({ onChange: () => render() });
const renderer = createRenderer($('pages'));
const documents = createDocuments({
  store,
  PDFLib,
  getMetrics: () => metrics,
  setBusy,
  onImagesChanged: () => render(),
  onError: (message) => toast(message, 'error'),
});
// An answer starting or ending changes which items show the writing cursor, so redraw.
const runner = createAiRunner({ store, getSettings: () => settings, onChange: () => render() });
const editor = createEditor({ stage: $('stage'), pagesEl: $('pages'), overlay: $('overlay'), app: editorApi() });

// ----- drawing -----

function render() {
  const doc = store.doc;
  $('welcome').hidden = Boolean(doc);
  $('stage').hidden = !doc;
  view.pages = doc ? layoutDocument(doc, metrics, { rawBlockId: view.editingId }) : [];
  renderer.render({ pages: view.pages, zoom: view.zoom, images: documents.images() });
  editor.afterRender();
  followAnswers();
  updateChrome();
}

function statusText(doc, dirty) {
  if (!doc) return '';
  const pages = view.pages.length;
  const writing = runner.count();
  const parts = [`${pages} page${pages === 1 ? '' : 's'}`];
  if (writing) parts.push(`AI writing${writing > 1 ? ` (${writing})` : ''}…`);
  else parts.push(dirty ? 'Unsaved changes' : 'Saved');
  return parts.join(' · ');
}

function updateChrome() {
  const doc = store.doc;
  const dirty = store.isDirty();
  $('btn-save').disabled = !doc;
  $('btn-export').disabled = !doc;
  $('btn-undo').disabled = !store.canUndo();
  $('btn-redo').disabled = !store.canRedo();
  $('zoom-label').textContent = `${Math.round(view.zoom * 100)}%`;
  const name = doc ? documents.fileName() ?? doc.meta?.title ?? 'Untitled' : '';
  $('doc-title').textContent = name;
  $('doc-title').dataset.dirty = String(dirty);
  $('status').textContent = statusText(doc, dirty);
  $('key-banner').hidden = Boolean(settings.apiKey);
  document.title = doc ? `${dirty ? '• ' : ''}${name} – PDFF` : 'PDFF';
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

function insertDraft({ sectionIndex, index }) {
  const doc = store.doc;
  const style = blockStyle(doc, sectionIndex, index, settings, { color: USER_TEXT_COLOR });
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

function editorApi() {
  return {
    getDoc: () => store.doc,
    getPages: () => view.pages,
    scale: () => view.zoom * PX_PER_PT,
    beginEdit: () => store.beginEdit(),
    setEditing(blockId) {
      view.editingId = blockId;
      render();
    },
    insertDraft,
    updateText: (blockId, text) => store.set(updateBlock(store.doc, blockId, { text }), { history: false }),
    finishEdit,
    checkCommand,
    runCommand,
    convertBand,
    deleteBlock,
    regenerate,
    stop: (blockId) => runner.stop(blockId),
    isRunning: (blockId) => runner.isRunning(blockId),
    runningIds: () => runner.runningIds(),
    notify: (message) => toast(message),
  };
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

// ----- zoom -----

function setZoom(zoom) {
  const viewport = $('viewport');
  const ratio = viewport.scrollTop / Math.max(1, viewport.scrollHeight);
  view.zoom = zoom;
  render();
  viewport.scrollTop = ratio * viewport.scrollHeight;
}

function stepZoom(direction) {
  const at = ZOOM_STEPS.findIndex((z) => z >= view.zoom - 1e-6);
  const current = at === -1 ? ZOOM_STEPS.length - 1 : at;
  const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, current + direction))];
  if (next !== view.zoom) setZoom(next);
}

// ----- files -----

function confirmDiscard() {
  if (!store.doc || !store.isDirty()) return true;
  return window.confirm('Your changes are not saved. Continue anyway?');
}

function resetSession() {
  editor.close();
  runner.stopAll();
  view.follow.clear();
}

async function openFile(file, handle = null) {
  if (!fileKind(file.name)) {
    toast('PDFF opens .pdf and .pdff files.', 'error');
    return;
  }
  if (!confirmDiscard()) return;
  resetSession();
  try {
    if (!(await documents.openFile(file, handle))) return; // a file opened later won
    $('viewport').scrollTop = 0;
    $('file-help').hidden = true;
  } catch (error) {
    toast(errorMessage(error), 'error');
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

/** app/index.html?file=file:///…/x.pdff (sent by the background worker). */
async function openFromAddress() {
  const url = new URLSearchParams(window.location.search).get('file');
  if (!url) return;
  try {
    await documents.openFromUrl(url);
  } catch (error) {
    if (!(error instanceof FileAccessError)) {
      toast(errorMessage(error), 'error');
      return;
    }
    $('file-help-name').textContent = error.fileName || 'the file';
    $('file-help').hidden = false;
  }
}

function openSettings() {
  if (globalThis.chrome?.runtime?.openOptionsPage) globalThis.chrome.runtime.openOptionsPage();
  else window.open('../options/options.html', '_blank', 'noopener');
}

// ----- wiring -----

function onKeyDown(event) {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const typing = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement;
  const shortcuts = {
    s: () => onSave(event.shiftKey),
    o: () => onOpenClick(),
    '=': () => stepZoom(1),
    '+': () => stepZoom(1),
    '-': () => stepZoom(-1),
    0: () => setZoom(1),
    ...(typing ? {} : { z: () => (event.shiftKey ? redo() : undo()), y: () => redo() }),
  };
  if (mod && shortcuts[key]) {
    event.preventDefault();
    shortcuts[key]();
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

function bindControls() {
  const clicks = {
    'btn-open': onOpenClick,
    'welcome-open': onOpenClick,
    'btn-new': onNewClick,
    'welcome-new': onNewClick,
    'btn-save': () => onSave(false),
    'btn-export': onExport,
    'btn-undo': undo,
    'btn-redo': redo,
    'btn-zoom-in': () => stepZoom(1),
    'btn-zoom-out': () => stepZoom(-1),
    'btn-settings': openSettings,
    'banner-settings': openSettings,
  };
  for (const [id, handler] of Object.entries(clicks)) $(id).addEventListener('click', handler);
  $('file-input').addEventListener('change', onFileInput);
  document.addEventListener('keydown', onKeyDown);
  const stopFollowing = () => view.follow.clear();
  $('viewport').addEventListener('wheel', stopFollowing, { passive: true });
  $('viewport').addEventListener('touchmove', stopFollowing, { passive: true });
  window.addEventListener('beforeunload', (event) => {
    if (!store.isDirty() && !runner.count()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  bindDrop();
}

/** Lets the automated tests drive and inspect the editor; only this page can reach it. */
function exposeTestHooks() {
  window.pdffApp = Object.freeze({
    ready: true,
    getDoc: () => store.doc,
    getPages: () => view.pages,
    scale: () => view.zoom * PX_PER_PT,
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
  render();
  exposeTestHooks();
  await openFromAddress();
}

start().catch((error) => toast(`PDFF could not start: ${errorMessage(error)}`, 'error'));
