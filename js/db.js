// Tiny IndexedDB wrapper. Everything is stored on the device only.

const DB_NAME = 'receipt-budget';
const DB_VERSION = 1;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('receipts')) {
          const s = db.createObjectStore('receipts', { keyPath: 'id' });
          s.createIndex('date', 'date');
        }
        if (!db.objectStoreNames.contains('images')) {
          db.createObjectStore('images', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const db = {
  allReceipts: () => tx('receipts', 'readonly', (s) => s.getAll()),
  getReceipt: (id) => tx('receipts', 'readonly', (s) => s.get(id)),
  putReceipt: (r) => tx('receipts', 'readwrite', (s) => s.put(r)),
  deleteReceipt: async (id) => {
    await tx('receipts', 'readwrite', (s) => s.delete(id));
    await tx('images', 'readwrite', (s) => s.delete(id));
  },
  getImage: (id) => tx('images', 'readonly', (s) => s.get(id)).then((x) => x?.blob || null),
  putImage: (id, blob) => tx('images', 'readwrite', (s) => s.put({ id, blob })),
  getSetting: (key) => tx('settings', 'readonly', (s) => s.get(key)).then((x) => x?.value),
  setSetting: (key, value) => tx('settings', 'readwrite', (s) => s.put({ key, value })),
  allSettings: async () => {
    const rows = await tx('settings', 'readonly', (s) => s.getAll());
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  },
  clearAll: async () => {
    for (const store of ['receipts', 'images']) await tx(store, 'readwrite', (s) => s.clear());
  },
};

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
