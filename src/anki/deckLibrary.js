// Remembers previously opened decks by *file handle*, not by copying their
// bytes — re-reading the actual file from disk each time avoids doubling
// storage use for large decks (a real concern raised for a naive "cache the
// file content" approach). FileSystemFileHandle is structured-cloneable
// specifically to support storing it in IndexedDB like this.
//
// Requires the File System Access API, which isn't universal (good desktop
// Chrome/Edge support, partial on Android Chrome, none on iOS Safari/Firefox).
// Everything here degrades to "do nothing" where it's unsupported — callers
// fall back to the plain <input type="file"> flow in that case.
const DB_NAME = 'language-listen';
const STORE_NAME = 'decks';

export const isFileSystemAccessSupported = typeof window !== 'undefined' && 'showOpenFilePicker' in window;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: 'deckHash' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// deckHash doubles as the dedup key — re-opening the same file again just
// overwrites its existing entry (updated lastOpened) instead of duplicating it.
export async function saveDeckHandle({ deckHash, handle, name, cardCount }) {
  if (!isFileSystemAccessSupported || !deckHash) return;
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({ deckHash, handle, name, cardCount, lastOpened: Date.now() });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export async function listSavedDecks() {
  if (!isFileSystemAccessSupported) return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result.sort((a, b) => b.lastOpened - a.lastOpened));
    request.onerror = () => reject(request.error);
  });
}

export async function removeSavedDeck(deckHash) {
  if (!isFileSystemAccessSupported) return;
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(deckHash);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
