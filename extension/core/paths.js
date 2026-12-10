// Turns a file path typed or pasted by the user into a file:// URL that Chrome can read.
//   C:\Users\me\Lab 5.pdf     -> file:///C:/Users/me/Lab%205.pdf
//   "C:\Users\me\Lab 5.pdf"   (Windows' "Copy as path" adds the quotes)
//   /home/me/lab.pdf          -> file:///home/me/lab.pdf
//   \\server\share\lab.pdf    -> file://server/share/lab.pdf
//   file:///C:/x.pdf          -> kept as it is
// Relative paths and ~ cannot work: a web page never learns the current or home folder.

const QUOTED = /^(["'])([\s\S]*)\1$/;
const DRIVE = /^([a-z]):[\\/]+(.*)$/is;
const UNC = /^[\\/]{2}([a-z0-9][a-z0-9.-]*)[\\/]+(.+)$/is;

function encodePath(path) {
  return path.split(/[\\/]+/).filter(Boolean).map((part) => encodeURIComponent(part)).join('/');
}

function asUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === 'file:' ? url.href : null;
  } catch {
    return null;
  }
}

/** A file:// URL for `input`, or null when it is not a full path to a file. */
export function pathToFileUrl(input) {
  const text = String(input ?? '').trim().replace(QUOTED, '$2').trim();
  if (!text) return null;
  if (/^file:/i.test(text)) return asUrl(text);
  const drive = DRIVE.exec(text);
  if (drive) return drive[2].trim() ? asUrl(`file:///${drive[1].toUpperCase()}:/${encodePath(drive[2])}`) : null;
  const unc = UNC.exec(text);
  if (unc) return asUrl(`file://${unc[1]}/${encodePath(unc[2])}`);
  if (text.startsWith('/') && text.replace(/\/+/g, '')) return asUrl(`file:///${encodePath(text)}`);
  return null;
}
