const DB_NAME = 'zvezek-db';
const DB_VERSION = 2;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('subjects')) {
        db.createObjectStore('subjects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('documents')) {
        const docs = db.createObjectStore('documents', { keyPath: 'id' });
        docs.createIndex('subjectId', 'subjectId');
      }
      if (!db.objectStoreNames.contains('notes')) {
        const notes = db.createObjectStore('notes', { keyPath: 'id' });
        notes.createIndex('subjectId', 'subjectId');
      }
      if (!db.objectStoreNames.contains('annotations')) {
        db.createObjectStore('annotations', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('sync')) {
        db.createObjectStore('sync', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(storeName, mode, fn) {
  return openDb().then((db) => {
    const t = db.transaction(storeName, mode);
    const req = fn(t.objectStore(storeName));
    return reqToPromise(req);
  });
}

export const store = {
  async put(name, value) {
    await tx(name, 'readwrite', (os) => os.put(value));
    return value;
  },
  async get(name, key) {
    return tx(name, 'readonly', (os) => os.get(key));
  },
  async delete(name, key) {
    return tx(name, 'readwrite', (os) => os.delete(key));
  },
  async all(name) {
    return tx(name, 'readonly', (os) => os.getAll());
  },
};

export async function getSyncValue(key, fallback) {
  const rec = await store.get('sync', key);
  return rec ? rec.value : fallback;
}

export async function setSyncValue(key, value) {
  await store.put('sync', { key, value });
}

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

const PALETTE = ['#4f6ef7', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b', '#10b981', '#06b6d4', '#64748b'];
export function pickColor(i) {
  return PALETTE[i % PALETTE.length];
}

export async function createSubject(name, color) {
  const subjects = await store.all('subjects');
  const s = {
    id: uid(),
    name: name.trim(),
    color: color || pickColor(subjects.length),
    order: subjects.length,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await store.put('subjects', s);
  return s;
}

export function newLayer(type) {
  const base = { id: uid(), type, visible: true, updatedAt: Date.now() };
  if (type === 'text') {
    return { ...base, name: 'Tekst', content: '', x: 8, y: 6, w: 84, fontSize: 18 };
  }
  if (type === 'drawing') {
    return { ...base, name: 'Risba', strokes: [] };
  }
  return { ...base, name: 'Slika', src: '', x: 20, y: 20, w: 55 };
}

export function newNote(subjectId, docId = null, title = 'Nov zapisek') {
  return {
    id: uid(),
    subjectId,
    docId,
    title,
    viewMode: 'all',
    pages: [{ layers: [newLayer('text'), newLayer('drawing')] }],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export async function getAnnotations(docId) {
  let a = await store.get('annotations', docId);
  if (!a) {
    a = { id: docId, pages: {}, updatedAt: Date.now() };
    await store.put('annotations', a);
  }
  return a;
}

export function pageState(ann, idx) {
  if (!ann.pages[idx]) ann.pages[idx] = { layers: [], deleted: [] };
  return ann.pages[idx];
}

export async function touchAnnotations(ann) {
  ann.updatedAt = Date.now();
  await store.put('annotations', ann);
}
