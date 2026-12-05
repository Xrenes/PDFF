// Reading and writing files: the File System Access API when Chrome allows it,
// a normal download otherwise.

const KINDS = Object.freeze({ pdf: 'pdf', pdff: 'pdff' });
const BLOB_URL_LIFETIME_MS = 60_000;

/** 'pdf' | 'pdff' | null, judged by the file extension. */
export function fileKind(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name ?? '').trim());
  return match ? KINDS[match[1].toLowerCase()] ?? null : null;
}

/** File name without folders and without its extension ("a/b/Lab 3.pdf" -> "Lab 3"). */
export function baseName(name) {
  const file = String(name ?? '').split(/[\\/]/).pop() ?? '';
  return file.replace(/\.[^.]*$/, '').trim() || 'document';
}

/** The decoded file name at the end of a URL, or '' when it is not a URL. */
export function nameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
  } catch {
    return '';
  }
}

export function downloadBytes(bytes, name, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_LIFETIME_MS);
}

async function writeToHandle(handle, bytes) {
  const writable = await handle.createWritable();
  await writable.write(bytes);
  await writable.close();
}

async function mayWrite(handle) {
  if (!handle?.createWritable) return false;
  if (!handle.queryPermission) return true;
  const options = { mode: 'readwrite' };
  if ((await handle.queryPermission(options)) === 'granted') return true;
  return (await handle.requestPermission?.(options)) === 'granted';
}

async function pickSaveTarget({ name, mime, ext, description }) {
  try {
    return await window.showSaveFilePicker({
      suggestedName: name,
      types: [{ description, accept: { [mime]: [`.${ext}`] } }],
    });
  } catch (error) {
    if (error?.name === 'AbortError') return 'cancelled';
    // No user gesture left (a slow export) or pickers are blocked: download instead.
    if (error?.name === 'SecurityError' || error?.name === 'NotAllowedError') return null;
    throw error;
  }
}

/**
 * Saves bytes: into `handle` (the file it was opened from) when allowed, else to a
 * place the user picks, else as a download.
 * @returns {Promise<{saved: boolean, handle: object|null, name: string}>}
 */
export async function saveFile({ bytes, name, mime, ext, description, handle = null }) {
  if (handle && (await mayWrite(handle))) {
    await writeToHandle(handle, bytes);
    return { saved: true, handle, name: handle.name ?? name };
  }
  if (typeof window.showSaveFilePicker === 'function') {
    const picked = await pickSaveTarget({ name, mime, ext, description });
    if (picked === 'cancelled') return { saved: false, handle: null, name };
    if (picked) {
      await writeToHandle(picked, bytes);
      return { saved: true, handle: picked, name: picked.name ?? name };
    }
  }
  downloadBytes(bytes, name, mime);
  return { saved: true, handle: null, name };
}

/**
 * Asks for a PDF or .pdff. Returns {file, handle}, or null when cancelled or when the
 * plain file input was used instead (its change listener takes over).
 */
export async function pickFile(fallbackInput) {
  if (typeof window.showOpenFilePicker !== 'function') {
    fallbackInput.click();
    return null;
  }
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{
        description: 'PDF or PDFF',
        accept: { 'application/pdf': ['.pdf'], 'application/x-pdff': ['.pdff'] },
      }],
    });
    return { file: await handle.getFile(), handle };
  } catch (error) {
    if (error?.name === 'AbortError') return null;
    throw error;
  }
}

/** Reads a local file: URL. Needs "Allow access to file URLs" for the extension. */
export function readFileUrl(url) {
  return new Promise((resolve, reject) => {
    if (!/^file:/i.test(String(url))) {
      reject(new Error('Only local files can be opened this way.'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.onload = () => {
      const ok = xhr.response instanceof ArrayBuffer && xhr.response.byteLength > 0;
      if (ok) resolve(new Uint8Array(xhr.response));
      else reject(new Error('The file could not be read.'));
    };
    xhr.onerror = () => reject(new Error('The file could not be read.'));
    xhr.send();
  });
}
