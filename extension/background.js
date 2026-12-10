// The toolbar button opens the small PDFF window (the launcher). Local .pdff files that
// Chrome would otherwise only download (for example a .pdff dragged into a tab) open in
// the editor.
const APP_PAGE = 'app/index.html';
const LAUNCHER_PAGE = 'launcher/launcher.html';
const LAUNCHER_SIZE = Object.freeze({ width: 440, height: 640 });

function openApp(fileUrl = null) {
  const query = fileUrl ? `?file=${encodeURIComponent(fileUrl)}` : '';
  return chrome.tabs.create({ url: chrome.runtime.getURL(`${APP_PAGE}${query}`) });
}

/** Where the launcher goes: centred on the browser window in use, a little above the middle. */
async function launcherPlace() {
  try {
    const win = await chrome.windows.getLastFocused();
    if (![win?.left, win?.top, win?.width, win?.height].every(Number.isFinite)) return {};
    return {
      left: Math.round(win.left + (win.width - LAUNCHER_SIZE.width) / 2),
      top: Math.round(win.top + Math.max(40, (win.height - LAUNCHER_SIZE.height) / 3)),
    };
  } catch {
    return {}; // no browser window yet: Chrome picks the place
  }
}

/** Opens the launcher window, or brings it to the front when it is already open. */
async function openLauncher() {
  const url = chrome.runtime.getURL(LAUNCHER_PAGE);
  try {
    const [open] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
    if (open) {
      await chrome.windows.update(open.windowId, { focused: true });
      return;
    }
  } catch {
    // an older Chrome without getContexts: open another one
  }
  const launcher = { url, type: 'popup', focused: true, ...LAUNCHER_SIZE };
  try {
    await chrome.windows.create({ ...launcher, ...(await launcherPlace()) });
  } catch {
    await chrome.windows.create(launcher); // that spot is off screen (say, a monitor was unplugged): Chrome picks one
  }
}

function localPdffPath(url) {
  try {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname);
    return parsed.protocol === 'file:' && /\.pdff$/i.test(path) ? path : null;
  } catch {
    return null; // not a URL at all
  }
}

function samePath(a, b) {
  const normal = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  return normal(a) === normal(b);
}

/** The "download" is only a copy of a file already on disk: stop it and tidy up. */
async function dropCopy(id, sourcePath) {
  try {
    await chrome.downloads.cancel(id);
  } catch (error) {
    console.warn('PDFF: could not cancel the copy', error);
  }
  const [item] = await chrome.downloads.search({ id });
  const isCopy = item?.state === 'complete' && item.exists && !samePath(item.filename, sourcePath);
  if (isCopy) await chrome.downloads.removeFile(id);
  await chrome.downloads.erase({ id });
}

chrome.action.onClicked.addListener(() => {
  openLauncher().catch((error) => {
    console.warn('PDFF: could not open its window', error);
    openApp();
  });
});

chrome.downloads.onCreated.addListener((item) => {
  const url = item.finalUrl || item.url;
  const sourcePath = localPdffPath(url);
  if (!sourcePath) return;
  openApp(url);
  dropCopy(item.id, sourcePath).catch((error) => console.warn('PDFF: could not tidy up the download', error));
});
