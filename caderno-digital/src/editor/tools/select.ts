import type { BoxElement, ID, PageElement, ShapeEl, TextEl, Vec } from '../../core/types';
import { clamp, dist, matAround, matRotate, matScale, pointInBox, rotateAround } from '../../core/geometry';
import { elementsBounds, elementsInPolygon, topmostAt, transformElement, translateElement } from '../../core/elements';
import { isLineShape } from '../../core/shapes';
import { measureTextLayout } from '../../render/renderer';
import { settings } from '../../storage/settings';
import { Tool, type ToolEvent } from '../tool';

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot' | 'p0' | 'p1';

/** Moldura da seleção em coordenadas da página (retângulo possivelmente girado). */
interface Frame {
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
  /** elemento único de caixa (permite alças laterais) */
  single: BoxElement | null;
  /** linha/seta única (alças nas pontas) */
  line: ShapeEl | null;
}

type Drag =
  | { kind: 'lasso'; pageId: ID; points: Vec[]; rect: boolean; additive: boolean }
  | {
      kind: 'move';
      pageId: ID;
      start: Vec;
      els: PageElement[];
      preview: PageElement[] | null;
      tapEl: PageElement | null;
      wasSelected: boolean;
    }
  | { kind: 'transform'; pageId: ID; handle: Handle; start: Vec; frame: Frame; els: PageElement[]; preview: PageElement[] | null; angle: number };

const HANDLE_DIR: Record<'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w', [number, number]> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};
const PAD_PX = 7;
const ROT_PX = 30;

/**
 * Seleção: toque seleciona o elemento do topo; arrastar no vazio faz laço (ou retângulo).
 * A seleção pode ser movida, redimensionada (cantos = proporcional; laterais = só em elemento único)
 * e girada (ímã em 0°/90°/180°/270°; Shift = passos de 15°). Toque duplo em texto abre a edição.
 */
export class SelectTool extends Tool {
  readonly id = 'select' as const;
  override readonly cursor = 'default';
  private drag: Drag | null = null;
  private lastTap: { id: ID; time: number } | null = null;

  /* ------------------------------------------------------------------ */
  /* Moldura e alças                                                     */
  /* ------------------------------------------------------------------ */

  private frameOf(els: readonly PageElement[]): Frame | null {
    if (!els.length) return null;
    if (els.length === 1 && els[0].type !== 'stroke') {
      const b = els[0];
      const line = b.type === 'shape' && isLineShape(b.shape) ? b : null;
      return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, w: Math.abs(b.w), h: Math.abs(b.h), rotation: b.rotation, single: b, line };
    }
    const r = elementsBounds(els)!;
    return { cx: r.x + r.w / 2, cy: r.y + r.h / 2, w: r.w, h: r.h, rotation: 0, single: null, line: null };
  }

  /** Ponto da moldura (fx, fy ∈ [-1, 1]) com folga `pad` (unidades de página). */
  private framePoint(f: Frame, fx: number, fy: number, pad = 0): Vec {
    const x = fx * (f.w / 2 + pad);
    const y = fy * (f.h / 2 + pad);
    const c = Math.cos(f.rotation);
    const s = Math.sin(f.rotation);
    return { x: f.cx + x * c - y * s, y: f.cy + x * s + y * c };
  }

  private lineEnds(l: ShapeEl): [Vec, Vec] {
    const c = { x: l.x + l.w / 2, y: l.y + l.h / 2 };
    return [rotateAround({ x: l.x, y: l.y }, c, l.rotation), rotateAround({ x: l.x + l.w, y: l.y + l.h }, c, l.rotation)];
  }

  /** Alças visíveis, em coordenadas de TELA. */
  private handles(f: Frame, pageId: ID): { h: Handle; p: Vec }[] {
    const ed = this.ed;
    const z = ed.camera.zoom;
    const toS = (p: Vec) => ed.pageToScreen(pageId, p);
    if (f.line) {
      const [a, b] = this.lineEnds(f.line);
      return [
        { h: 'p0', p: toS(a) },
        { h: 'p1', p: toS(b) },
      ];
    }
    const pad = PAD_PX / z;
    const out: { h: Handle; p: Vec }[] = [];
    const big = Math.min(f.w, f.h) * z > 46;
    for (const [h, [fx, fy]] of Object.entries(HANDLE_DIR) as [keyof typeof HANDLE_DIR, [number, number]][]) {
      const edge = fx === 0 || fy === 0;
      if (edge) {
        if (!f.single || !big) continue;
        // texto: altura é automática → só alças laterais
        if (f.single.type === 'text' && fx === 0) continue;
      }
      out.push({ h, p: toS(this.framePoint(f, fx, fy, pad)) });
    }
    const top = toS(this.framePoint(f, 0, -1, pad));
    out.push({ h: 'rot', p: { x: top.x + Math.sin(f.rotation) * ROT_PX, y: top.y - Math.cos(f.rotation) * ROT_PX } });
    return out;
  }

  private hitHandle(f: Frame, pageId: ID, screen: Vec, touch: boolean): Handle | null {
    const r = touch ? 22 : 12;
    let best: Handle | null = null;
    let bestD = r;
    for (const { h, p } of this.handles(f, pageId)) {
      const d = dist(p, screen);
      if (d <= bestD) {
        bestD = d;
        best = h;
      }
    }
    return best;
  }

  private insideFrame(f: Frame, p: Vec): boolean {
    const pad = PAD_PX / this.ed.camera.zoom;
    if (f.line) {
      const [a, b] = this.lineEnds(f.line);
      const tol = Math.max(f.line.strokeWidth, 12 / this.ed.camera.zoom);
      const t = clamp(((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / Math.max(1e-6, dist(a, b) ** 2), 0, 1);
      return dist(p, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }) <= tol;
    }
    return pointInBox(p, { x: f.cx - f.w / 2, y: f.cy - f.h / 2, w: f.w, h: f.h, rotation: f.rotation }, pad);
  }

  /* ------------------------------------------------------------------ */
  /* Gestos                                                              */
  /* ------------------------------------------------------------------ */

  override down(e: ToolEvent): void {
    const ed = this.ed;
    const pageId = e.pageId;
    const page = pageId ? ed.getPage(pageId) : undefined;
    if (!pageId || !page) return;
    const touch = e.pointerType === 'touch';
    const tol = (touch ? 14 : 7) / ed.camera.zoom;
    const sel = ed.selection;

    if (sel && sel.pageId === pageId) {
      const els = ed.selectedElements();
      const f = this.frameOf(els);
      const h = f && this.hitHandle(f, pageId, e.screen, touch);
      if (f && h) {
        this.drag = { kind: 'transform', pageId, handle: h, start: e.local, frame: f, els, preview: null, angle: f.rotation };
        this.beginPreview(els);
        return;
      }
      if (f && this.insideFrame(f, e.local) && !e.shift) {
        this.drag = { kind: 'move', pageId, start: e.local, els, preview: null, tapEl: topmostAt(page.elements, e.local, tol), wasSelected: true };
        return;
      }
    }

    const hit = topmostAt(page.elements, e.local, tol);
    if (hit) {
      if (e.shift && sel?.pageId === pageId) {
        const ids = new Set(sel.ids);
        if (ids.has(hit.id)) ids.delete(hit.id);
        else ids.add(hit.id);
        ed.select(pageId, ids);
        this.drag = null;
        return;
      }
      ed.select(pageId, [hit.id]);
      this.drag = { kind: 'move', pageId, start: e.local, els: [hit], preview: null, tapEl: hit, wasSelected: false };
      return;
    }

    if (!e.shift) ed.clearSelection();
    this.drag = { kind: 'lasso', pageId, points: [e.local], rect: settings.get().select.mode === 'rect', additive: e.shift };
    ed.requestOverlay();
  }

  override move(e: ToolEvent): void {
    const d = this.drag;
    if (!d) return;
    const ed = this.ed;
    const z = ed.camera.zoom;
    if (d.kind === 'lasso') {
      const last = d.points[d.points.length - 1];
      if (dist(last, e.local) * z > 2) d.points.push(e.local);
      ed.requestOverlay();
      return;
    }
    if (d.kind === 'move') {
      const dx = e.local.x - d.start.x;
      const dy = e.local.y - d.start.y;
      if (!d.preview && Math.hypot(dx, dy) * z < (e.pointerType === 'touch' ? 6 : 3)) return;
      if (!d.preview) this.beginPreview(d.els);
      d.preview = d.els.map((el) => translateElement(el, dx, dy));
      ed.requestOverlay();
      return;
    }
    d.preview = this.transformPreview(d, e.local, e.shift, e.alt);
    ed.requestOverlay();
  }

  private transformPreview(d: Extract<Drag, { kind: 'transform' }>, p: Vec, shift: boolean, alt: boolean): PageElement[] {
    const f = d.frame;
    const z = this.ed.camera.zoom;
    const delta = { x: p.x - d.start.x, y: p.y - d.start.y };

    if (d.handle === 'p0' || d.handle === 'p1') {
      const l = f.line!;
      let [a, b] = this.lineEnds(l);
      if (d.handle === 'p0') a = { x: a.x + delta.x, y: a.y + delta.y };
      else b = { x: b.x + delta.x, y: b.y + delta.y };
      if (shift) {
        const fixed = d.handle === 'p0' ? b : a;
        const moving = d.handle === 'p0' ? a : b;
        const ang = Math.round(Math.atan2(moving.y - fixed.y, moving.x - fixed.x) / (Math.PI / 12)) * (Math.PI / 12);
        const len = dist(moving, fixed);
        const snapped = { x: fixed.x + Math.cos(ang) * len, y: fixed.y + Math.sin(ang) * len };
        if (d.handle === 'p0') a = snapped;
        else b = snapped;
      }
      return [{ ...l, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, rotation: 0 }];
    }

    if (d.handle === 'rot') {
      const c = { x: f.cx, y: f.cy };
      const a0 = Math.atan2(d.start.y - c.y, d.start.x - c.x);
      const a1 = Math.atan2(p.y - c.y, p.x - c.x);
      let target = f.rotation + (a1 - a0);
      if (shift) target = Math.round(target / (Math.PI / 12)) * (Math.PI / 12);
      else {
        const q = Math.round(target / (Math.PI / 2)) * (Math.PI / 2);
        if (Math.abs(q - target) < 0.07) target = q;
      }
      const ang = target - f.rotation;
      d.angle = target;
      const m = matAround(c, matRotate(ang));
      return d.els.map((el) => transformElement(el, m, 1, ang));
    }

    const [fx, fy] = HANDLE_DIR[d.handle];
    const minSize = 8 / z;
    if (fx !== 0 && fy !== 0) {
      // canto: escala proporcional em torno do canto oposto (Alt: em torno do centro)
      const anchor = alt ? { x: f.cx, y: f.cy } : this.framePoint(f, -fx, -fy);
      const hs = this.framePoint(f, fx, fy);
      const d0 = { x: hs.x - anchor.x, y: hs.y - anchor.y };
      const d1 = { x: hs.x + delta.x - anchor.x, y: hs.y + delta.y - anchor.y };
      const len0 = d0.x * d0.x + d0.y * d0.y;
      if (len0 < 1e-9) return d.els;
      const sMin = minSize / Math.max(f.w, f.h, 1e-6);
      const s = Math.max(sMin, (d1.x * d0.x + d1.y * d0.y) / len0);
      const m = matAround(anchor, matScale(s));
      return d.els.map((el) => transformElement(el, m, s, 0));
    }

    // lateral: redimensiona só um eixo (elemento único)
    const el = f.single;
    if (!el) return d.els;
    const r = el.rotation;
    const u = { x: Math.cos(r), y: Math.sin(r) };
    const v = { x: -Math.sin(r), y: Math.cos(r) };
    const sign = fx + fy;
    const horizontal = fx !== 0;
    const axis = horizontal ? u : v;
    const amount = (delta.x * axis.x + delta.y * axis.y) * sign;
    let w = Math.abs(el.w);
    let h = Math.abs(el.h);
    let cx = f.cx;
    let cy = f.cy;
    if (horizontal) {
      const nw = Math.max(minSize, w + amount);
      cx += ((nw - w) / 2) * sign * u.x;
      cy += ((nw - w) / 2) * sign * u.y;
      w = nw;
    } else {
      const nh = Math.max(minSize, h + amount);
      cx += ((nh - h) / 2) * sign * v.x;
      cy += ((nh - h) / 2) * sign * v.y;
      h = nh;
    }
    if (el.type === 'text') {
      const nh = measureTextLayout({ ...el, w }).height;
      // mantém a borda de cima fixa
      cx += ((nh - h) / 2) * v.x;
      cy += ((nh - h) / 2) * v.y;
      h = nh;
    }
    return [{ ...el, x: cx - w / 2, y: cy - h / 2, w, h } as BoxElement];
  }

  override up(e: ToolEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const ed = this.ed;

    if (d.kind === 'lasso') {
      ed.requestOverlay();
      const page = ed.getPage(d.pageId);
      if (!page) return;
      let poly = d.points;
      if (d.rect) {
        const a = d.points[0];
        const b = d.points[d.points.length - 1];
        poly = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
      }
      if (poly.length < 3 || dist(poly[0], d.points[d.points.length - 1]) * ed.camera.zoom < 4 && d.points.length < 4) return;
      const found = elementsInPolygon(page.elements, poly).map((el) => el.id);
      const prev = d.additive && ed.selection?.pageId === d.pageId ? [...ed.selection.ids] : [];
      ed.select(d.pageId, [...prev, ...found]);
      return;
    }

    const preview = d.preview;
    this.endPreview();
    if (preview) {
      const label = d.kind === 'move' ? 'Mover' : d.handle === 'rot' ? 'Girar' : 'Redimensionar';
      ed.updateElements(d.pageId, new Map(preview.map((el) => [el.id, el])), label);
      ed.select(d.pageId, preview.map((el) => el.id));
      return;
    }

    if (d.kind === 'move') {
      // toque sem arrastar
      const now = performance.now();
      const el = d.tapEl;
      const double = !!el && !!this.lastTap && this.lastTap.id === el.id && now - this.lastTap.time < 450;
      this.lastTap = el ? { id: el.id, time: now } : null;
      if (el?.type === 'text' && (double || (d.wasSelected && ed.selection?.ids.size === 1 && e.pointerType !== 'mouse'))) {
        this.lastTap = null;
        ed.editText(d.pageId, el as TextEl);
        return;
      }
      if (d.wasSelected && el && !ed.selection?.ids.has(el.id)) ed.select(d.pageId, [el.id]);
    }
    ed.cb.onSelection();
  }

  override cancel(): void {
    if (!this.drag) return;
    this.drag = null;
    this.endPreview();
    this.ed.requestOverlay();
  }

  override deactivate(): void {
    this.cancel();
  }

  /** Esconde os originais na camada principal enquanto a prévia é desenhada no overlay. */
  private beginPreview(els: readonly PageElement[]): void {
    const ed = this.ed;
    for (const el of els) ed.hidden.add(el.id);
    ed.selectionBusy = true;
    ed.requestRender(true, true);
    ed.cb.onSelection();
  }

  private endPreview(): void {
    const ed = this.ed;
    if (!ed.selectionBusy && !ed.hidden.size) return;
    ed.hidden.clear();
    ed.selectionBusy = false;
    ed.requestRender(true, true);
  }

  /* ------------------------------------------------------------------ */
  /* Desenho                                                             */
  /* ------------------------------------------------------------------ */

  override drawOverlay(ctx: CanvasRenderingContext2D): void {
    const ed = this.ed;
    const d = this.drag;
    const accent = ed.accent;
    const dpr = ed.dpr;

    if (d && d.kind === 'lasso') {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      let pts = d.points.map((p) => ed.pageToScreen(d.pageId, p));
      if (d.rect && pts.length > 1) {
        const a = pts[0];
        const b = pts[pts.length - 1];
        pts = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
      }
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.fillStyle = hexA(accent, 0.08);
      ctx.fill();
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = accent;
      ctx.stroke();
      ctx.restore();
      return;
    }

    const sel = ed.selection;
    if (!sel) return;
    const preview = d ? d.preview : null;
    if (preview) {
      ctx.save();
      ed.applyPageTransform(ctx, sel.pageId);
      ctx.beginPath();
      ctx.rect(0, 0, ed.pageSize.w, ed.pageSize.h);
      ctx.clip();
      const o = { scale: dpr * ed.camera.zoom, darkPaper: ed.isDarkPaper(sel.pageId) };
      for (const el of preview) ed.renderer.drawElement(ctx, el, o);
      ctx.restore();
    }
    const f = this.frameOf(preview ?? ed.selectedElements());
    if (!f) return;
    this.drawFrame(ctx, f, sel.pageId, !d || d.kind !== 'move');
    if (d && d.kind === 'transform' && d.handle === 'rot') {
      const c = ed.pageToScreen(sel.pageId, { x: f.cx, y: f.cy });
      const deg = Math.round((((d.angle * 180) / Math.PI) % 360 + 360) % 360);
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '600 12px system-ui, sans-serif';
      const label = `${deg}°`;
      const w = ctx.measureText(label).width + 14;
      ctx.fillStyle = 'rgba(20,22,28,0.85)';
      ctx.beginPath();
      ctx.roundRect?.(c.x - w / 2, c.y - 11, w, 22, 11);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, c.x, c.y + 0.5);
      ctx.restore();
    }
  }

  private drawFrame(ctx: CanvasRenderingContext2D, f: Frame, pageId: ID, withHandles: boolean): void {
    const ed = this.ed;
    const accent = ed.accent;
    const z = ed.camera.zoom;
    ctx.save();
    ctx.setTransform(ed.dpr, 0, 0, ed.dpr, 0, 0);
    if (!f.line) {
      const pad = PAD_PX / z;
      const corners = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([x, y]) => ed.pageToScreen(pageId, this.framePoint(f, x, y, pad)));
      ctx.beginPath();
      corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = accent;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (withHandles) {
      const hs = this.handles(f, pageId);
      const rot = hs.find((h) => h.h === 'rot');
      if (rot) {
        const top = ed.pageToScreen(pageId, this.framePoint(f, 0, -1, PAD_PX / z));
        ctx.beginPath();
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(rot.p.x, rot.p.y);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = accent;
        ctx.stroke();
      }
      for (const { h, p } of hs) {
        ctx.beginPath();
        if (h === 'rot') {
          ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
          ctx.fillStyle = accent;
          ctx.fill();
          // seta circular
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4, -Math.PI * 0.2, Math.PI * 1.3);
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.6;
          ctx.stroke();
          continue;
        }
        const edge = h === 'n' || h === 's' || h === 'e' || h === 'w';
        if (edge) {
          const horizontal = h === 'e' || h === 'w';
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(f.rotation);
          ctx.beginPath();
          if (horizontal) ctx.roundRect?.(-3.5, -9, 7, 18, 3.5);
          else ctx.roundRect?.(-9, -3.5, 18, 7, 3.5);
          ctx.restore();
        } else ctx.arc(p.x, p.y, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = accent;
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
