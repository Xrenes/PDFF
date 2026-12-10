// The document PDFF opens when it starts with nothing else to open: a handout converted
// once to .pdff with `npm run start-doc -- <file.pdf>`, kept in extension/samples/.
// It is optional: without it PDFF starts on the welcome screen.

export const START_INDEX = 'samples/start.json';
const SAFE_NAME = /^[\w .()-]+\.pdff?$/i;

function extensionUrl(path) {
  return globalThis.chrome?.runtime?.getURL?.(path) ?? `../${path}`;
}

/** The name of the start document, or null when PDFF has none. */
export async function startDocumentName(fetchImpl = globalThis.fetch?.bind(globalThis)) {
  try {
    const response = await fetchImpl(extensionUrl(START_INDEX));
    if (!response.ok) return null;
    const { file } = await response.json();
    return typeof file === 'string' && SAFE_NAME.test(file) ? file : null;
  } catch {
    return null; // not bundled, or unreadable: there is no start document
  }
}

/** The start document's name and bytes, or null when PDFF has none. */
export async function loadStartDocument(fetchImpl = globalThis.fetch?.bind(globalThis)) {
  const name = await startDocumentName(fetchImpl);
  if (!name) return null;
  try {
    const response = await fetchImpl(extensionUrl(`samples/${name}`));
    return response.ok ? { name, bytes: new Uint8Array(await response.arrayBuffer()) } : null;
  } catch {
    return null;
  }
}
