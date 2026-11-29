// ../workbench-ui/src/broadcast-attachment-cache.ts
var databaseName = "dsh-multipane-attachments";
var storeName = "broadcasts";
var attachmentCachePolicy = Object.freeze({
  maxAge: 30 * 24 * 60 * 60 * 1e3,
  maxEntries: 48,
  maxBytes: 128 * 1024 * 1024
});
var { maxAge, maxEntries, maxBytes } = attachmentCachePolicy;
var override;
function setBroadcastAttachmentCache(cache) {
  override = cache;
}
var browser = globalThis;
function openCache() {
  return new Promise((resolve, reject) => {
    const { indexedDB } = browser;
    if (!indexedDB) return reject(new Error("IndexedDB unavailable"));
    const request = indexedDB.open(databaseName, 1);
    let finished = false;
    const fail = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(new Error("Could not open attachment cache"));
    };
    const timer = setTimeout(fail, 3e3);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, { keyPath: "id" }).createIndex("createdAt", "createdAt");
    };
    request.onsuccess = () => {
      if (finished) return request.result.close();
      finished = true;
      clearTimeout(timer);
      resolve(request.result);
    };
    request.onerror = request.onblocked = fail;
  });
}
async function saveBroadcastAttachments(files, cacheId) {
  const bytes = files.reduce((total, { file }) => total + file.size, 0);
  if (!files.length || bytes > maxBytes) return;
  let database;
  try {
    const id = cacheId ?? browser.crypto?.randomUUID();
    if (!id) return;
    if (override) {
      await override.save(id, files);
      return id;
    }
    const createdAt = Date.now();
    database = await openCache();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, "readwrite");
      const store = transaction.objectStore(storeName);
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
      store.put({ id, createdAt, bytes, files });
      let kept = 1;
      let keptBytes = bytes;
      const scan = store.index("createdAt").openCursor(void 0, "prev");
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (!cursor) return;
        const entry = cursor.value;
        if (entry.id !== id) {
          if (entry.createdAt < createdAt - maxAge || kept >= maxEntries || keptBytes + entry.bytes > maxBytes) {
            cursor.delete();
          } else {
            kept++;
            keptBytes += entry.bytes;
          }
        }
        cursor.continue();
      };
    });
    return id;
  } catch {
    return void 0;
  } finally {
    database?.close();
  }
}
async function loadBroadcastAttachments(id) {
  let database;
  try {
    if (override) return await override.load(id);
    database = await openCache();
    const entry = await new Promise((resolve, reject) => {
      const request = database.transaction(storeName).objectStore(storeName).get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (entry && entry.createdAt >= Date.now() - maxAge && entry.files.length) return entry.files;
  } catch {
  } finally {
    database?.close();
  }
}

export {
  attachmentCachePolicy,
  setBroadcastAttachmentCache,
  saveBroadcastAttachments,
  loadBroadcastAttachments
};
