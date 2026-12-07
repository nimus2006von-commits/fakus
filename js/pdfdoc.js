import { store, getAnnotations, pageState, touchAnnotations, newLayer } from './db.js';
import { DrawSurface, PEN_COLORS, A4_ASPECT, drawStroke } from './drawing.js';
import { schedule } from './sync.js';

const LOGICAL_WIDTH = 800;

export async function openPdfEditor(container, doc, opts = {}) {
  const pdfjs = await import('../vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
  const data = await doc.blob.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data }).promise;

  const ann = await getAnnotations(doc.id);
  const S = {
    pdf,
    ann,
    doc,
    activePage: -1,
    activeLayerId: null,
    tool: 'pen',
    color: PEN_COLORS[0].value,
    width: 3,
    penOnly: false,
    moveMode: false,
    viewMode: 'all',
    surfaces: new Map(),
    pageAspects: [],
    pageW: 800,
  };

  container.className = 'doc-content pdf-editor';
  container.innerHTML = '';

  const bar = document.createElement('div');
  bar.className = 'page-bar';
  const info = document.createElement('span');
  info.className = 'page-ind';
  info.textContent = `${pdf.numPages} strani · stran: —`;
  bar.appendChild(info);

  const seg = document.createElement('div');
  seg.className = 'seg';
  const mkSeg = (label, val) => {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (S.viewMode === val ? ' active' : '');
    b.textContent = label;
    b.addEventListener('click', () => {
      S.viewMode = val;
      seg.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      renderAllLayers();
    });
    return b;
  };
  seg.append(mkSeg('Vse plasti', 'all'), mkSeg('Samo aktivna', 'active'));
  bar.appendChild(seg);

  const moveBtn = document.createElement('button');
  moveBtn.className = 'btn ghost';
  moveBtn.textContent = '✥ Premikanje';
  moveBtn.title = 'Premikanje tekstovnih in slikovnih plasti';
  moveBtn.addEventListener('click', () => {
    S.moveMode = !S.moveMode;
    moveBtn.classList.toggle('active', S.moveMode);
    renderAllLayers();
  });
  bar.appendChild(moveBtn);

  const fitBtn = document.createElement('button');
  fitBtn.className = 'btn ghost';
  fitBtn.textContent = '⤢ Širina';
  fitBtn.title = 'Prilagodi širino strani';
  fitBtn.addEventListener('click', () => {
    const w = clampWidth(S.pageW + 140);
    S.pageW = w;
    container.style.setProperty('--pdf-page-w', w + 'px');
    rerenderSizes();
  });
  bar.appendChild(fitBtn);
  container.appendChild(bar);

  const tools = document.createElement('aside');
  tools.className = 'tools pdf-tools';
  buildToolbar(tools, S);
  container.appendChild(tools);

  const pagesWrap = document.createElement('div');
  pagesWrap.className = 'pdf-pages';
  container.appendChild(pagesWrap);

  function clampWidth(w) {
    return Math.max(480, Math.min(1400, w));
  }

  const layersPanel = tools.querySelector('.layers-list');
  const panelTitle = tools.querySelector('.pdf-active-title');

  function ensurePageState(i) {
    const p = pageState(S.ann, i);
    if (!p.layers.length) {
      const t = newLayer('text');
      const d = newLayer('drawing');
      p.layers.push(t, d);
      S.activeLayerId = S.activePage === i ? t.id : S.activeLayerId;
      persist();
    }
    return p;
  }

  function persist() {
    touchAnnotations(S.ann);
    schedule();
  }

  function surfaceFor(layer) {
    if (!layer || layer.type !== 'drawing') return null;
    return S.surfaces.get(layer.id)?.surface || null;
  }

  function syncSettings() {
    for (const { surface } of S.surfaces.values()) {
      surface.setTool(S.tool);
      surface.setColor(S.color);
      surface.setWidth(S.width);
      surface.setPenOnly(S.penOnly);
    }
  }

  function setActivePage(i) {
    if (S.activePage === i) return;
    S.activePage = i;
    const p = ensurePageState(i);
    if (!p.layers.some((l) => l.id === S.activeLayerId)) {
      S.activeLayerId = p.layers[0] ? p.layers[0].id : null;
    }
    info.textContent = `${S.pdf.numPages} strani · stran: ${i + 1}`;
    renderAllLayers();
  }

  function renderAllLayers() {
    for (const [id, entry] of [...S.surfaces.entries()]) {
      const live = entry.layer.el && entry.layer.el.isConnected;
      if (!live) S.surfaces.delete(id);
    }
    for (let i = 0; i < S.pdf.numPages; i++) {
      const el = pagesWrap.querySelector(`.pdf-page-editor[data-page="${i}"]`);
      if (el) renderPageLayers(i, el);
    }
    renderLayersList();
  }

  function renderPageLayers(i, pageEl) {
    const layersHost = pageEl.querySelector('.page-layers');
    const p = pageState(S.ann, i);
    const isCurrent = i === S.activePage;
    layersHost.innerHTML = '';
    if (isCurrent) ensurePageState(i);
    const layers = isCurrent ? pageState(S.ann, i).layers : p.layers;

    for (const l of layers) {
      if (S.viewMode === 'active' && l.id !== S.activeLayerId) continue;
      if (!l.visible && S.viewMode === 'all') continue;
      const el = buildLayerEl(l, pageEl, isCurrent);
      layersHost.appendChild(el);
    }
    if (isCurrent) {
      const hint = document.createElement('div');
      hint.className = 'page-hint';
      hint.textContent = S.moveMode ? 'Način premikanja: vleci tekst in slike.' : '';
      if (hint.textContent) layersHost.appendChild(hint);
    }
  }

  function buildLayerEl(l, pageEl, interactive) {
    const pageW = pageEl.clientWidth || 800;
    if (l.type === 'drawing') {
      const canvas = document.createElement('canvas');
      canvas.className = 'layer layer-drawing' + (interactive && l.id === S.activeLayerId ? ' active' : '');
      canvas.dataset.layer = l.id;
      if (!interactive) {
        renderStaticStrokes(canvas, l, pageEl);
        return canvas;
      }
      const surface = new DrawSurface(canvas, {
        onChange: () => { l.strokes = surface.exportStrokes(); l.updatedAt = Date.now(); persist(); },
      });
      surface.setTool(S.tool);
      surface.setColor(S.color);
      surface.setWidth(S.width);
      surface.setPenOnly(S.penOnly);
      S.surfaces.set(l.id, { surface, layer: { ...l, el: canvas } });
      requestAnimationFrame(() => surface.resize());
      return canvas;
    }
    if (l.type === 'text') {
      const t = document.createElement('div');
      t.className = 'layer layer-text' + (interactive && l.id === S.activeLayerId ? ' active' : '');
      t.dataset.layer = l.id;
      t.contentEditable = S.moveMode ? 'false' : String(interactive);
      t.innerText = l.content || '';
      t.style.left = l.x + '%';
      t.style.top = l.y + '%';
      t.style.width = l.w + '%';
      t.style.fontSize = (l.fontSize * (pageW / LOGICAL_WIDTH)).toFixed(2) + 'px';
      t.setAttribute('data-ph', l.content ? '' : 'Piši tukaj…');
      if (interactive) {
        t.addEventListener('input', () => { l.content = t.innerText; l.updatedAt = Date.now(); persist(); });
        t.addEventListener('focus', () => setActiveLayer(l.id));
        bindDrag(t, l, pageEl);
      }
      return t;
    }
    if (l.type === 'image' && l.src) {
      const img = document.createElement('img');
      img.className = 'layer layer-image' + (interactive && l.id === S.activeLayerId ? ' active' : '');
      img.src = l.src;
      img.style.left = l.x + '%';
      img.style.top = l.y + '%';
      img.style.width = l.w + '%';
      img.draggable = false;
      if (interactive) {
        img.addEventListener('pointerdown', () => setActiveLayer(l.id));
        bindDrag(img, l, pageEl);
      }
      return img;
    }
    return document.createElement('div');
  }

  function setActiveLayer(id) {
    if (S.activeLayerId === id) return;
    S.activeLayerId = id;
    const el = pagesWrap.querySelector(`.pdf-page-editor[data-page="${S.activePage}"]`);
    if (el) renderPageLayers(S.activePage, el);
    renderLayersList();
    if (S.viewMode === 'active') renderPageLayers(S.activePage, el);
  }

  function bindDrag(elm, layer, pageEl) {
    elm.addEventListener('pointerdown', (e) => {
      if (!S.moveMode) return;
      e.preventDefault();
      elm.setPointerCapture(e.pointerId);
      const rect = pageEl.getBoundingClientRect();
      const sx = e.clientX, sy = e.clientY, ox = layer.x, oy = layer.y;
      const onMove = (ev) => {
        layer.x = Math.max(-20, Math.min(100, ox + (ev.clientX - sx) / rect.width * 100));
        layer.y = Math.max(-20, Math.min(110, oy + (ev.clientY - sy) / rect.height * 100));
        elm.style.left = layer.x + '%';
        elm.style.top = layer.y + '%';
      };
      const onUp = () => {
        elm.removeEventListener('pointermove', onMove);
        elm.removeEventListener('pointerup', onUp);
        layer.updatedAt = Date.now();
        persist();
      };
      elm.addEventListener('pointermove', onMove);
      elm.addEventListener('pointerup', onUp);
    });
  }

  function renderLayersList() {
    if (!layersPanel) return;
    layersPanel.innerHTML = '';
    if (S.activePage < 0) {
      panelTitle.textContent = 'Tapni stran PDF-ja za urejanje';
      return;
    }
    panelTitle.textContent = `Plasti — stran ${S.activePage + 1}`;
    const p = ensurePageState(S.activePage);
    const icons = { text: 'T', drawing: '✎', image: '🖼' };
    for (let i = p.layers.length - 1; i >= 0; i--) {
      const l = p.layers[i];
      const row = document.createElement('div');
      row.className = 'layer-row' + (l.id === S.activeLayerId ? ' active' : '') + (l.visible ? '' : ' hidden');
      row.innerHTML = `
        <button class="eye" title="Pokaži/skrij">${l.visible ? '👁' : '🚫'}</button>
        <span class="type">${icons[l.type]}</span>
        <span class="lname"></span>
        <button class="mini up" title="V ospredje">↑</button>
        <button class="mini down" title="V ozadje">↓</button>
        <button class="mini del" title="Izbriši">×</button>`;
      row.querySelector('.lname').textContent = l.name;
      row.addEventListener('click', (e) => { if (!e.target.closest('button')) setActiveLayer(l.id); });
      row.querySelector('.eye').addEventListener('click', () => { l.visible = !l.visible; l.updatedAt = Date.now(); persist(); renderPageLayers(S.activePage, pagesWrap.querySelector(`.pdf-page-editor[data-page="${S.activePage}"]`)); });
      row.querySelector('.up').addEventListener('click', () => moveLayer(i, i + 1));
      row.querySelector('.down').addEventListener('click', () => moveLayer(i, i - 1));
      row.querySelector('.del').addEventListener('click', () => {
        if (!confirm(`Izbrišem plast "${l.name}" na strani ${S.activePage + 1}?`)) return;
        p.layers.splice(i, 1);
        p.deleted.push({ id: l.id, updatedAt: Date.now() });
        if (S.activeLayerId === l.id) S.activeLayerId = p.layers.length ? p.layers[p.layers.length - 1].id : null;
        persist();
        renderAllLayers();
      });
      row.querySelector('.lname').addEventListener('dblclick', () => {
        const name = prompt('Preimenuj plast:', l.name);
        if (name && name.trim()) { l.name = name.trim(); l.updatedAt = Date.now(); persist(); renderLayersList(); }
      });
      layersPanel.appendChild(row);
    }
  }

  function moveLayer(from, to) {
    const p = ensurePageState(S.activePage);
    if (to < 0 || to >= p.layers.length) return;
    const [l] = p.layers.splice(from, 1);
    p.layers.splice(to, 0, l);
    l.updatedAt = Date.now();
    persist();
    renderAllLayers();
  }

  function rerenderSizes() {
    for (let i = 0; i < S.pdf.numPages; i++) {
      const el = pagesWrap.querySelector(`.pdf-page-editor[data-page="${i}"]`);
      if (el) {
        el.style.width = S.pageW + 'px';
        el.style.aspectRatio = S.pageAspects[i] ? S.pageAspects[i].join(' / ') : `1 / ${A4_ASPECT}`;
        const c = el.querySelector('canvas.pdf-bg');
        if (c) {
          c.style.width = '100%';
          c.style.height = '100%';
        }
        renderPageLayers(i, el);
      }
    }
  }

  function buildToolbar(tools, S) {
    const toolRow = document.createElement('div');
    toolRow.className = 'tool-row';
    const mkTool = (label, val, title) => {
      const b = document.createElement('button');
      b.className = 'tool-btn' + (S.tool === val ? ' active' : '');
      b.textContent = label;
      b.title = title;
      b.dataset.tool = val;
      b.addEventListener('click', () => {
        S.tool = val;
        toolRow.querySelectorAll('.tool-btn[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === val));
        syncSettings();
      });
      return b;
    };
    toolRow.append(mkTool('✏️', 'pen', 'Pisalo'), mkTool('🧽', 'eraser', 'Radirka'));

    const undoBtn = document.createElement('button');
    undoBtn.className = 'tool-btn'; undoBtn.textContent = '⟲'; undoBtn.title = 'Razveljavi';
    undoBtn.addEventListener('click', () => { const s = currentSurface(); if (s) s.undo(); });
    const redoBtn = document.createElement('button');
    redoBtn.className = 'tool-btn'; redoBtn.textContent = '⟳'; redoBtn.title = 'Ponovi';
    redoBtn.addEventListener('click', () => { const s = currentSurface(); if (s) s.redo(); });
    const clearBtn = document.createElement('button');
    clearBtn.className = 'tool-btn'; clearBtn.textContent = '🗑'; clearBtn.title = 'Počisti aktivno risarsko plast';
    clearBtn.addEventListener('click', () => {
      const l = currentLayer();
      const s = surfaceFor(l);
      if (s && confirm(`Počistem poteze na plasti "${l.name}"?`)) s.clear();
    });
    toolRow.append(undoBtn, redoBtn, clearBtn);
    tools.appendChild(toolRow);

    const colors = document.createElement('div');
    colors.className = 'color-row';
    for (const c of PEN_COLORS) {
      const b = document.createElement('button');
      b.className = 'swatch' + (S.color === c.value ? ' active' : '');
      b.style.background = c.value;
      b.title = c.name;
      b.addEventListener('click', () => {
        S.color = c.value;
        S.tool = 'pen';
        toolRow.querySelectorAll('.tool-btn[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === 'pen'));
        colors.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('active', x === b));
        syncSettings();
      });
      colors.appendChild(b);
    }
    tools.appendChild(colors);

    const widthRow = document.createElement('label');
    widthRow.className = 'width-row';
    widthRow.append('Debelina ');
    const width = document.createElement('input');
    width.type = 'range'; width.min = '1'; width.max = '12'; width.value = S.width;
    width.addEventListener('input', () => { S.width = +width.value; syncSettings(); });
    widthRow.appendChild(width);
    tools.appendChild(widthRow);

    const penRow = document.createElement('label');
    penRow.className = 'pen-row';
    const penCb = document.createElement('input');
    penCb.type = 'checkbox';
    penCb.addEventListener('change', () => { S.penOnly = penCb.checked; syncSettings(); });
    penRow.append(penCb, Object.assign(document.createElement('span'), { textContent: ' Samo S Pen (zanemari prste)' }));
    tools.appendChild(penRow);

    const imgInput = document.createElement('input');
    imgInput.type = 'file';
    imgInput.accept = 'image/*';
    imgInput.hidden = true;
    imgInput.addEventListener('change', async () => {
      const f = imgInput.files[0];
      imgInput.value = '';
      if (!f || S.activePage < 0) return;
      const src = await downscaleImage(f);
      const p = ensurePageState(S.activePage);
      const l = newLayer('image');
      l.src = src;
      l.name = f.name.length > 18 ? f.name.slice(0, 15) + '…' : f.name;
      p.layers.push(l);
      S.activeLayerId = l.id;
      persist();
      const el = pagesWrap.querySelector(`.pdf-page-editor[data-page="${S.activePage}"]`);
      if (el) renderPageLayers(S.activePage, el);
      renderLayersList();
    });

    const addRow = document.createElement('div');
    addRow.className = 'layers-add';
    const mkAdd = (label, type, title) => {
      const b = document.createElement('button');
      b.className = 'btn mini'; b.textContent = label; b.title = title;
      b.addEventListener('click', () => {
        if (S.activePage < 0) { alert('Najprej tapni stran, ki jo želiš urejati.'); return; }
        const p = ensurePageState(S.activePage);
        const l = newLayer(type);
        p.layers.push(l);
        S.activeLayerId = l.id;
        persist();
        const el = pagesWrap.querySelector(`.pdf-page-editor[data-page="${S.activePage}"]`);
        if (el) renderPageLayers(S.activePage, el);
        renderLayersList();
      });
      return b;
    };
    const addImgBtn = document.createElement('button');
    addImgBtn.className = 'btn mini';
    addImgBtn.textContent = '+ Slika';
    addImgBtn.title = 'Nova slikovna plast (fotografija)';
    addImgBtn.addEventListener('click', () => imgInput.click());
    addRow.append(mkAdd('+ Tekst', 'text', 'Nova tekstovna plast'), mkAdd('+ Risba', 'drawing', 'Nova risarska plast'), addImgBtn);
    tools.appendChild(addRow);

    const panelTitle = document.createElement('div');
    panelTitle.className = 'layers-head pdf-active-title';
    tools.appendChild(panelTitle);
    const list = document.createElement('div');
    list.className = 'layers-list';
    tools.appendChild(list);
    tools.appendChild(imgInput);

    function currentLayer() {
      const p = S.activePage >= 0 ? pageState(S.ann, S.activePage) : null;
      return p ? p.layers.find((l) => l.id === S.activeLayerId) || null : null;
    }
    function currentSurface() { return surfaceFor(currentLayer()); }
  }

  function renderStaticStrokes(canvas, layer, pageEl) {
    const w = pageEl.clientWidth || 800;
    const h = pageEl.clientHeight || Math.round(w * A4_ASPECT);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const s of layer.strokes || []) drawStroke(ctx, s, w, h);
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

  const targetW = clampWidth(Math.min(container.clientWidth - 320, 820));
  S.pageW = targetW;
  container.style.setProperty('--pdf-page-w', targetW + 'px');

  for (let i = 0; i < S.pdf.numPages; i++) {
    const page = await S.pdf.getPage(i + 1);
    const base = page.getViewport({ scale: 1 });
    S.pageAspects[i] = [Math.round(base.width), Math.round(base.height)];

    const pageEl = document.createElement('div');
    pageEl.className = 'pdf-page-editor';
    pageEl.dataset.page = i;
    pageEl.style.width = targetW + 'px';
    pageEl.style.aspectRatio = `${Math.round(base.width)} / ${Math.round(base.height)}`;

    const layersHost = document.createElement('div');
    layersHost.className = 'page-layers';
    pageEl.appendChild(layersHost);

    const num = document.createElement('div');
    num.className = 'pdf-page-num';
    num.textContent = i + 1;
    pageEl.appendChild(num);

    pageEl.addEventListener('pointerdown', () => setActivePage(i), { capture: true });
    pagesWrap.appendChild(pageEl);

    const io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        renderPdfCanvas(i, page, en.target);
      }
    }, { rootMargin: '600px' });
    io.observe(pageEl);
  }

  async function renderPdfCanvas(i, page, pageEl) {
    const base = page.getViewport({ scale: 1 });
    const scale = (pageEl.clientWidth / base.width) * (window.devicePixelRatio || 1);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-bg';
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    pageEl.insertBefore(canvas, pageEl.querySelector('.page-layers'));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    renderPageLayers(i, pageEl);
  }

  const visibility = new IntersectionObserver((entries) => {
    let best = null;
    for (const en of entries) {
      if (en.intersectionRatio > 0.4 && (!best || en.intersectionRatio > best.intersectionRatio)) best = en;
    }
    if (best) setActivePage(+best.target.dataset.page);
  }, { threshold: [0.4, 0.6] });
  pagesWrap.querySelectorAll('.pdf-page-editor').forEach((el) => visibility.observe(el));

  renderLayersList();
  return {
    destroy() {
      container.innerHTML = '';
      S.surfaces.clear();
    },
  };
}
