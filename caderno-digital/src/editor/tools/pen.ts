import type { ID, PenKind, StrokeEl, StrokePoint, Vec } from '../../core/types';
import { PEN_PRESETS, applyPressureCurve, cleanPoints, decimate, pathLength, simulatePressure } from '../../core/stroke';
import { clamp, dist, uid } from '../../core/geometry';
import { settings } from '../../storage/settings';
import { Tool, type ToolEvent, type ToolId, type ToolSample } from '../tool';
import type { Editor } from '../editor';

interface Live {
  pageId: ID;
  template: StrokeEl;
  points: StrokePoint[];
  predicted: StrokePoint[];
  /** última posição filtrada pelo estabilizador */
  smoothed: Vec;
  lastScreen: Vec;
  pressure: number;
  /** 0..0.85: quanto o estabilizador "segura" o traço */
  k: number;
  /** traço virou linha reta (segurar parado / Shift / marca-texto reto) */
  straight: boolean;
  snapHorizontal: boolean;
  anchorScreen: Vec;
  holdTimer: number;
}

/**
 * Caneta e marca-texto.
 *  - pressão real (caneta) com curva de sensibilidade, ou simulada pela velocidade (dedo/mouse);
 *  - estabilizador (streamline) configurável;
 *  - "segurar para reta": parar 0,6s ao final transforma o traço numa linha reta;
 *  - simetria (espelho vertical/horizontal) para desenhos e mandalas.
 */
export class PenTool extends Tool {
  readonly id: ToolId;
  private live: Live | null = null;
  private hoverAt: { pageId: ID; local: Vec } | null = null;

  constructor(
    ed: Editor,
    private readonly mode: 'pen' | 'highlighter',
  ) {
    super(ed);
    this.id = mode;
  }

  /** Configuração atual (tipo, cor, espessura) vinda das preferências. */
  config(): Pick<StrokeEl, 'kind' | 'color' | 'size' | 'opacity' | 'taper'> {
    const s = settings.get();
    if (this.mode === 'highlighter') {
      return { kind: 'highlighter', color: s.highlighter.color, size: s.highlighter.size, opacity: s.highlighter.opacity, taper: false };
    }
    const kind: PenKind = s.pen.kind;
    const preset = PEN_PRESETS[kind];
    return {
      kind,
      color: s.pen.color,
      size: s.pen.sizes[kind] ?? preset.sizes[1],
      opacity: clamp(preset.opacity * s.pen.opacity, 0.05, 1),
      taper: s.pen.taper || preset.taper,
    };
  }

  override down(e: ToolEvent): void {
    if (!e.pageId) return;
    const s = settings.get();
    const cfg = this.config();
    const preset = PEN_PRESETS[cfg.kind];
    const p0 = e.hasPressure && e.pressure > 0 ? applyPressureCurve(e.pressure, s.pressureGamma) : 0.5;
    const straight = e.shift || (this.mode === 'highlighter' && s.highlighter.straight);
    this.live = {
      pageId: e.pageId,
      template: { id: uid(), type: 'stroke', points: [], ...cfg },
      points: [{ x: e.local.x, y: e.local.y, p: p0 }],
      predicted: [],
      smoothed: e.local,
      lastScreen: e.screen,
      pressure: p0,
      k: clamp(preset.streamline * (s.smoothing / 0.5), 0, 0.85),
      straight,
      snapHorizontal: this.mode === 'highlighter' && s.highlighter.straight,
      anchorScreen: e.screen,
      holdTimer: 0,
    };
    this.hoverAt = null;
    if (this.mode === 'highlighter') {
      // o overlay mistura com o papel como o marca-texto final (multiply / screen no papel escuro)
      this.ed.overlay.style.mixBlendMode = this.ed.isDarkPaper(e.pageId) ? 'screen' : 'multiply';
    }
    this.armHold();
    this.ed.requestOverlay();
  }

  override move(e: ToolEvent): void {
    const L = this.live;
    if (!L) return;
    if (L.straight) {
      const end = this.straightEnd(L, e.local, e.shift);
      const p = L.points[0].p;
      L.points = [L.points[0], { x: end.x, y: end.y, p }];
      L.predicted = [];
      this.ed.requestOverlay();
      return;
    }
    for (const smp of e.samples) this.addSample(L, smp, e.hasPressure);
    L.predicted = e.predicted.map((q) => ({ x: q.local.x, y: q.local.y, p: L.pressure }));
    if (dist(e.screen, L.anchorScreen) > 7) {
      L.anchorScreen = e.screen;
      this.armHold();
    }
    this.ed.requestOverlay();
  }

  private addSample(L: Live, smp: ToolSample, hasPressure: boolean): void {
    const s = settings.get();
    let p: number;
    if (hasPressure) p = smp.pressure > 0 ? applyPressureCurve(smp.pressure, s.pressureGamma) : L.pressure;
    else p = simulatePressure(L.pressure, dist(smp.screen, L.lastScreen));
    L.pressure = p;
    L.lastScreen = smp.screen;
    const t = 1 - L.k;
    const x = L.smoothed.x + (smp.local.x - L.smoothed.x) * t;
    const y = L.smoothed.y + (smp.local.y - L.smoothed.y) * t;
    L.smoothed = { x, y };
    const last = L.points[L.points.length - 1];
    const min = 0.3 / this.ed.camera.zoom;
    if ((x - last.x) ** 2 + (y - last.y) ** 2 < min * min) {
      if (p > last.p) L.points[L.points.length - 1] = { x: last.x, y: last.y, p };
      return;
    }
    L.points.push({ x, y, p });
  }

  /** Linha reta: ímã em múltiplos de 45° (Shift: passos de 15°; marca-texto reto: horizontal). */
  private straightEnd(L: Live, p: Vec, shift: boolean): Vec {
    const a = L.points[0];
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    const ang = Math.atan2(dy, dx);
    const len = Math.hypot(dx, dy);
    if (L.snapHorizontal && !shift && Math.abs(Math.sin(ang)) < Math.sin(0.12)) return { x: a.x + Math.sign(dx) * len, y: a.y };
    const step = shift ? Math.PI / 12 : Math.PI / 4;
    const snapped = Math.round(ang / step) * step;
    if (shift || Math.abs(snapped - ang) < 0.06) return { x: a.x + Math.cos(snapped) * len, y: a.y + Math.sin(snapped) * len };
    return p;
  }

  private armHold(): void {
    const L = this.live;
    if (!L) return;
    clearTimeout(L.holdTimer);
    if (L.straight || !settings.get().holdToStraighten) return;
    L.holdTimer = window.setTimeout(() => this.straighten(), 600);
  }

  /** Segurou parado no fim do traço → vira linha reta (como nos apps de anotação). */
  private straighten(): void {
    const L = this.live;
    if (!L || L.straight || L.points.length < 3) return;
    if (pathLength(L.points) * this.ed.camera.zoom < 28) return;
    const a = L.points[0];
    const b = L.points[L.points.length - 1];
    const avg = L.points.reduce((n, q) => n + q.p, 0) / L.points.length;
    L.straight = true;
    L.points = [
      { x: a.x, y: a.y, p: avg },
      { x: b.x, y: b.y, p: avg },
    ];
    const end = this.straightEnd(L, b, false);
    L.points[1] = { x: end.x, y: end.y, p: avg };
    L.predicted = [];
    try {
      navigator.vibrate?.(12);
    } catch {
      /* sem vibração */
    }
    this.ed.requestOverlay();
  }

  override up(e: ToolEvent): void {
    const L = this.live;
    if (!L) return;
    this.finish();
    if (!L.straight) {
      // ponto final "cru": o traço termina exatamente onde a caneta saiu do papel
      const last = L.points[L.points.length - 1];
      if (L.points.length > 1 && dist(last, e.local) > 0.4 / this.ed.camera.zoom) L.points.push({ x: e.local.x, y: e.local.y, p: last.p });
    }
    const zoom = this.ed.camera.zoom;
    const pts = decimate(cleanPoints(L.points, 0.15), Math.max(0.12, 0.45 / zoom));
    if (!pts.length) return;
    const el: StrokeEl = { ...L.template, points: pts };
    this.ed.addElements(L.pageId, this.mirrored(el), this.mode === 'highlighter' ? 'Marca-texto' : 'Desenhar');
  }

  override cancel(): void {
    if (!this.live) return;
    this.finish();
    this.ed.requestOverlay();
  }

  private finish(): void {
    if (this.live) clearTimeout(this.live.holdTimer);
    this.live = null;
    this.ed.overlay.style.mixBlendMode = '';
  }

  override deactivate(): void {
    this.hoverAt = null;
  }

  override hover(e: ToolEvent | null): void {
    const show = e && e.pageId && (e.pointerType === 'pen' || e.pointerType === 'mouse');
    const next = show ? { pageId: e.pageId!, local: e.local } : null;
    if (!next && !this.hoverAt) return;
    this.hoverAt = next;
    this.ed.requestOverlay();
  }

  /** Cópias espelhadas conforme a simetria configurada. */
  private mirrored(el: StrokeEl): StrokeEl[] {
    const sym = settings.get().symmetry;
    if (sym === 'none' || this.mode === 'highlighter') return [el];
    const { w, h } = this.ed.pageSize;
    const mx = (s: StrokeEl): StrokeEl => ({ ...s, id: uid(), points: s.points.map((p) => ({ x: w - p.x, y: p.y, p: p.p })) });
    const my = (s: StrokeEl): StrokeEl => ({ ...s, id: uid(), points: s.points.map((p) => ({ x: p.x, y: h - p.y, p: p.p })) });
    const out = [el];
    if (sym === 'vertical' || sym === 'both') out.push(mx(el));
    if (sym === 'horizontal' || sym === 'both') out.push(my(el));
    if (sym === 'both') out.push(my(mx(el)));
    return out;
  }

  override drawOverlay(ctx: CanvasRenderingContext2D): void {
    const ed = this.ed;
    const sym = settings.get().symmetry;
    const L = this.live;
    const { w, h } = ed.pageSize;
    const z = ed.camera.zoom;

    if (sym !== 'none' && this.mode === 'pen') {
      // eixos de simetria na página atual
      const pageId = L?.pageId ?? ed.currentPageId;
      ctx.save();
      ed.applyPageTransform(ctx, pageId);
      ctx.strokeStyle = ed.isDarkPaper(pageId) ? 'rgba(255,255,255,0.35)' : 'rgba(36,86,214,0.35)';
      ctx.lineWidth = 1 / z;
      ctx.setLineDash([6 / z, 6 / z]);
      ctx.beginPath();
      if (sym === 'vertical' || sym === 'both') {
        ctx.moveTo(w / 2, 0);
        ctx.lineTo(w / 2, h);
      }
      if (sym === 'horizontal' || sym === 'both') {
        ctx.moveTo(0, h / 2);
        ctx.lineTo(w, h / 2);
      }
      ctx.stroke();
      ctx.restore();
    }

    if (L) {
      ctx.save();
      ed.applyPageTransform(ctx, L.pageId);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      const points = L.predicted.length ? [...L.points, ...L.predicted] : L.points;
      const el: StrokeEl = { ...L.template, points };
      const o = { scale: ed.dpr * z, darkPaper: ed.isDarkPaper(L.pageId) };
      for (const m of this.mirrored(el)) ed.renderer.drawLiveStroke(ctx, m, o);
      ctx.restore();
      return;
    }

    if (this.hoverAt) {
      // prévia do tamanho/cor da ponta
      const cfg = this.config();
      const c = ed.pageToScreen(this.hoverAt.pageId, this.hoverAt.local);
      const r = Math.max(1.5, (cfg.size / 2) * z);
      ctx.save();
      ctx.setTransform(ed.dpr, 0, 0, ed.dpr, 0, 0);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.globalAlpha = Math.min(0.85, cfg.opacity + 0.2);
      ctx.fillStyle = cfg.color;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.stroke();
      ctx.restore();
    }
  }
}
