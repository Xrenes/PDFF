// Hands a file picked in the launcher window to the viewer tab. Both are pages of this
// extension, so they share its IndexedDB: the launcher stores the File under a random
// id, the viewer takes it (and deletes it) once. Nothing leaves this computer.
const DB_NAME = 'pdff-handoff';
const STORE = 'files';
const MAX_AGE_MS = 10 * 60 * 1000; // files nobody took (a tab closed too early) are dropped

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('The file could not be passed on.'));
  });
}

/** Runs `work(store)` in one transaction; resolves with what it returns once that is done. */
async function withStore(mode, work) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      let result;
      Promise.resolve(work(tx.objectStore(STORE))).then((value) => {
        result = value;
      }, reject);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('The file could not be passed on.'));
      tx.onabort = () => reject(tx.error ?? new Error('The file could not be passed on.'));
    });
  } finally {
    db.close();
  }
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Stores a File for the viewer and returns the id to open it with (?handoff=<id>). */
export async function putFile(file, now = Date.now()) {
  const id = crypto.randomUUID();
  await withStore('readwrite', (store) => {
    store.put({ file, at: now }, id);
    const old = store.openCursor();
    old.onsuccess = () => {
      const cursor = old.result;
      if (!cursor) return;
      if (now - (cursor.value?.at ?? 0) > MAX_AGE_MS) cursor.delete();
      cursor.continue();
    };
  });
  return id;
}

/** Takes the File stored under `id` (it is deleted at once); null when there is none. */
export async function takeFile(id) {
  if (typeof id !== 'string' || !id) return null;
  const record = await withStore('readwrite', async (store) => {
    const found = await request(store.get(id));
    store.delete(id);
    return found;
  });
  return record?.file instanceof Blob ? record.file : null;
}
