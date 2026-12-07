import { store, getSyncValue, setSyncValue } from './db.js';
import * as drive from './drive.js';

const INDEX = 'index.json';
const nameFor = {
  subject: () => 'subjects.json',
  note: (id) => 'note-' + id + '.json',
  ann: (id) => 'ann-' + id + '.json',
  doc: (id) => 'doc-' + id,
};

let syncTimer = null;
let syncing = false;
export const syncLog = [];

function log(msg) {
  syncLog.unshift({ t: Date.now(), msg });
  if (syncLog.length > 30) syncLog.pop();
  document.dispatchEvent(new CustomEvent('zvezek-sync', { detail: { msg, done: false } }));
}

function done(ok) {
  document.dispatchEvent(new CustomEvent('zvezek-sync', { detail: { done: true, ok } }));
}

export function schedule(delayMs = 4000) {
  if (!drive.getClientId()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(false).catch(() => {}), delayMs);
}

function meta(record) {
  return { id: record.id, updatedAt: record.updatedAt || 0 };
}

async function localIndex() {
  const [subjects, notes, docs, anns, tombstones] = await Promise.all([
    store.all('subjects'),
    store.all('notes'),
    store.all('documents'),
    store.all('annotations'),
    getSyncValue('tombstones', []),
  ]);
  return {
    revision: Date.now(),
    subjects: subjects.map(meta),
    notes: notes.map((n) => ({ id: n.id, subjectId: n.subjectId, title: n.title, updatedAt: n.updatedAt || 0 })),
    docs: docs.map((d) => ({ id: d.id, subjectId: d.subjectId, name: d.name, type: d.type, mime: d.mime, size: d.size, createdAt: d.createdAt, updatedAt: d.updatedAt || d.createdAt || 0 })),
    anns: anns.map(meta),
    deleted: tombstones,
  };
}

async function mergeLayerPages(local, remote) {
  const pages = {};
  const idxs = new Set([...Object.keys(local?.pages || {}), ...Object.keys(remote?.pages || {})]);
  for (const i of idxs) {
    const L = local?.pages?.[i] || { layers: [], deleted: [] };
    const R = remote?.pages?.[i] || { layers: [], deleted: [] };
    const delMap = {};
    for (const d of [...(L.deleted || []), ...(R.deleted || [])]) {
      if (!delMap[d.id] || d.updatedAt > delMap[d.id].updatedAt) delMap[d.id] = d;
    }
    const byId = {};
    for (const l of L.layers || []) byId[l.id] = { layer: l, src: 'L' };
    for (const l of R.layers || []) {
      if (!byId[l.id] || (l.updatedAt || 0) > (byId[l.id].layer.updatedAt || 0)) {
        byId[l.id] = { layer: l, src: byId[l.id] ? 'M' : 'R' };
      } else {
        byId[l.id].src = byId[l.id].src === 'L' ? 'M' : byId[l.id].src;
      }
    }
    const layers = [];
    for (const l of L.layers || []) {
      const id = l.id;
      if (delMap[id] && delMap[id].updatedAt > (byId[id]?.layer.updatedAt || 0)) continue;
      layers.push(byId[id].layer);
      delete byId[id];
    }
    for (const id of Object.keys(byId)) {
      if (delMap[id] && delMap[id].updatedAt > (byId[id].layer.updatedAt || 0)) continue;
      layers.push(byId[id].layer);
    }
    pages[i] = { layers, deleted: Object.values(delMap) };
  }
  return pages;
}

export async function syncNow(interactive = true) {
  if (syncing) return;
  syncing = true;
  try {
    log('Povezujem z Google Drive…');
    await drive.ensureToken(interactive);
    const files = await drive.list();
    let remoteIndex = null;
    if (files[INDEX]) {
      try { remoteIndex = JSON.parse(await drive.downloadText(files[INDEX].id)); }
      catch { remoteIndex = null; }
    }
    const li = await localIndex();
    const tomb = new Map();
    for (const t of [...(remoteIndex?.deleted || []), ...li.deleted]) {
      if (!tomb.has(t.id) || t.updatedAt > tomb.get(t.id).updatedAt) tomb.set(t.id, t);
    }
    const mergedTombstones = [...tomb.values()];
    const fileIds = { ...files };

    for (const s of li.subjects) {
      if (tomb.has(s.id)) continue;
      const r = remoteIndex?.subjects?.find((x) => x.id === s.id);
      if (!r || s.updatedAt > r.updatedAt) {
        const rec = (await store.all('subjects')).find((x) => x.id === s.id);
        fileIds[nameFor.subject()] = await drive.upload(nameFor.subject(), JSON.stringify(rec), 'application/json', fileIds[nameFor.subject()]);
        log('Predmeti: poslani na Drive');
      }
    }
    const remoteSubjectsFile = remoteIndex?.subjects?.length ? fileIds[nameFor.subject()] : null;
    if (remoteSubjectsFile) {
      const needPull = remoteIndex.subjects.some((r) => {
        const l = li.subjects.find((x) => x.id === r.id);
        return (!l && !tomb.has(r.id)) || (l && r.updatedAt > l.updatedAt);
      });
      if (needPull) {
        const recs = JSON.parse(await drive.downloadText(remoteSubjectsFile));
        for (const rec of recs) await store.put('subjects', rec);
        log('Predmeti: preneseni z Drive');
      }
    }

    for (const n of li.notes) {
      if (tomb.has(n.id)) continue;
      const r = remoteIndex?.notes?.find((x) => x.id === n.id);
      if (!r || n.updatedAt > r.updatedAt) {
        const rec = (await store.all('notes')).find((x) => x.id === n.id);
        fileIds[nameFor.note(n.id)] = await drive.upload(nameFor.note(n.id), JSON.stringify(rec), 'application/json', fileIds[nameFor.note(n.id)]);
        log('Zapisek "' + n.title + '": poslan');
      }
    }
    for (const r of (remoteIndex?.notes || [])) {
      if (tomb.has(r.id)) continue;
      const l = li.notes.find((x) => x.id === r.id);
      if (!l || r.updatedAt > l.updatedAt) {
        const text = await drive.downloadText(fileIds[nameFor.note(r.id)]);
        await store.put('notes', JSON.parse(text));
        log('Zapisek "' + r.title + '": prenesen');
      }
    }

    for (const a of li.anns) {
      if (tomb.has(a.id)) continue;
      const r = remoteIndex?.anns?.find((x) => x.id === a.id);
      if (!r || a.updatedAt > r.updatedAt) {
        const rec = (await store.all('annotations')).find((x) => x.id === a.id);
        fileIds[nameFor.ann(a.id)] = await drive.upload(nameFor.ann(a.id), JSON.stringify(rec), 'application/json', fileIds[nameFor.ann(a.id)]);
        log('Plasti: poslane');
      }
    }
    for (const r of (remoteIndex?.anns || [])) {
      if (tomb.has(r.id)) continue;
      const l = li.anns.find((x) => x.id === r.id);
      if (!l || r.updatedAt > l.updatedAt) {
        const remote = JSON.parse(await drive.downloadText(fileIds[nameFor.ann(r.id)]));
        const local = await store.get('annotations', r.id);
        if (local) {
          local.pages = await mergeLayerPages(local, remote);
          local.updatedAt = Math.max(local.updatedAt || 0, remote.updatedAt || 0, Date.now());
          await store.put('annotations', local);
        } else {
          await store.put('annotations', remote);
        }
        log('Plasti: prenesene');
        document.dispatchEvent(new CustomEvent('zvezek-ann-updated', { detail: { id: r.id } }));
      }
    }

    for (const d of li.docs) {
      if (tomb.has(d.id)) continue;
      const r = remoteIndex?.docs?.find((x) => x.id === d.id);
      if (!r || d.updatedAt > r.updatedAt) {
        const rec = (await store.all('documents')).find((x) => x.id === d.id);
        fileIds[nameFor.doc(d.id)] = await drive.upload(nameFor.doc(d.id), rec.blob, rec.mime || 'application/octet-stream', fileIds[nameFor.doc(d.id)]);
        log('Dokument "' + d.name + '": poslan');
      }
    }
    for (const r of (remoteIndex?.docs || [])) {
      if (tomb.has(r.id)) continue;
      const l = li.docs.find((x) => x.id === r.id);
      if (!l || r.updatedAt > l.updatedAt) {
        const blob = await drive.downloadBlob(fileIds[nameFor.doc(r.id)]);
        await store.put('documents', { ...r, blob });
        if (!l) log('Dokument "' + r.name + '": prenesen');
        document.dispatchEvent(new CustomEvent('zvezek-ann-updated', { detail: { id: r.id } }));
      }
    }

    for (const t of mergedTombstones) {
      const kinds = { note: 'notes', ann: 'annotations', doc: 'documents', subject: 'subjects' };
      if (kinds[t.kind]) await store.delete(kinds[t.kind], t.id);
      if (fileIds[nameFor.doc(t.id)] && t.kind === 'doc') {
        await drive.remove(fileIds[nameFor.doc(t.id)]).catch(() => {});
      }
    }

    const merged = {
      ...li,
      subjects: await (async () => (await store.all('subjects')).map(meta))(),
      notes: await (async () => (await store.all('notes')).map((n) => ({ id: n.id, subjectId: n.subjectId, title: n.title, updatedAt: n.updatedAt || 0 })))(),
      docs: await (async () => (await store.all('documents')).map((d) => ({ id: d.id, subjectId: d.subjectId, name: d.name, type: d.type, mime: d.mime, size: d.size, createdAt: d.createdAt, updatedAt: d.updatedAt || d.createdAt || 0 })))(),
      anns: await (async () => (await store.all('annotations')).map(meta))(),
      deleted: mergedTombstones,
    };
    fileIds[INDEX] = await drive.upload(INDEX, JSON.stringify(merged), 'application/json', fileIds[INDEX]);
    await setSyncValue('tombstones', mergedTombstones);
    await setSyncValue('lastSync', Date.now());
    log('Sinhronizacija končana.');
    done(true);
  } catch (e) {
    log('Napaka: ' + e.message);
    done(false);
    if (interactive) throw e;
  } finally {
    syncing = false;
  }
}

export async function addTombstone(kind, id) {
  const t = await getSyncValue('tombstones', []);
  t.push({ kind, id, updatedAt: Date.now() });
  await setSyncValue('tombstones', t);
  schedule(2000);
}
