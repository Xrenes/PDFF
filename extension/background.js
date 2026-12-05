// Opens the PDFF editor from the toolbar button, and opens local .pdff files that
// Chrome would otherwise only download (for example a .pdff dragged into a tab).
const APP_PAGE = 'app/index.html';

function openApp(fileUrl = null) {
  const query = fileUrl ? `?file=${encodeURIComponent(fileUrl)}` : '';
  return chrome.tabs.create({ url: chrome.runtime.getURL(`${APP_PAGE}${query}`) });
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
  openApp();
});

chrome.downloads.onCreated.addListener((item) => {
  const url = item.finalUrl || item.url;
  const sourcePath = localPdffPath(url);
  if (!sourcePath) return;
  openApp(url);
  dropCopy(item.id, sourcePath).catch((error) => console.warn('PDFF: could not tidy up the download', error));
});
