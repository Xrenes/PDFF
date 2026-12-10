// The PDFF window, opened by the toolbar button: the Groq key, the PDF to open (a typed
// path, or Browse…), the text format, and Done, which opens the PDF in a new tab and
// follows how converting it goes. Nothing is uploaded anywhere.
import { loadSettings, saveSettings, validateSettings } from '../app/settings.js';
import { putFile } from '../app/handoff.js';
import { fileKind, nameFromUrl } from '../app/files.js';
import { pathToFileUrl } from '../core/paths.js';

const APP_PAGE = 'app/index.html';
const CLOSE_AFTER_MS = 900;
const QUIET_MS = 45000; // no news from the tab for this long: stop waiting for it

const $ = (id) => document.getElementById(id);

let settings = validateSettings(null);
let picked = null; // the File chosen with Browse… (or dropped on the window)
let fileAccess = false;
let job = null; // { id, windowId, tabId } of the tab being opened
let quietTimer = null;

// ----- small helpers -----

function setStatus(text, kind = 'info') {
  $('status').textContent = text ?? '';
  $('status').dataset.kind = kind;
}

/** fraction 0..1; 'waiting' while nothing can be measured; null hides the bar. */
function setProgress(fraction) {
  const bar = $('progress');
  bar.hidden = fraction === null;
  bar.classList.toggle('waiting', fraction === 'waiting');
  $('progress-bar').style.width = typeof fraction === 'number' ? `${Math.round(fraction * 100)}%` : '';
}

function setWorking(working) {
  for (const id of ['done', 'browse', 'api-key', 'pdf-path', 'font-family', 'font-size']) $(id).disabled = working;
}

function markInvalid(id) {
  for (const field of ['api-key', 'pdf-path']) $(field).removeAttribute('aria-invalid');
  if (id) {
    $(id).setAttribute('aria-invalid', 'true');
    $(id).focus();
  }
}

async function hasFileAccess() {
  try {
    return Boolean(await chrome.extension.isAllowedFileSchemeAccess());
  } catch {
    return false;
  }
}

function sizeText(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ----- the form -----

function readSettings() {
  return validateSettings({
    ...settings,
    apiKey: $('api-key').value,
    fontFamily: $('font-family').value,
    fontSize: Number($('font-size').value),
  });
}

function fillForm() {
  $('api-key').value = settings.apiKey;
  $('font-family').value = settings.fontFamily;
  const size = String(settings.fontSize || 0);
  if (![...$('font-size').options].some((o) => o.value === size)) {
    $('font-size').append(new Option(`${size} pt`, size)); // a size set on the settings page
  }
  $('font-size').value = size;
}

/** Saves what the form holds; quietly, as soon as a field changes. */
async function remember() {
  try {
    settings = await saveSettings(readSettings());
  } catch (error) {
    setStatus(`Could not save: ${error.message}`, 'error');
  }
}

function usePicked(file) {
  if (!fileKind(file.name)) {
    setStatus('Choose a .pdf or .pdff file.', 'error');
    return;
  }
  picked = file;
  $('pdf-path').value = file.name;
  $('path-help').textContent = `Picked ${file.name} (${sizeText(file.size)}). Nothing is uploaded.`;
  $('access-help').hidden = true;
  markInvalid(null);
  setStatus('');
}

function onPathInput() {
  if (picked && $('pdf-path').value !== picked.name) {
    picked = null;
    $('path-help').textContent = 'Nothing is uploaded: PDFF reads the file on this computer.';
  }
  $('access-help').hidden = fileAccess || picked !== null || !$('pdf-path').value.trim();
  markInvalid(null);
}

/** What the viewer tab should open: {handoff} for a picked file, {file} for a typed path. */
async function chooseSource() {
  const text = $('pdf-path').value.trim();
  if (picked && text === picked.name) return { handoff: await putFile(picked) };
  if (!text) throw Object.assign(new Error('Choose a PDF with Browse…, or paste its full path.'), { field: 'pdf-path' });
  const url = pathToFileUrl(text);
  if (!url) {
    const hint = text.startsWith('~')
      ? 'Write the whole path, like /home/you/Desktop/lab.pdf (without ~).'
      : 'That is not a full path to a file. For example: C:\\Users\\you\\Downloads\\lab.pdf';
    throw Object.assign(new Error(hint), { field: 'pdf-path' });
  }
  if (!fileKind(nameFromUrl(url))) throw Object.assign(new Error('The path must end in .pdf or .pdff.'), { field: 'pdf-path' });
  fileAccess = await hasFileAccess();
  if (!fileAccess) {
    $('access-help').hidden = false;
    throw Object.assign(new Error('Chrome does not let PDFF open typed paths yet (see below).'), { field: 'pdf-path' });
  }
  return { file: url };
}

/** Opens a tab in the last browser window used (not in this small window). */
async function openTab(url) {
  let win = null;
  try {
    win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
  } catch {
    win = null; // no normal window is open
  }
  if (win?.id !== undefined && win.type === 'normal') {
    const tab = await chrome.tabs.create({ windowId: win.id, url, active: true });
    return { windowId: win.id, tabId: tab.id };
  }
  const created = await chrome.windows.create({ url, type: 'normal', focused: false });
  return { windowId: created.id, tabId: created.tabs?.[0]?.id };
}

function stopFollowing() {
  clearTimeout(quietTimer);
  job = null;
  setWorking(false);
}

function expectNews() {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    stopFollowing();
    setProgress(null);
    setStatus('The PDF is opening in a new tab. Look there.', 'info');
  }, QUIET_MS);
}

async function onDone(event) {
  event.preventDefault();
  if (job) return;
  markInvalid(null);
  if (!$('api-key').value.trim()) {
    setStatus('Paste your Groq API key first: the AI needs it to write.', 'error');
    markInvalid('api-key');
    return;
  }
  setWorking(true);
  setStatus('Opening…');
  setProgress('waiting');
  try {
    const source = await chooseSource();
    await remember();
    const id = crypto.randomUUID();
    const query = new URLSearchParams({ ...source, job: id });
    job = { id, windowId: null, tabId: null };
    Object.assign(job, await openTab(chrome.runtime.getURL(`${APP_PAGE}?${query}`)));
    expectNews();
  } catch (error) {
    stopFollowing();
    setProgress(null);
    setStatus(error.message, 'error');
    if (error.field) markInvalid(error.field);
  }
}

// ----- news from the viewer tab -----

async function finish(pages) {
  const { windowId, tabId } = job;
  stopFollowing();
  setProgress(1);
  setStatus(`Opened${pages ? `: ${pages} page${pages === 1 ? '' : 's'}` : ''}.`, 'ok');
  try {
    if (tabId !== undefined && tabId !== null) await chrome.tabs.update(tabId, { active: true });
    if (windowId !== null) await chrome.windows.update(windowId, { focused: true });
    const self = await chrome.windows.getCurrent();
    if (self.type === 'popup') setTimeout(() => window.close(), CLOSE_AFTER_MS);
  } catch {
    // the tab or window was closed meanwhile: nothing left to show
  }
}

function onMessage(message) {
  if (!job || message?.job !== job.id) return;
  if (message.type === 'pdff-progress' && message.total > 0) {
    setProgress(message.n / message.total);
    setStatus(`Converting page ${message.n} of ${message.total}…`);
    expectNews();
  } else if (message.type === 'pdff-opened') {
    finish(message.pages);
  } else if (message.type === 'pdff-failed') {
    stopFollowing();
    setProgress(null);
    if (message.access) $('access-help').hidden = false;
    setStatus(message.message || 'The file could not be opened.', 'error');
  }
}

// ----- wiring -----

function bindDrop() {
  document.addEventListener('dragover', (event) => {
    if ([...(event.dataTransfer?.types ?? [])].includes('Files')) event.preventDefault();
  });
  document.addEventListener('drop', (event) => {
    const [file] = event.dataTransfer?.files ?? [];
    if (!file) return;
    event.preventDefault();
    usePicked(file);
  });
}

function bind() {
  $('launch-form').addEventListener('submit', onDone);
  $('toggle-key').addEventListener('click', () => {
    const field = $('api-key');
    const show = field.type === 'password';
    field.type = show ? 'text' : 'password';
    $('toggle-key').setAttribute('aria-pressed', String(show));
    $('toggle-key').setAttribute('aria-label', show ? 'Hide the key' : 'Show the key');
    $('toggle-key').title = show ? 'Hide the key' : 'Show the key';
  });
  $('browse').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (event) => {
    const [file] = event.target.files ?? [];
    event.target.value = '';
    if (file) usePicked(file);
  });
  $('pdf-path').addEventListener('input', onPathInput);
  for (const id of ['api-key', 'font-family', 'font-size']) $(id).addEventListener('change', remember);
  $('open-extensions').addEventListener('click', () => {
    chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
  });
  $('more-settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('open-editor').addEventListener('click', () => openTab(chrome.runtime.getURL(APP_PAGE)));
  chrome.runtime.onMessage.addListener(onMessage);
  // Coming back after turning on file access: check again.
  window.addEventListener('focus', async () => {
    fileAccess = await hasFileAccess();
    onPathInput();
  });
  bindDrop();
}

async function start() {
  bind();
  [settings, fileAccess] = await Promise.all([loadSettings(), hasFileAccess()]);
  fillForm();
  (settings.apiKey ? $('pdf-path') : $('api-key')).focus();
}

start().catch((error) => setStatus(`PDFF could not start: ${error.message}`, 'error'));
