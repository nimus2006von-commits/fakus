export const PEN_COLORS = [
  { name: 'Črna', value: '#1f2430' },
  { name: 'Modra', value: '#2450d4' },
  { name: 'Rdeča', value: '#d43a3a' },
  { name: 'Zelena', value: '#128a52' },
  { name: 'Oranžna', value: '#e07b12' },
];

export const A4_ASPECT = Math.SQRT2;
export const LOGICAL_WIDTH = 800;
export const ERASER_RADIUS = 18;

export class DrawSurface {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.strokes = [];
    this.onChange = opts.onChange || (() => {});
    this.tool = 'pen';
    this.color = PEN_COLORS[0].value;
    this.width = 3;
    this.penOnly = false;
    this.active = null;
    this.undoStack = [];
    this.redoStack = [];
    this._bind();
  }

  setTool(t) { this.tool = t; }
  setColor(c) { this.color = c; }
  setWidth(w) { this.width = w; }
  setPenOnly(v) { this.penOnly = v; }

  loadStrokes(strokes) {
    this.strokes = strokes || [];
    this.undoStack = [];
    this.redoStack = [];
    this.redraw();
  }

  exportStrokes() {
    return JSON.parse(JSON.stringify(this.strokes));
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    if (rect.width === 0) return;
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.redraw();
  }

  _norm(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
      p: Math.max(e.pressure || 0, 0.08),
    };
  }

  _allowed(e) {
    if (this.penOnly) return e.pointerType === 'pen';
    return true;
  }

  _bind() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    c.addEventListener('pointerdown', (e) => {
      if (!this._allowed(e)) return;
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      this.active = {
        type: this.tool === 'eraser' ? 'erase' : 'draw',
        pts: [this._norm(e)],
        color: this.color,
        width: this.width,
      };
      if (this.active.type === 'draw') {
        this.strokes.push(this.active);
        this.redraw();
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.active) return;
      if (!this._allowed(e)) return;
      e.preventDefault();
      const pt = this._norm(e);
      if (this.active.type === 'draw') {
        const last = this.active.pts[this.active.pts.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0015) return;
        this.active.pts.push(pt);
        this.redraw();
      } else {
        this._eraseAt(pt);
        this.redraw();
      }
    });
    const finish = (e) => {
      if (!this.active) return;
      try { c.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      const act = this.active;
      this.active = null;
      if (act.type === 'draw') {
        this.undoStack.push({ type: 'add', stroke: act });
        this.redoStack = [];
      } else if (act.removed && act.removed.length) {
        this.undoStack.push({ type: 'erase', removed: act.removed });
        this.redoStack = [];
      }
      this.onChange();
    };
    c.addEventListener('pointerup', finish);
    c.addEventListener('pointercancel', finish);
  }

  _eraseAt(pt) {
    const rr = ERASER_RADIUS / LOGICAL_WIDTH;
    const removed = this.active.removed || (this.active.removed = []);
    const kept = [];
    for (const s of this.strokes) {
      let hit = false;
      for (const p of s.pts) {
        if (Math.hypot(p.x - pt.x, p.y - pt.y) < rr) { hit = true; break; }
      }
      if (hit) removed.push(s); else kept.push(s);
    }
    if (removed.length) this.strokes = kept;
  }

  redraw() {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);
    for (const s of this.strokes) drawStroke(ctx, s, w, h);
  }

  undo() {
    const op = this.undoStack.pop();
    if (!op) return false;
    if (op.type === 'add') {
      this.strokes = this.strokes.filter((s) => s !== op.stroke);
      this.redoStack.push(op);
    } else {
      for (const s of op.removed) this.strokes.push(s);
      this.redoStack.push(op);
    }
    this.redraw();
    this.onChange();
    return true;
  }

  redo() {
    const op = this.redoStack.pop();
    if (!op) return false;
    if (op.type === 'add') {
      this.strokes.push(op.stroke);
      this.undoStack.push(op);
    } else {
      this.strokes = this.strokes.filter((s) => !op.removed.includes(s));
      this.undoStack.push(op);
    }
    this.redraw();
    this.onChange();
    return true;
  }

  clear() {
    if (this.strokes.length === 0) return;
    this.undoStack.push({ type: 'erase', removed: this.exportStrokes() });
    this.redoStack = [];
    this.strokes = [];
    this.redraw();
    this.onChange();
  }

  toPNG(background = null, scaleTo = 1600) {
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || Math.round(w * A4_ASPECT);
    const scale = scaleTo / Math.max(w, 1);
    const out = document.createElement('canvas');
    out.width = Math.round(w * scale);
    out.height = Math.round(h * scale);
    const octx = out.getContext('2d');
    if (background) {
      octx.fillStyle = background;
      octx.fillRect(0, 0, out.width, out.height);
    }
    octx.setTransform(scale, 0, 0, scale, 0, 0);
    for (const s of this.strokes) drawStroke(octx, s, w, h);
    return out.toDataURL('image/png');
  }
}

export function drawStroke(ctx, s, w, h) {
  if (!s.pts || s.pts.length === 0) return;
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const px = (p) => Math.max(s.width * (0.55 + (p.p || 0.5) * 1.1) * (w / LOGICAL_WIDTH), 0.8);
  if (s.pts.length === 1) {
    const p = s.pts[0];
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, px(p) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (let i = 1; i < s.pts.length; i++) {
    const a = s.pts[i - 1];
    const b = s.pts[i];
    ctx.lineWidth = px(b);
    ctx.beginPath();
    ctx.moveTo(a.x * w, a.y * h);
    ctx.lineTo(b.x * w, b.y * h);
    ctx.stroke();
  }
}
