// Keeps the current sheet in the browser (IndexedDB) so a reload, a closed tab or a restart doesn't
// lose it. IndexedDB rather than localStorage: sticker artwork is stored as data URLs and alpha
// masks (Uint8Array), which quickly pass localStorage's ~5 MB and would need converting to text.
// Values go in by structured clone, so they must be plain data (no functions, DOM nodes or classes).

const DB_NAME = "cameocut5";
const STORE = "autosave";
const KEY = "current-sheet";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        let req: IDBRequest<T>;
        try {
          req = op(tx.objectStore(STORE)); // put() throws DataCloneError right away for uncloneable data
        } catch (e) {
          db.close();
          reject(e);
          return;
        }
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          reject(tx.error ?? req.error);
        };
      })
  );
}

export function saveSnapshot(snapshot: unknown): Promise<void> {
  return run("readwrite", (s) => s.put(snapshot, KEY)).then(() => undefined);
}

export function loadSnapshot(): Promise<unknown> {
  return run("readonly", (s) => s.get(KEY));
}

export function clearSnapshot(): Promise<void> {
  return run("readwrite", (s) => s.delete(KEY)).then(() => undefined);
}

/**
 * Calls `save` once things have been quiet for `delayMs`, and only when `fingerprint()` changed
 * since the last save, so panning and zooming (which also re-render) don't rewrite the artwork.
 */
export function createAutosaver(fingerprint: () => string, save: () => Promise<void>, delayMs = 800, onError?: (e: unknown) => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSaved: string | null = null;
  let enabled = false;
  return {
    /** Starts saving; until then (while a saved sheet is being restored) schedule() does nothing. */
    enable(savedFingerprint: string | null = null) {
      enabled = true;
      lastSaved = savedFingerprint;
    },
    schedule() {
      if (!enabled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const fp = fingerprint();
        if (fp === lastSaved) return;
        save().then(
          () => (lastSaved = fp),
          (e) => {
            console.warn("CameoCut5: autosave failed", e);
            onError?.(e);
          }
        );
      }, delayMs);
    },
  };
}
