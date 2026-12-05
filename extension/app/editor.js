// Click-to-write editing on top of the rendered pages:
//  - click empty space or between lines: start writing there
//  - click text you added: edit it; double-click an original line: make it editable
//  - a line that starts with a keyword (/ai, /code, /q, /explain, /fix) runs the AI on Enter
// Typing without a keyword is plain editing.
import { insertionPoint, LINE_HEIGHT } from '../core/layout.js';
import { parseCommand, commandHint } from '../core/commands.js';
import { findBlock } from '../core/doc.js';

const DOUBLE_CLICK_MS = 230;
const TOOLBAR_HIDE_MS = 350;
const TOOLBAR_GAP_PX = 10;
const HINT_GAP_PX = 8;
const TIP = 'Type text, or a keyword: /ai  /code  /q  /explain  /fix   ·   Enter runs it   ·   Esc closes';

const px = (value) => `${Math.round(value * 100) / 100}px`;

/** The line the caret is on, and its index in the text. */
export function caretLine(value, caret) {
  const start = caret <= 0 ? 0 : value.lastIndexOf('\n', caret - 1) + 1;
  const end = value.indexOf('\n', caret);
  return {
    line: value.slice(start, end === -1 ? value.length : end),
    lineIndex: value.slice(0, start).split('\n').length - 1,
  };
}

/** Buttons offered next to a block: [action, label, tooltip]. */
export function toolsFor(block, running) {
  if (running) return [['stop', 'Stop', 'Stop the AI']];
  if (block.type === 'band') {
    const editable = !block.pinned && Boolean(block.text?.trim());
    return [
      ...(editable ? [['convert', 'Edit text', 'Turn this line into editable text (or double-click it)']] : []),
      ['delete', 'Remove', 'Remove this part of the page'],
    ];
  }
  return [
    ...(block.ai?.command ? [['regenerate', 'Redo', 'Ask the AI again']] : []),
    ['edit', 'Edit', 'Edit this text'],
    ['delete', 'Delete', 'Delete this text'],
  ];
}

function blockElements(root, blockId) {
  return [...root.querySelectorAll(`.item[data-block-id="${CSS.escape(blockId)}"]`)];
}

function rectIn(el, stage) {
  const r = el.getBoundingClientRect();
  const s = stage.getBoundingClientRect();
  return { left: r.left - s.left, top: r.top - s.top, right: r.right - s.left, bottom: r.bottom - s.top };
}

function makeElement(tag, className, attributes = {}) {
  const el = document.createElement(tag);
  el.className = className;
  el.hidden = true;
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  return el;
}

/**
 * @param {{stage: HTMLElement, pagesEl: HTMLElement, overlay: HTMLElement, app: object}} parts
 *   app: getDoc, getPages, scale, beginEdit, setEditing, insertDraft, updateText, finishEdit,
 *   checkCommand, runCommand, convertBand, deleteBlock, regenerate, stop, isRunning, runningIds, notify
 */
export function createEditor({ stage, pagesEl, overlay, app }) {
  const input = makeElement('textarea', 'editor-input', { 'aria-label': 'Write here', spellcheck: 'true' });
  const hint = makeElement('div', 'editor-hint', { role: 'status' });
  const tools = makeElement('div', 'block-tools', { role: 'toolbar', 'aria-label': 'Block actions' });
  overlay.append(input, hint, tools);

  let editing = null; // { blockId }
  let insertTimer = null;
  let hideTimer = null;
  let hoverId = null;

  // ----- opening and closing the text box -----

  function open(blockId) {
    const found = findBlock(app.getDoc(), blockId);
    if (!found || found.block.type !== 'text') return;
    editing = { blockId };
    input.value = found.block.text;
    input.hidden = false;
    app.beginEdit();
    app.setEditing(blockId); // re-renders the block as plain lines; afterRender() places the box
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    updateHint();
  }

  function hideInput() {
    input.hidden = true;
    hint.hidden = true;
    if (document.activeElement === input) input.blur();
  }

  /** Closes the text box and keeps the text (an empty block is removed). */
  function close() {
    if (!editing) return;
    const { blockId } = editing;
    editing = null;
    hideInput();
    app.finishEdit(blockId);
  }

  /** Closes the text box without touching the document (the AI takes over). */
  function detach() {
    editing = null;
    hideInput();
  }

  // ----- clicking on pages -----

  function pointAt(event) {
    const pageEl = event.target.closest('.page');
    if (!pageEl) return null;
    const box = pageEl.getBoundingClientRect();
    return { pageIndex: Number(pageEl.dataset.pageIndex), y: (event.clientY - box.top) / app.scale() };
  }

  /** Where to insert, as "before block X", so it survives the open draft being removed. */
  function anchorAt({ pageIndex, y }) {
    const doc = app.getDoc();
    const page = app.getPages()[pageIndex];
    if (!doc || !page) return null;
    const point = insertionPoint(doc, page, y);
    const { blocks } = doc.sections[point.sectionIndex];
    const current = editing ? findBlock(doc, editing.blockId)?.block : null;
    const vanishing = current && !current.text.trim() && blocks[point.index]?.id === current.id;
    const index = vanishing ? point.index + 1 : point.index;
    return { sectionIndex: point.sectionIndex, beforeId: blocks[index]?.id ?? null };
  }

  function resolveAnchor(anchor) {
    const blocks = app.getDoc()?.sections[anchor.sectionIndex]?.blocks;
    if (!blocks) return null;
    const at = anchor.beforeId ? blocks.findIndex((b) => b.id === anchor.beforeId) : -1;
    return { sectionIndex: anchor.sectionIndex, index: at === -1 ? blocks.length : at };
  }

  function insertAt(anchor) {
    insertTimer = null;
    close();
    const point = anchor ? resolveAnchor(anchor) : null;
    if (point) open(app.insertDraft(point));
  }

  function editBlock(block) {
    if (editing?.blockId === block.id) return;
    if (app.isRunning(block.id)) {
      app.notify('The AI is still writing here. Wait for it, or press Stop.');
      return;
    }
    close();
    open(block.id);
  }

  function makeEditable(bandId) {
    close();
    const id = app.convertBand(bandId);
    if (id) open(id);
  }

  function onMouseDown(event) {
    if (event.button !== 0 || !app.getDoc()) return;
    const point = pointAt(event);
    if (!point) return;
    event.preventDefault(); // focus stays under our control
    clearTimeout(insertTimer);
    const itemEl = event.target.closest('.item[data-block-id]');
    const block = itemEl ? findBlock(app.getDoc(), itemEl.dataset.blockId)?.block : null;
    if (block?.type === 'text') {
      editBlock(block);
      return;
    }
    if (block?.type === 'band' && event.detail >= 2) {
      makeEditable(block.id);
      return;
    }
    const anchor = anchorAt(point);
    if (block?.type === 'band') insertTimer = setTimeout(() => insertAt(anchor), DOUBLE_CLICK_MS);
    else insertAt(anchor);
  }

  // ----- typing -----

  function showHint(text, kind = 'info') {
    hint.hidden = !text;
    hint.textContent = text ?? '';
    hint.dataset.kind = kind;
    placeHint();
  }

  function updateHint() {
    if (!editing) return;
    const { line } = caretLine(input.value, input.selectionStart);
    const text = commandHint(line);
    if (text) showHint(text, text.startsWith('Press Enter') ? 'ready' : 'info');
    else showHint(input.value.trim() ? null : TIP);
  }

  function runCommand(command, lineIndex) {
    const { blockId } = editing;
    const problem = app.checkCommand(blockId, lineIndex, command);
    if (problem) {
      showHint(problem, 'error');
      return;
    }
    detach();
    app.runCommand(blockId, lineIndex, command);
  }

  function onKeyDown(event) {
    if (!editing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    const { line, lineIndex } = caretLine(input.value, input.selectionStart);
    const command = parseCommand(line);
    if (!command) return;
    event.preventDefault();
    if (command.ready) runCommand(command, lineIndex);
    else showHint(`Type what you want after /${command.name}, then press Enter.`, 'error');
  }

  function onInput() {
    if (!editing) return;
    app.updateText(editing.blockId, input.value);
    updateHint();
  }

  // ----- placing the text box over the block -----

  function placeHint() {
    if (hint.hidden || input.hidden) return;
    hint.style.left = input.style.left;
    hint.style.top = px(input.offsetTop + input.offsetHeight + HINT_GAP_PX);
  }

  function forgetVanished(blockId) {
    editing = null;
    hideInput();
    queueMicrotask(() => app.finishEdit(blockId));
  }

  function placeInput() {
    if (!editing) return;
    const found = findBlock(app.getDoc(), editing.blockId);
    const els = blockElements(pagesEl, editing.blockId);
    if (!found || !els.length) {
      forgetVanished(editing.blockId); // removed by undo or by the AI
      return;
    }
    const pageEl = els[0].closest('.page');
    const rects = els.filter((el) => el.closest('.page') === pageEl).map((el) => rectIn(el, stage));
    const top = Math.min(...rects.map((r) => r.top));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    const scale = app.scale();
    const { style } = found.block;
    input.className = `editor-input f-${style.family}${style.bold ? ' b' : ''}${style.italic ? ' i' : ''}`;
    Object.assign(input.style, {
      left: px(rectIn(pageEl, stage).left + style.x * scale),
      top: px(top),
      width: px(style.w * scale),
      height: px(bottom - top),
      fontSize: px(style.size * scale),
      lineHeight: px(style.size * LINE_HEIGHT * scale),
      color: style.color,
    });
    if (input.scrollHeight > input.clientHeight + 1) input.style.height = px(input.scrollHeight);
    placeHint();
  }

  // ----- the small toolbar next to a block -----

  function setHover(blockId) {
    hoverId = blockId;
    for (const el of pagesEl.querySelectorAll('.item.hover')) el.classList.remove('hover');
    if (blockId) for (const el of blockElements(pagesEl, blockId)) el.classList.add('hover');
  }

  function hideTools() {
    clearTimeout(hideTimer);
    tools.hidden = true;
    tools.dataset.key = '';
    setHover(null);
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideTools, TOOLBAR_HIDE_MS);
  }

  function fillTools(blockId, list) {
    // Rebuild only when the choices change, so a click is never lost to a re-render.
    const key = `${blockId}|${list.map(([action]) => action).join(',')}`;
    if (tools.dataset.key === key) return;
    tools.replaceChildren(...list.map(([action, label, title]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = title;
      button.dataset.action = action;
      return button;
    }));
    tools.dataset.key = key;
    tools.dataset.blockId = blockId;
  }

  function showTools(blockId) {
    const block = findBlock(app.getDoc(), blockId)?.block;
    const els = blockElements(pagesEl, blockId);
    if (!block || !els.length) {
      hideTools();
      return;
    }
    clearTimeout(hideTimer);
    setHover(blockId);
    fillTools(blockId, toolsFor(block, app.isRunning(blockId)));
    const pageEl = els[0].closest('.page');
    tools.style.left = px(rectIn(pageEl, stage).right + TOOLBAR_GAP_PX);
    tools.style.top = px(rectIn(els[0], stage).top);
    tools.hidden = false;
  }

  function runTool(action, blockId) {
    if (action === 'stop') {
      app.stop(blockId);
      return;
    }
    if (action === 'convert') {
      makeEditable(blockId);
      return;
    }
    close();
    if (action === 'edit') open(blockId);
    else if (action === 'delete') app.deleteBlock(blockId);
    else if (action === 'regenerate') app.regenerate(blockId);
  }

  function onToolClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const { blockId } = tools.dataset;
    hideTools();
    runTool(button.dataset.action, blockId);
  }

  function onMouseOver(event) {
    const item = event.target.closest('.item[data-block-id]');
    if (!item) return;
    if (item.dataset.blockId === hoverId && !tools.hidden) clearTimeout(hideTimer);
    else showTools(item.dataset.blockId);
  }

  // ----- after every render -----

  function markItems() {
    for (const el of pagesEl.querySelectorAll('.item.editing, .item.running')) {
      el.classList.remove('editing', 'running', 'caret');
    }
    if (editing) for (const el of blockElements(pagesEl, editing.blockId)) el.classList.add('editing');
    for (const id of app.runningIds()) {
      const els = blockElements(pagesEl, id);
      for (const el of els) el.classList.add('running');
      els.filter((el) => el.dataset.kind === 'line').at(-1)?.classList.add('caret');
    }
    if (hoverId) setHover(hoverId);
  }

  function afterRender() {
    markItems();
    placeInput();
    if (!tools.hidden && tools.dataset.blockId) showTools(tools.dataset.blockId);
  }

  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeyDown);
  input.addEventListener('keyup', updateHint);
  input.addEventListener('click', updateHint);
  input.addEventListener('blur', () => {
    // Switching to another window keeps the box open; clicking elsewhere closes it.
    if (editing && document.hasFocus()) close();
  });
  pagesEl.addEventListener('mousedown', onMouseDown);
  pagesEl.addEventListener('mouseover', onMouseOver);
  pagesEl.addEventListener('mouseout', (event) => {
    if (!event.relatedTarget?.closest?.('.block-tools')) scheduleHide();
  });
  tools.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  tools.addEventListener('mouseleave', scheduleHide);
  tools.addEventListener('mousedown', (event) => event.preventDefault());
  tools.addEventListener('click', onToolClick);
  window.addEventListener('resize', afterRender);

  return { open, close, afterRender, isEditing: () => Boolean(editing) };
}
