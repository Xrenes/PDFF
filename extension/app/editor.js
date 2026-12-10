// Click-to-write editing on top of the rendered pages:
//  - click empty space or between lines: start writing there
//  - click text you added: edit it; double-click an original line: make it editable
//  - drag across text: select it to copy it, as in any PDF viewer
//  - a line that starts with a keyword (/ai, /code, /q, /explain, /fix) runs the AI on Enter
//  - Alt+C opens a bare code prompt: say what the program should do and press Enter
//  - Alt+C over a program (or its Change button) opens a change request above it: say what
//    changed, or paste the new code, and the program is rewritten with the changes marked
// Typing without a keyword is plain editing.
import { insertionPoint, LINE_HEIGHT } from '../core/layout.js';
import { parseCommand, commandHint } from '../core/commands.js';
import { findBlock } from '../core/doc.js';
import { isCodeBand, hasCode } from '../core/listing.js';

const DOUBLE_CLICK_MS = 230;
const DRAG_PX = 4;
const TOOLBAR_HIDE_MS = 350;
const TOOLBAR_GAP_PX = 10;
const HINT_GAP_PX = 8;
const TIP = 'Type text, or a keyword: /ai  /code  /q  /explain  /fix   ·   Alt+C asks for code   ·   Enter runs it   ·   Esc closes';
const LABELS = Object.freeze({
  text: 'Write here',
  code: 'Code request: say what the program should do, then press Enter',
  change: 'Change request: say what changed in this code, or paste the new code, then press Enter',
});
const CHANGE_PLACEHOLDER = 'What changed? Or paste the new code. Enter to apply';
const CHANGE_TOOL = Object.freeze(['change', 'Change', 'Change this code: say what changed, or paste the new code (Alt+C)']);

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
      ...(isCodeBand(block) ? [CHANGE_TOOL] : []),
      ...(editable ? [['convert', 'Edit text', 'Turn this line into editable text (or double-click it)']] : []),
      ['delete', 'Remove', 'Remove this part of the page'],
    ];
  }
  const text = block.text ?? '';
  const program = hasCode(block);
  const copyable = program || text.includes('```') || ['code', 'fix', 'change'].includes(block.ai?.command);
  return [
    ...(program ? [CHANGE_TOOL] : []),
    ...(block.ai?.command ? [['regenerate', 'Redo', 'Ask the AI again']] : []),
    ...(copyable && text.trim() ? [['copy', 'Copy', 'Copy the code']] : []),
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
 *   app: getDoc, getPages, scale, rotation, defaultPoint, beginEdit, setEditing, insertDraft,
 *   updateText, finishEdit, checkCommand, runCommand, runPrompt, codeTarget, runChange,
 *   convertBand, deleteBlock, regenerate, copyCode, stop, isRunning, runningIds, notify
 */
export function createEditor({ stage, pagesEl, overlay, app }) {
  const input = makeElement('textarea', 'editor-input', { 'aria-label': LABELS.text, spellcheck: 'true' });
  const hint = makeElement('div', 'editor-hint', { role: 'status' });
  const tools = makeElement('div', 'block-tools', { role: 'toolbar', 'aria-label': 'Block actions' });
  overlay.append(input, hint, tools);

  // { blockId, mode: 'text' | 'code' | 'change', targetId }: targetId is the program a change request rewrites
  let editing = null;
  let insertTimer = null;
  let hideTimer = null;
  let hoverId = null;
  let press = null; // a mouse press on a page, until mouseup tells a click from a text selection
  let lastAnchor = null; // where a page was last clicked, for Alt+C

  // ----- opening and closing the text box -----

  function open(blockId, mode = 'text', targetId = null) {
    const found = findBlock(app.getDoc(), blockId);
    if (!found || found.block.type !== 'text') return false;
    editing = { blockId, mode, targetId };
    input.value = found.block.text;
    input.hidden = false;
    app.beginEdit();
    app.setEditing(blockId); // re-renders the block as plain lines; afterRender() places the box
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    updateHint();
    return true;
  }

  function hideInput() {
    input.hidden = true;
    hint.hidden = true;
    if (document.activeElement === input) input.blur();
  }

  /** Closes the text box and keeps the text (an empty block is removed). A code or change request is dropped. */
  function close() {
    if (!editing) return;
    const { blockId, mode } = editing;
    editing = null;
    hideInput();
    if (mode !== 'text' && input.value) app.updateText(blockId, ''); // a request not sent is not part of the page
    app.finishEdit(blockId);
  }

  /** Closes the text box without touching the document (the AI takes over). */
  function detach() {
    editing = null;
    hideInput();
  }

  function setMode(mode) {
    editing.mode = mode;
    placeInput();
    updateHint();
    input.focus({ preventScroll: true });
  }

  // ----- clicking on pages -----

  /** The page and height (in points) under a pointer, also on a page turned for viewing. */
  function pointAt({ target, clientX, clientY }) {
    const pageEl = target?.closest?.('.page');
    if (!pageEl || !pagesEl.contains(pageEl)) return null;
    const box = pageEl.getBoundingClientRect();
    const dx = clientX - box.left;
    const dy = clientY - box.top;
    const height = pageEl.offsetHeight; // the unturned height
    const y = { 90: height - dx, 180: height - dy, 270: dx }[app.rotation()] ?? dy;
    return { pageIndex: Number(pageEl.dataset.pageIndex), y: y / app.scale() };
  }

  function pointUnder({ x, y }) {
    const target = document.elementFromPoint(x, y);
    return target && pagesEl.contains(target) ? pointAt({ target, clientX: x, clientY: y }) : null;
  }

  /** Where to insert, as "before block X", so it survives the open box being removed. */
  function anchorAt(point) {
    const doc = app.getDoc();
    const page = point ? app.getPages()[point.pageIndex] : null;
    if (!doc || !page) return null;
    const at = insertionPoint(doc, page, point.y);
    const { blocks } = doc.sections[at.sectionIndex];
    const current = editing ? findBlock(doc, editing.blockId)?.block : null;
    const goes = current && (editing.mode !== 'text' || !current.text.trim()); // closing removes it
    const vanishing = goes && blocks[at.index]?.id === current.id;
    const index = vanishing ? at.index + 1 : at.index;
    return { sectionIndex: at.sectionIndex, beforeId: blocks[index]?.id ?? null };
  }

  function resolveAnchor(anchor) {
    const blocks = anchor ? app.getDoc()?.sections[anchor.sectionIndex]?.blocks : null;
    if (!blocks) return null;
    const at = anchor.beforeId ? blocks.findIndex((b) => b.id === anchor.beforeId) : -1;
    return { sectionIndex: anchor.sectionIndex, index: at === -1 ? blocks.length : at };
  }

  function insertAt(anchor, mode = 'text', text = '') {
    insertTimer = null;
    close();
    const point = resolveAnchor(anchor);
    if (!point || !open(app.insertDraft(point), mode) || !text) return;
    input.value = text;
    onInput();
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

  function blockAt(target) {
    const itemEl = target?.closest?.('.item[data-block-id]');
    return itemEl ? findBlock(app.getDoc(), itemEl.dataset.blockId)?.block ?? null : null;
  }

  function clickAt(point, block, clicks) {
    if (block?.type === 'text') {
      editBlock(block);
      return;
    }
    if (block?.type === 'band' && clicks >= 2) {
      window.getSelection()?.removeAllRanges();
      makeEditable(block.id);
      return;
    }
    const anchor = anchorAt(point);
    if (anchor) lastAnchor = anchor;
    // An open code request moves to the clicked spot, with what was typed so far.
    const go = () => (editing?.mode === 'code' ? insertAt(anchor, 'code', input.value) : insertAt(anchor));
    if (block?.type === 'band') insertTimer = setTimeout(go, DOUBLE_CLICK_MS);
    else go();
  }

  function onMouseDown(event) {
    if (event.button !== 0 || !app.getDoc()) return;
    const point = pointAt(event);
    if (!point) return;
    clearTimeout(insertTimer);
    const block = blockAt(event.target);
    if (editing) {
      event.preventDefault(); // the open box keeps the focus; the click moves the writing spot
      clickAt(point, block, event.detail);
      return;
    }
    press = { x: event.clientX, y: event.clientY, point, blockId: block?.id ?? null, clicks: event.detail };
  }

  function onMouseUp(event) {
    const pressed = press;
    press = null;
    if (!pressed || event.button !== 0 || !app.getDoc()) return;
    const dragged = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > DRAG_PX;
    if (dragged && !window.getSelection()?.isCollapsed) return; // text was selected: leave it selected
    const block = pressed.blockId ? findBlock(app.getDoc(), pressed.blockId)?.block ?? null : null;
    clickAt(pressed.point, block, pressed.clicks);
  }

  /** The block under a point of the window, when it is a program that can be changed. */
  function programUnder({ x, y }) {
    const target = document.elementFromPoint(x, y);
    const item = target && pagesEl.contains(target) ? target.closest('.item[data-block-id]') : null;
    return item && app.codeTarget(item.dataset.blockId) ? item.dataset.blockId : null;
  }

  /**
   * Opens a change request for the program at `blockId` (a listing printed in the PDF, or a
   * code block): a bare prompt right above it, with the program outlined.
   */
  function changeCode(blockId) {
    const target = app.codeTarget(blockId);
    if (!target) return;
    if (target.ids.some((id) => app.isRunning(id))) {
      app.notify('The AI is still writing that code. Wait for it, or press Stop.');
      return;
    }
    close();
    const at = app.codeTarget(blockId); // closing the box may have moved it
    if (at) open(app.insertDraft({ sectionIndex: at.sectionIndex, index: at.index }, { gapBefore: at.gapBefore }), 'change', blockId);
  }

  /**
   * Alt+C: a bare prompt for code. Over a program, it asks what changed in that program
   * (see changeCode). Else it opens at the pointer when that is over a page, else where a
   * page was last clicked, else at the end of the page in view. An empty text box becomes
   * the prompt; a text box with text in it gets the prompt right after it.
   */
  function writeCode(pointer = null) {
    const doc = app.getDoc();
    if (!doc) return;
    clearTimeout(insertTimer); // a click about to open a text box gives way
    if (editing && editing.mode !== 'text') {
      input.focus({ preventScroll: true });
      return;
    }
    const program = !editing && pointer ? programUnder(pointer) : null;
    if (program) {
      changeCode(program);
      return;
    }
    if (editing && !input.value.trim()) {
      setMode('code');
      return;
    }
    if (editing) {
      const found = findBlock(doc, editing.blockId);
      const next = found ? doc.sections[found.sectionIndex].blocks[found.blockIndex + 1] : null;
      insertAt(found ? { sectionIndex: found.sectionIndex, beforeId: next?.id ?? null } : null, 'code');
      return;
    }
    const point = pointer ? pointUnder(pointer) : null;
    const anchor = (point && anchorAt(point))
      ?? (resolveAnchor(lastAnchor) ? lastAnchor : null)
      ?? anchorAt(app.defaultPoint());
    insertAt(anchor, 'code');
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
    if (editing.mode !== 'text') {
      showHint(null); // just the blinking caret
      return;
    }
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

  function sendCodeRequest() {
    const prompt = input.value.trim();
    if (!prompt) return;
    const { blockId, mode, targetId } = editing;
    detach();
    if (mode === 'change') app.runChange(blockId, prompt, targetId);
    else app.runPrompt(blockId, prompt);
  }

  function onKeyDown(event) {
    if (!editing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    if (editing.mode !== 'text') {
      event.preventDefault();
      sendCodeRequest();
      return;
    }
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
    const { mode } = editing;
    input.className = `editor-input f-${style.family}${style.bold ? ' b' : ''}${style.italic ? ' i' : ''}${mode === 'text' ? '' : ' code-prompt'}`;
    input.setAttribute('aria-label', LABELS[mode]);
    input.placeholder = mode === 'change' ? CHANGE_PLACEHOLDER : '';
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
    if (!block || !els.length || app.rotation()) {
      hideTools();
      return;
    }
    clearTimeout(hideTimer);
    setHover(blockId);
    fillTools(blockId, toolsFor(block, app.isRunning(blockId)));
    tools.hidden = false;
    // Right of the page; inside its right edge when the page fills the window.
    const page = rectIn(els[0].closest('.page'), stage);
    const outside = page.right + TOOLBAR_GAP_PX;
    const fits = outside + tools.offsetWidth <= stage.clientWidth - 4;
    tools.style.left = px(fits ? outside : page.right - tools.offsetWidth - TOOLBAR_GAP_PX);
    tools.style.top = px(rectIn(els[0], stage).top);
  }

  function runTool(action, blockId) {
    if (action === 'stop') {
      app.stop(blockId);
      return;
    }
    if (action === 'copy') {
      app.copyCode(blockId);
      return;
    }
    if (action === 'convert') {
      makeEditable(blockId);
      return;
    }
    if (action === 'change') {
      changeCode(blockId);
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
    for (const el of pagesEl.querySelectorAll('.item.editing, .item.running, .item.change-target')) {
      el.classList.remove('editing', 'running', 'caret', 'change-target');
    }
    if (editing) for (const el of blockElements(pagesEl, editing.blockId)) el.classList.add('editing');
    const target = editing?.mode === 'change' ? app.codeTarget(editing.targetId) : null;
    for (const id of target?.ids ?? []) for (const el of blockElements(pagesEl, id)) el.classList.add('change-target');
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

  /** Forgets everything about the document that was open (another one is opening). */
  function reset() {
    clearTimeout(insertTimer);
    insertTimer = null;
    press = null;
    lastAnchor = null;
    close();
    hideTools();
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
  document.addEventListener('mouseup', onMouseUp);
  pagesEl.addEventListener('mouseover', onMouseOver);
  pagesEl.addEventListener('mouseout', (event) => {
    if (!event.relatedTarget?.closest?.('.block-tools')) scheduleHide();
  });
  tools.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  tools.addEventListener('mouseleave', scheduleHide);
  tools.addEventListener('mousedown', (event) => event.preventDefault());
  tools.addEventListener('click', onToolClick);
  window.addEventListener('resize', afterRender);

  return { open, close, reset, afterRender, writeCode, isEditing: () => Boolean(editing) };
}
