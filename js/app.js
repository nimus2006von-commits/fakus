import { store, uid, createSubject, newLayer, newNote, pickColor, getAnnotations } from './db.js';
import { DrawSurface, PEN_COLORS, A4_ASPECT, LOGICAL_WIDTH, drawStroke } from './drawing.js';
import { renderDoc } from './viewers.js';
import { openPdfEditor } from './pdfdoc.js';
import * as drive from './drive.js';
import * as sync from './sync.js';

const state = {
  subjects: [],
  notes: [],
  documents: [],
  subject: null,
  query: '',
  view: 'library',
  note: null,
  pageIndex: 0,
  activeLayerId: null,
  moveMode: false,
  tool: 'pen',
  color: PEN_COLORS[0].value,
  width: 3,
  penOnly: false,
  surfaces: new Map(),
  pageW: 800,
};

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (t) => new Date(t).toLocaleDateString('sl-SI', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtSize = (b) => (b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

let saveTimer = null;
function saveNoteNow() {
  if (!state.note) return;
  state.note.updatedAt = Date.now();
  store.put('notes', state.note).then(() => sync.schedule());
}
function saveNoteDebounced() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNoteNow, 500);
}

function subjectById(id) { return state.subjects.find((s) => s.id === id); }
function docById(id) { return state.documents.find((d) => d.id === id); }
function currentPage() { return state.note ? state.note.pages[state.pageIndex] : null; }
function activeLayer() {
  const p = currentPage();
  if (!p || !state.activeLayerId) return null;
  return p.layers.find((l) => l.id === state.activeLayerId) || null;
}

async function init() {
  [state.subjects, state.documents, state.notes] = await Promise.all([
    store.all('subjects'),
    store.all('documents'),
    store.all('notes'),
  ]);
  state.subjects.sort((a, b) => a.order - b.order);
  bindHeader();
  renderSidebar();
  showLibrary();
  trySilentSync();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

function bindHeader() {
  $('#btnHome').addEventListener('click', () => { state.subject = null; state.query = ''; $('#searchInput').value = ''; renderSidebar(); showLibrary(); });
  $('#searchInput').addEventListener('input', (e) => { state.query = e.target.value.toLowerCase(); if (state.view !== 'library') showLibrary(); else renderLibrary(); });
  $('#btnNewNote').addEventListener('click', async () => {
    const sid = await ensureSubject();
    const note = newNote(sid.id, null, 'Nov zapisek');
    await store.put('notes', note);
    state.notes.push(note);
    openNote(note.id);
  });
  $('#btnImport').addEventListener('click', () => $('#fileImport').click());
  $('#fileImport').addEventListener('change', importFiles);
  $('#fileImage').addEventListener('change', insertImageFile);
  $('#fileBackup').addEventListener('change', importBackup);
  $('#btnBackup').addEventListener('click', toggleBackupMenu);
  $('#btnSync').addEventListener('click', openSettingsModal);
  document.addEventListener('zvezek-sync', updateSyncBadge);
}

let settingsModal = null;
function openSettingsModal() {
  if (settingsModal) { settingsModal.remove(); settingsModal = null; return; }
  const ov = el('div', 'modal-ov');
  const m = el('div', 'modal');
  m.innerHTML = `
    <h3>Nastavitve in sinhronizacija</h3>
    <p class="muted">Prijava z Google računom sinhronizira zapiski, plasti in dokumente prek tvojega Google Drive (skrita mapa podatkov aplikacije, tvoj prostor 15 GB, ni stroškov).</p>
    <label class="fld">Google OAuth Client ID
      <input id="gcid" placeholder="1234567890-xxxx.apps.googleusercontent.com">
    </label>
    <p class="muted small">ID ustvariš na console.cloud.google.com → API-ji in storitve → Poverilnice → Ustvari poverilnice → ID odjemalca OAuth → Vrsta: Spletna aplikacija → Pooblaščeni izvori JavaScript: <code>${location.origin}</code>. API „Google Drive“ v projektu omogoči.
    </p>
    <div class="modal-row">
      <button id="btnSaveCid" class="btn primary">Shrani</button>
      <button id="btnSignIn" class="btn">☁ Prijava in sinhronizacija</button>
      <button id="btnSignOut" class="btn ghost">Odjava</button>
      <button id="btnCloseSettings" class="btn ghost">Zapri</button>
    </div>
    <div id="syncStatus" class="sync-status"></div>`;
  ov.appendChild(m);
  document.body.appendChild(ov);
  settingsModal = ov;
  const cid = m.querySelector('#gcid');
  cid.value = drive.getClientId();
  m.querySelector('#btnSaveCid').addEventListener('click', () => {
    drive.setClientId(cid.value);
    renderSyncStatus(m, 'ID shranjen.');
  });
  m.querySelector('#btnSignIn').addEventListener('click', async () => {
    drive.setClientId(cid.value);
    try {
      await sync.syncNow(true);
      await refreshLocalState();
      renderSyncStatus(m, 'Sinhronizirano ✓');
      renderSidebar();
      if (state.view === 'library') renderLibrary();
    } catch (e) {
      renderSyncStatus(m, 'Napaka: ' + e.message);
    }
  });
  m.querySelector('#btnSignOut').addEventListener('click', () => {
    drive.signOut();
    renderSyncStatus(m, 'Odjavljen. Lokalni podatki ostanejo na napravi.');
  });
  m.querySelector('#btnCloseSettings').addEventListener('click', closeSettingsModal);
  ov.addEventListener('click', (e) => { if (e.target === ov) closeSettingsModal(); });
  renderSyncStatus(m, drive.getClientId() ? 'Client ID nastavljen. Zadnja sinhronizacija: ' + lastSyncText() : 'Client ID še ni nastavljen.');
}

function closeSettingsModal() {
  if (settingsModal) { settingsModal.remove(); settingsModal = null; }
}

function lastSyncText() {
  const t = localStorage.getItem('zvezek-lastsync');
  return t ? new Date(+t).toLocaleString('sl-SI') : 'nikoli';
}

function renderSyncStatus(m, text) {
  const box = m.querySelector('#syncStatus');
  if (box) box.textContent = text;
}

function updateSyncBadge(e) {
  const btn = $('#btnSync');
  if (!btn) return;
  if (e.detail.done) {
    btn.classList.remove('syncing');
    if (e.detail.ok) {
      localStorage.setItem('zvezek-lastsync', String(Date.now()));
      btn.classList.add('sync-ok');
    }
  } else {
    btn.classList.add('syncing');
  }
}

async function refreshLocalState() {
  [state.subjects, state.documents, state.notes] = await Promise.all([
    store.all('subjects'),
    store.all('documents'),
    store.all('notes'),
  ]);
  state.subjects.sort((a, b) => a.order - b.order);
}

async function trySilentSync() {
  if (!drive.getClientId()) return;
  try {
    await drive.ensureToken(false);
    await sync.syncNow(false);
    localStorage.setItem('zvezek-lastsync', String(Date.now()));
    await refreshLocalState();
    renderSidebar();
    if (state.view === 'library') renderLibrary();
  } catch (_) { /* tiha sinhronizacija ni obvezna */ }
}

async function ensureSubject() {
  if (state.subject) return subjectById(state.subject);
  if (state.subjects.length) {
    state.subject = state.subjects[0].id;
    return state.subjects[0];
  }
  const s = await createSubject('Brez predmeta');
  state.subjects.push(s);
  state.subject = s.id;
  renderSidebar();
  return s;
}

function toggleBackupMenu(e) {
  e.stopPropagation();
  const menu = $('#backupMenu');
  if (!menu.hidden) { menu.hidden = true; return; }
  menu.hidden = false;
  menu.innerHTML = '';
  const mk = (label, fn) => {
    const b = el('button', 'menu-item', label);
    b.addEventListener('click', () => { menu.hidden = true; fn(); });
    menu.appendChild(b);
  };
  mk('Izvozi varnostno kopijo', exportBackup);
  mk('Uvozi varnostno kopijo', () => $('#fileBackup').click());
  const s = el('button', 'menu-item', 'Nov predmet');
  s.addEventListener('click', () => { menu.hidden = true; addSubjectDialog(); });
  menu.appendChild(s);
}
document.addEventListener('click', (e) => {
  const menu = $('#backupMenu');
  if (menu && !menu.hidden && !menu.contains(e.target)) menu.hidden = true;
});

async function addSubjectDialog() {
  const name = prompt('Ime predmeta:');
  if (!name || !name.trim()) return;
  const s = await createSubject(name);
  state.subjects.push(s);
  state.subject = s.id;
  renderSidebar();
  showLibrary();
}

function renderSidebar() {
  const sb = $('#sidebar');
  sb.innerHTML = '';
  const head = el('div', 'side-head', 'Predmeti');
  const addBtn = el('button', 'side-add', '+');
  addBtn.title = 'Nov predmet';
  addBtn.addEventListener('click', addSubjectDialog);
  head.appendChild(addBtn);
  sb.appendChild(head);

  const all = el('button', 'side-item' + (state.subject === null ? ' active' : ''), `<span class="dot all"></span>Vsi predmeti`);
  all.addEventListener('click', () => { state.subject = null; renderSidebar(); showLibrary(); });
  sb.appendChild(all);

  const counts = {};
  for (const n of state.notes) counts[n.subjectId] = (counts[n.subjectId] || 0) + 1;
  for (const d of state.documents) counts[d.subjectId] = (counts[d.subjectId] || 0) + 1;

  for (const s of state.subjects) {
    const item = el('button', 'side-item' + (state.subject === s.id ? ' active' : ''));
    item.innerHTML = `<span class="dot" style="background:${s.color}"></span><span class="side-name">${esc(s.name)}</span><span class="count">${counts[s.id] || 0}</span>`;
    item.addEventListener('click', () => { state.subject = s.id; renderSidebar(); showLibrary(); });
    item.addEventListener('dblclick', async () => {
      const name = prompt('Preimenuj predmet:', s.name);
      if (name && name.trim()) {
        s.name = name.trim();
        await store.put('subjects', s);
        renderSidebar(); showLibrary();
      }
    });
    item.addEventListener('contextmenu', async (e) => {
      e.preventDefault();
      if (!confirm(`Izbrišem predmet "${s.name}" skupaj z vsemi zapiski in dokumenti?`)) return;
      for (const n of state.notes.filter((n) => n.subjectId === s.id)) { await store.delete('notes', n.id); await sync.addTombstone('note', n.id); }
      for (const d of state.documents.filter((d) => d.subjectId === s.id)) { await store.delete('documents', d.id); await store.delete('annotations', d.id); await sync.addTombstone('doc', d.id); await sync.addTombstone('ann', d.id); }
      state.notes = state.notes.filter((n) => n.subjectId !== s.id);
      state.documents = state.documents.filter((d) => d.subjectId !== s.id);
      state.subjects = state.subjects.filter((x) => x.id !== s.id);
      await store.delete('subjects', s.id);
      await sync.addTombstone('subject', s.id);
      if (state.subject === s.id) state.subject = null;
      renderSidebar(); showLibrary();
    });
    sb.appendChild(item);
  }
}

function showLibrary() {
  state.view = 'library';
  state.note = null;
  $('#viewNote').hidden = true;
  $('#viewDoc').hidden = true;
  $('#viewLibrary').hidden = false;
  renderLibrary();
}

function notePreview(n) {
  for (const p of n.pages) for (const l of p.layers) if (l.type === 'text' && l.content) return l.content.slice(0, 120);
  return '';
}

function matchesQuery(q, note) {
  if (!q) return true;
  if (note.title.toLowerCase().includes(q)) return true;
  return note.pages.some((p) => p.layers.some((l) => l.type === 'text' && l.content && l.content.toLowerCase().includes(q)));
}

function renderLibrary() {
  const v = $('#viewLibrary');
  v.innerHTML = '';
  const subj = state.subject ? subjectById(state.subject) : null;
  const title = subj ? subj.name : 'Vsi predmeti';
  v.appendChild(el('h2', 'lib-title', esc(title) + (state.query ? ` — iskanje: "${esc(state.query)}"` : '')));

  const notes = state.notes
    .filter((n) => (!subj || n.subjectId === subj.id) && matchesQuery(state.query, n))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const docs = state.documents
    .filter((d) => (!subj || d.subjectId === subj.id) && (!state.query || d.name.toLowerCase().includes(state.query)))
    .sort((a, b) => b.createdAt - a.createdAt);

  const secN = el('div', 'lib-section', `<h3>Zapiski <span class="count">${notes.length}</span></h3>`);
  const gridN = el('div', 'card-grid');
  if (!notes.length) gridN.appendChild(el('div', 'empty', 'Ni zapiskov. Ustvari novega z gumbom »+ Zapisek«.'));
  for (const n of notes) {
    const d = n.docId ? docById(n.docId) : null;
    const subjN = subjectById(n.subjectId);
    const card = el('div', 'card note-card');
    card.innerHTML = `
      <div class="card-top"><span class="chip" style="background:${subjN ? subjN.color : '#999'}">${esc(subjN ? subjN.name : '?')}</span>
      <button class="del" title="Izbriši">×</button></div>
      <div class="card-name">${esc(n.title)}</div>
      <div class="card-sub">${esc(notePreview(n)) || '<i>brez besedila</i>'}</div>
      <div class="card-meta">${fmtDate(n.updatedAt)} · ${n.pages.length} ${n.pages.length === 1 ? 'stran' : 'strani'}${d ? ` · 📎 ${esc(d.name)}` : ''}</div>`;
    card.addEventListener('click', (e) => { if (!e.target.closest('.del')) openNote(n.id); });
    card.querySelector('.del').addEventListener('click', async () => {
      if (!confirm(`Izbrišem zapisek "${n.title}"?`)) return;
      await store.delete('notes', n.id);
      await sync.addTombstone('note', n.id);
      state.notes = state.notes.filter((x) => x.id !== n.id);
      renderLibrary();
    });
    gridN.appendChild(card);
  }
  secN.appendChild(gridN);
  v.appendChild(secN);

  const secD = el('div', 'lib-section', `<h3>Dokumenti <span class="count">${docs.length}</span></h3>`);
  const gridD = el('div', 'card-grid');
  if (!docs.length) gridD.appendChild(el('div', 'empty', 'Ni dokumentov. Uvozi PDF/Word z gumbom »+ Dokument«.'));
  const iconFor = { pdf: '📕', docx: '📘', image: '🖼️' };
  for (const d of docs) {
    const subjD = subjectById(d.subjectId);
    const card = el('div', 'card doc-card');
    card.innerHTML = `
      <div class="card-top"><span class="chip" style="background:${subjD ? subjD.color : '#999'}">${esc(subjD ? subjD.name : '?')}</span>
      <button class="del" title="Izbriši">×</button></div>
      <div class="card-name">${iconFor[d.type] || '📄'} ${esc(d.name)}</div>
      <div class="card-meta">${fmtDate(d.createdAt)} · ${fmtSize(d.size)}</div>`;
    card.addEventListener('click', (e) => { if (!e.target.closest('.del')) openDoc(d.id); });
    card.querySelector('.del').addEventListener('click', async () => {
      if (!confirm(`Izbrišem dokument "${d.name}"?`)) return;
      await store.delete('documents', d.id);
      await store.delete('annotations', d.id);
      await sync.addTombstone('doc', d.id);
      await sync.addTombstone('ann', d.id);
      state.documents = state.documents.filter((x) => x.id !== d.id);
      renderLibrary();
    });
    gridD.appendChild(card);
  }
  secD.appendChild(gridD);
  v.appendChild(secD);
}

async function importFiles(e) {
  const files = [...e.target.files];
  e.target.value = '';
  const subj = await ensureSubject();
  for (const f of files) {
    const lower = f.name.toLowerCase();
    let type = 'other';
    if (f.type === 'application/pdf' || lower.endsWith('.pdf')) type = 'pdf';
    else if (lower.endsWith('.docx')) type = 'docx';
    else if (f.type.startsWith('image/')) type = 'image';
    if (type === 'other') { alert(`Preskočim "${f.name}" — podprta so PDF, DOCX in slike.`); continue; }
    const doc = { id: uid(), subjectId: subj.id, name: f.name, type, mime: f.type, size: f.size, blob: f, createdAt: Date.now(), updatedAt: Date.now() };
    await store.put('documents', doc);
    state.documents.push(doc);
  }
  renderSidebar();
  renderLibrary();
  sync.schedule();
}

function showView(id) {
  $('#viewLibrary').hidden = id !== 'viewLibrary';
  $('#viewNote').hidden = id !== 'viewNote';
  $('#viewDoc').hidden = id !== 'viewDoc';
  state.view = id === 'viewNote' ? 'note' : id === 'viewDoc' ? 'doc' : 'library';
}

function openNote(id) {
  const note = state.notes.find((n) => n.id === id);
  if (!note) return;
  state.note = note;
  state.pageIndex = 0;
  const firstText = note.pages[0] && note.pages[0].layers.find((l) => l.type === 'text');
  state.activeLayerId = firstText ? firstText.id : note.pages[0].layers[0].id;
  buildNoteEditor();
  showView('viewNote');
}

function flushSurfaces() {
  for (const { surface, layer } of state.surfaces.values()) {
    const live = currentPage() && currentPage().layers.find((l) => l.id === layer.id);
    if (live) live.strokes = surface.exportStrokes();
  }
  state.surfaces.clear();
}

function buildNoteEditor() {
  const v = $('#viewNote');
  v.innerHTML = '';
  const n = state.note;
  const subj = subjectById(n.subjectId);
  const doc = n.docId ? docById(n.docId) : null;

  const header = el('div', 'note-header');
  const back = el('button', 'btn ghost', '← Nazaj');
  back.addEventListener('click', () => { saveNoteNow(); showLibrary(); renderSidebar(); });
  header.appendChild(back);
  const title = el('input', 'note-title');
  title.value = n.title;
  title.addEventListener('input', () => { n.title = title.value; saveNoteDebounced(); });
  header.appendChild(title);
  if (doc) {
    const link = el('button', 'chip link', '📎 ' + esc(doc.name));
    link.addEventListener('click', () => { saveNoteNow(); openDoc(doc.id); });
    header.appendChild(link);
  }
  const modeWrap = el('div', 'seg');
  const mkMode = (label, val) => {
    const b = el('button', 'seg-btn' + (n.viewMode === val ? ' active' : ''), label);
    b.addEventListener('click', () => {
      n.viewMode = val;
      modeWrap.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      renderPage();
    });
    return b;
  };
  modeWrap.appendChild(mkMode('Vse plasti', 'all'));
  modeWrap.appendChild(mkMode('Samo aktivna', 'active'));
  header.appendChild(modeWrap);
  const printBtn = el('button', 'btn ghost', '🖨 / PDF');
  printBtn.addEventListener('click', printNote);
  header.appendChild(printBtn);
  v.appendChild(header);

  const pageBar = el('div', 'page-bar');
  const prev = el('button', 'btn ghost', '‹');
  prev.addEventListener('click', () => { if (state.pageIndex > 0) { flushSurfaces(); saveNoteNow(); state.pageIndex--; renderPage(); renderPageBar(); } });
  const next = el('button', 'btn ghost', '›');
  next.addEventListener('click', () => { if (state.pageIndex < n.pages.length - 1) { flushSurfaces(); saveNoteNow(); state.pageIndex++; renderPage(); renderPageBar(); } });
  const indicator = el('span', 'page-ind', '');
  const addPage = el('button', 'btn ghost', '+ stran');
  addPage.addEventListener('click', () => {
    flushSurfaces();
    n.pages.splice(state.pageIndex + 1, 0, { layers: [newLayer('text'), newLayer('drawing')] });
    state.pageIndex++;
    state.activeLayerId = n.pages[state.pageIndex].layers[0].id;
    saveNoteNow();
    renderPage(); renderPageBar();
  });
  const delPage = el('button', 'btn ghost', '🗑 stran');
  delPage.addEventListener('click', async () => {
    if (n.pages.length === 1) { alert('Zapisek mora imeti vsaj eno stran.'); return; }
    if (!confirm('Izbrišem to stran z vsemi plastmi?')) return;
    flushSurfaces();
    n.pages.splice(state.pageIndex, 1);
    state.pageIndex = Math.min(state.pageIndex, n.pages.length - 1);
    const p = currentPage();
    state.activeLayerId = p.layers[0] ? p.layers[0].id : null;
    saveNoteNow();
    renderPage(); renderPageBar();
  });
  pageBar.append(prev, indicator, next, addPage, delPage);
  v.appendChild(pageBar);

  const body = el('div', 'note-body');
  const pageWrap = el('div', 'page-wrap');
  const page = el('div', 'page');
  page.id = 'pageEl';
  pageWrap.appendChild(page);
  body.appendChild(pageWrap);

  const tools = el('aside', 'tools');

  const toolRow = el('div', 'tool-row');
  const mkTool = (label, val, title) => {
    const b = el('button', 'tool-btn' + (state.tool === val ? ' active' : ''), label);
    b.title = title;
    b.addEventListener('click', () => {
      state.tool = val;
      toolRow.querySelectorAll('.tool-btn[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === val));
      syncSurfaceSettings();
    });
    b.dataset.tool = val;
    return b;
  };
  toolRow.appendChild(mkTool('✏️', 'pen', 'Pisalo'));
  toolRow.appendChild(mkTool('🧽', 'eraser', 'Radirka (briše poteze na aktivni risarski plasti)'));
  const undoBtn = el('button', 'tool-btn', '⟲'); undoBtn.title = 'Razveljavi'; undoBtn.addEventListener('click', () => { const s = surfaceFor(activeLayer()); if (s) s.undo(); });
  const redoBtn = el('button', 'tool-btn', '⟳'); redoBtn.title = 'Ponovi'; redoBtn.addEventListener('click', () => { const s = surfaceFor(activeLayer()); if (s) s.redo(); });
  const clearBtn = el('button', 'tool-btn', '🗑'); clearBtn.title = 'Počisti aktivno risarsko plast'; clearBtn.addEventListener('click', () => { const l = activeLayer(); const s = surfaceFor(l); if (s && confirm('Počistem vse poteze na plasti "' + l.name + '"?')) s.clear(); });
  const moveBtn = el('button', 'tool-btn' + (state.moveMode ? ' active' : ''), '✥'); moveBtn.title = 'Premikanje tekstovnih in slikovnih plasti';
  moveBtn.addEventListener('click', () => {
    state.moveMode = !state.moveMode;
    moveBtn.classList.toggle('active', state.moveMode);
    document.body.classList.toggle('moving', state.moveMode);
    renderPage();
  });
  toolRow.append(undoBtn, redoBtn, clearBtn, moveBtn);
  tools.appendChild(toolRow);

  const colors = el('div', 'color-row');
  for (const c of PEN_COLORS) {
    const b = el('button', 'swatch' + (state.color === c.value ? ' active' : ''));
    b.style.background = c.value;
    b.title = c.name;
    b.addEventListener('click', () => {
      state.color = c.value; state.tool = 'pen';
      toolRow.querySelectorAll('.tool-btn[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === 'pen'));
      colors.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('active', x === b));
      syncSurfaceSettings();
    });
    colors.appendChild(b);
  }
  tools.appendChild(colors);

  const widthRow = el('label', 'width-row', 'Debelina ');
  const width = el('input');
  width.type = 'range'; width.min = '1'; width.max = '12'; width.value = state.width;
  width.addEventListener('input', () => { state.width = +width.value; syncSurfaceSettings(); });
  widthRow.appendChild(width);
  tools.appendChild(widthRow);

  const penRow = el('label', 'pen-row');
  const penCb = el('input'); penCb.type = 'checkbox'; penCb.checked = state.penOnly;
  penCb.addEventListener('change', () => { state.penOnly = penCb.checked; syncSurfaceSettings(); });
  penRow.append(penCb, el('span', '', ' Samo S Pen / peresce (zanemari prste)'));
  tools.appendChild(penRow);

  const pngBtn = el('button', 'btn block', '⬇ Izvozi stran (PNG)');
  pngBtn.addEventListener('click', exportPagePNG);
  tools.appendChild(pngBtn);

  const layersPanel = el('div', 'layers-panel');
  const layersHead = el('div', 'layers-head', 'Plasti');
  const addWrap = el('div', 'layers-add');
  const mkAdd = (label, type, title) => {
    const b = el('button', 'btn mini', label);
    b.title = title;
    b.addEventListener('click', () => {
      const p = currentPage();
      const l = newLayer(type);
      p.layers.push(l);
      state.activeLayerId = l.id;
      saveNoteNow();
      renderPage();
    });
    return b;
  };
  const addImage = el('button', 'btn mini', '+ Slika');
  addImage.title = 'Nova slikovna plast (fotografija)';
  addImage.addEventListener('click', () => $('#fileImage').click());
  addWrap.append(mkAdd('+ Tekst', 'text', 'Nova tekstovna plast'), mkAdd('+ Risba', 'drawing', 'Nova risarska plast'), addImage);
  layersHead.appendChild(addWrap);
  layersPanel.appendChild(layersHead);
  const layersList = el('div', 'layers-list');
  layersList.id = 'layersList';
  layersPanel.appendChild(layersList);
  tools.appendChild(layersPanel);

  body.appendChild(tools);
  v.appendChild(body);

  renderPageBar();
  renderPage();

  const ro = new ResizeObserver(() => fitTextLayers());
  ro.observe(page);
}

function renderPageBar() {
  const ind = $('#viewNote .page-ind');
  if (ind) ind.textContent = `Stran ${state.pageIndex + 1} / ${state.note.pages.length}`;
}

function surfaceFor(layer) {
  if (!layer || layer.type !== 'drawing') return null;
  return state.surfaces.get(layer.id)?.surface || null;
}

function syncSurfaceSettings() {
  for (const { surface } of state.surfaces.values()) {
    surface.setTool(state.tool);
    surface.setColor(state.color);
    surface.setWidth(state.width);
    surface.setPenOnly(state.penOnly);
  }
}

function fitTextLayers() {
  const page = $('#pageEl');
  if (!page) return;
  const w = page.clientWidth;
  state.pageW = w;
  page.querySelectorAll('.layer-text').forEach((t) => {
    const layer = currentPage() && currentPage().layers.find((l) => l.id === t.dataset.layer);
    if (layer) t.style.fontSize = (layer.fontSize * (w / LOGICAL_WIDTH)).toFixed(2) + 'px';
  });
}

function renderPage() {
  flushSurfaces();
  const page = $('#pageEl');
  if (!page) return;
  page.innerHTML = '';
  const p = currentPage();
  if (!p) return;
  const layers = p.layers;

  for (const l of layers) {
    if (state.note.viewMode === 'active' && l.id !== state.activeLayerId) continue;
    if (!l.visible && state.note.viewMode === 'all') continue;

    if (l.type === 'drawing') {
      const canvas = el('canvas', 'layer layer-drawing' + (l.id === state.activeLayerId ? ' active' : ''));
      canvas.dataset.layer = l.id;
      page.appendChild(canvas);
      const surface = new DrawSurface(canvas, {
        onChange: () => { l.strokes = surface.exportStrokes(); saveNoteDebounced(); },
        onUndoPush: () => {},
      });
      surface.setTool(state.tool);
      surface.setColor(state.color);
      surface.setWidth(state.width);
      surface.setPenOnly(state.penOnly);
      state.surfaces.set(l.id, { surface, layer: l });
    } else if (l.type === 'text') {
      const t = el('div', 'layer layer-text' + (l.id === state.activeLayerId ? ' active' : ''));
      t.dataset.layer = l.id;
      t.contentEditable = state.moveMode ? 'false' : 'true';
      t.innerText = l.content || '';
      t.style.left = l.x + '%';
      t.style.top = l.y + '%';
      t.style.width = l.w + '%';
      t.setAttribute('data-ph', l.content ? '' : 'Piši tukaj…');
      t.addEventListener('input', () => { l.content = t.innerText; saveNoteDebounced(); });
      t.addEventListener('focus', () => setActiveLayer(l.id));
      bindDrag(t, l);
      page.appendChild(t);
    } else if (l.type === 'image' && l.src) {
      const img = el('img', 'layer layer-image' + (l.id === state.activeLayerId ? ' active' : ''));
      img.src = l.src;
      img.dataset.layer = l.id;
      img.style.left = l.x + '%';
      img.style.top = l.y + '%';
      img.style.width = l.w + '%';
      img.draggable = false;
      img.addEventListener('pointerdown', () => setActiveLayer(l.id));
      bindDrag(img, l);
      page.appendChild(img);
    }
  }

  const placeholder = el('div', 'page-hint', state.moveMode
    ? 'Način premikanja: vleci tekstovne in slikovne plasti.'
    : (state.note.viewMode === 'active' ? 'Pogled: samo aktivna plast.' : ''));
  if (placeholder.textContent) page.appendChild(placeholder);

  requestAnimationFrame(() => {
    for (const { surface } of state.surfaces.values()) surface.resize();
    fitTextLayers();
  });
  renderLayersList();
}

function setActiveLayer(id) {
  if (state.activeLayerId === id) return;
  state.activeLayerId = id;
  const page = $('#pageEl');
  if (page) {
    page.querySelectorAll('.layer').forEach((x) => x.classList.toggle('active', x.dataset.layer === id));
  }
  renderLayersList();
  if (state.note.viewMode === 'active') renderPage();
}

function renderLayersList() {
  const list = $('#layersList');
  if (!list) return;
  list.innerHTML = '';
  const p = currentPage();
  if (!p) return;
  const icons = { text: 'T', drawing: '✎', image: '🖼' };
  for (let i = p.layers.length - 1; i >= 0; i--) {
    const l = p.layers[i];
    const row = el('div', 'layer-row' + (l.id === state.activeLayerId ? ' active' : '') + (l.visible ? '' : ' hidden'));
    row.innerHTML = `
      <button class="eye" title="Pokaži/skrij plast">${l.visible ? '👁' : '🚫'}</button>
      <span class="type">${icons[l.type]}</span>
      <span class="lname">${esc(l.name)}</span>
      <button class="mini up" title="Naprej (v ospredje)">↑</button>
      <button class="mini down" title="Nazaj (v ozadje)">↓</button>
      <button class="mini del" title="Izbriši plast">×</button>`;
    row.addEventListener('click', (e) => { if (!e.target.closest('button')) setActiveLayer(l.id); });
    row.querySelector('.eye').addEventListener('click', () => { l.visible = !l.visible; saveNoteDebounced(); renderPage(); });
    row.querySelector('.up').addEventListener('click', () => moveLayer(i, i + 1));
    row.querySelector('.down').addEventListener('click', () => moveLayer(i, i - 1));
    row.querySelector('.del').addEventListener('click', async () => {
      if (!confirm(`Izbrišem plast "${l.name}"?`)) return;
      p.layers.splice(i, 1);
      if (state.activeLayerId === l.id) state.activeLayerId = p.layers.length ? p.layers[p.layers.length - 1].id : null;
      saveNoteNow();
      renderPage();
    });
    row.querySelector('.lname').addEventListener('dblclick', () => {
      const name = prompt('Preimenuj plast:', l.name);
      if (name && name.trim()) { l.name = name.trim(); saveNoteDebounced(); renderLayersList(); }
    });
    list.appendChild(row);
  }
}

function moveLayer(from, to) {
  const p = currentPage();
  if (to < 0 || to >= p.layers.length) return;
  const [l] = p.layers.splice(from, 1);
  p.layers.splice(to, 0, l);
  saveNoteDebounced();
  renderPage();
}

function bindDrag(elm, layer) {
  elm.addEventListener('pointerdown', (e) => {
    if (!state.moveMode || layer.type === 'drawing') return;
    e.preventDefault();
    elm.setPointerCapture(e.pointerId);
    const page = $('#pageEl');
    const rect = page.getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY, ox = layer.x, oy = layer.y;
    const onMove = (ev) => {
      layer.x = Math.max(-20, Math.min(100, ox + (ev.clientX - startX) / rect.width * 100));
      layer.y = Math.max(-20, Math.min(110, oy + (ev.clientY - startY) / rect.height * 100));
      elm.style.left = layer.x + '%';
      elm.style.top = layer.y + '%';
    };
    const onUp = () => {
      elm.removeEventListener('pointermove', onMove);
      elm.removeEventListener('pointerup', onUp);
      saveNoteDebounced();
    };
    elm.addEventListener('pointermove', onMove);
    elm.addEventListener('pointerup', onUp);
  });
}

async function insertImageFile(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !state.note) return;
  const src = await downscaleImage(f);
  const p = currentPage();
  const l = newLayer('image');
  l.src = src;
  l.name = f.name.length > 18 ? f.name.slice(0, 15) + '…' : f.name;
  p.layers.push(l);
  state.activeLayerId = l.id;
  saveNoteNow();
  renderPage();
}

function downscaleImage(file, max = 1600) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        if (scale === 1) { resolve(reader.result); return; }
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => resolve(reader.result);
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function exportPagePNG() {
  const canvas = await renderPageToCanvas(state.pageIndex, 2000);
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `${state.note.title}-stran${state.pageIndex + 1}.png`.replace(/[\\/:*?"<>|]/g, '_');
  a.click();
}

function loadImage(src) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
}

function wrapText(ctx, text, x, y, maxW, lineH) {
  for (const raw of String(text).split('\n')) {
    let line = '';
    for (const word of raw.split(' ')) {
      const test = line ? line + ' ' + word : word;
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, x, y);
        y += lineH;
        line = word;
      } else line = test;
    }
    ctx.fillText(line, x, y);
    y += lineH;
  }
  return y;
}

async function renderPageToCanvas(pageIdx, outW = 1600, forPrint = false) {
  const p = state.note.pages[pageIdx];
  const w = outW;
  const h = Math.round(w * A4_ASPECT);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  const scale = w / LOGICAL_WIDTH;
  const layers = p.layers.filter((l) => forPrint || state.note.viewMode !== 'active' ? l.visible : l.id === state.activeLayerId);
  for (const l of layers) {
    if (l.type === 'drawing') {
      for (const s of l.strokes) drawStroke(ctx, s, w, h);
    } else if (l.type === 'image') {
      const img = await loadImage(l.src);
      if (img) ctx.drawImage(img, l.x / 100 * w, l.y / 100 * h, l.w / 100 * w, (l.w / 100 * w) * (img.height / img.width));
    } else if (l.type === 'text' && l.content) {
      ctx.fillStyle = '#1f2430';
      ctx.font = `${l.fontSize * scale}px system-ui, sans-serif`;
      wrapText(ctx, l.content, l.x / 100 * w, l.y / 100 * h + l.fontSize * scale, l.w / 100 * w, l.fontSize * scale * 1.45);
    }
  }
  return c;
}

async function printNote() {
  const root = $('#printRoot');
  root.innerHTML = '';
  for (let i = 0; i < state.note.pages.length; i++) {
    const canvas = await renderPageToCanvas(i, 1600, true);
    const img = el('img', 'print-page');
    img.src = canvas.toDataURL('image/png');
    root.appendChild(img);
  }
  window.print();
  setTimeout(() => { root.innerHTML = ''; }, 500);
}

async function openDoc(id) {
  const doc = state.documents.find((d) => d.id === id);
  if (!doc) return;
  showView('viewDoc');
  const v = $('#viewDoc');
  v.innerHTML = '';
  const subj = subjectById(doc.subjectId);
  const header = el('div', 'note-header');
  const back = el('button', 'btn ghost', '← Nazaj');
  back.addEventListener('click', showLibrary);
  header.appendChild(back);
  header.appendChild(el('div', 'note-title readonly', `${icon(doc.type)} ${esc(doc.name)}`));
  if (subj) header.appendChild(el('span', 'chip', esc(subj.name)));
  const noteBtn = el('button', 'btn', '✏️ Nov zapisek');
  noteBtn.addEventListener('click', async () => {
    const note = newNote(doc.subjectId, doc.id, doc.name.replace(/\.[^.]+$/, '') + ' — opombe');
    await store.put('notes', note);
    state.notes.push(note);
    openNote(note.id);
  });
  header.appendChild(noteBtn);
  v.appendChild(header);
  const content = el('div', 'doc-content loading', 'Nalagam…');
  v.appendChild(content);
  try {
    const blob = doc.blob || (await store.get('documents', doc.id)).blob;
    if (doc.type === 'pdf') {
      await openPdfEditor(content, { ...doc, blob });
    } else {
      await renderDoc(content, doc, blob);
    }
  } catch (err) {
    content.className = 'doc-content';
    content.textContent = 'Napaka pri odpiranju dokumenta: ' + err.message;
  }
}

const icon = (t) => ({ pdf: '📕', docx: '📘', image: '🖼️' }[t] || '📄');

async function exportBackup() {
  const payload = { app: 'zvezek', version: 1, exportedAt: Date.now(), subjects: state.subjects, notes: state.notes, documents: [] };
  for (const d of state.documents) {
    const blob = d.blob || (await store.get('documents', d.id)).blob;
    const b64 = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.readAsDataURL(blob);
    });
    payload.documents.push({ id: d.id, subjectId: d.subjectId, name: d.name, type: d.type, mime: d.mime, size: d.size, createdAt: d.createdAt, data: b64 });
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  a.download = `zvezek-kopija-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importBackup(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!confirm('Uvoz kopije bo ZAMENJAL vse obstoječe podatke. Nadaljujem?')) return;
  const text = await f.text();
  let data;
  try { data = JSON.parse(text); } catch { alert('Datoteka ni veljavna kopija.'); return; }
  if (data.app !== 'zvezek') { alert('Datoteka ni kopija te aplikacije.'); return; }
  for (const n of state.notes) await store.delete('notes', n.id);
  for (const d of state.documents) await store.delete('documents', d.id);
  for (const s of state.subjects) await store.delete('subjects', s.id);
  for (const s of data.subjects || []) await store.put('subjects', s);
  for (const n of data.notes || []) await store.put('notes', n);
  for (const d of data.documents || []) {
    const blob = await (await fetch(d.data)).blob();
    const { data: _omit, ...meta } = d;
    meta.blob = blob;
    await store.put('documents', meta);
  }
  location.reload();
}

init();
