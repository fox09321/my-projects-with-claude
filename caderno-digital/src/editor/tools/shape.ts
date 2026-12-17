import type { ID, ShapeEl, ShapeKind, Vec } from '../../core/types';
import { uid } from '../../core/geometry';
import { isLineShape } from '../../core/shapes';
import { settings } from '../../storage/settings';
import { Tool, type ToolEvent } from '../tool';

const SQUARE_DEFAULT: readonly ShapeKind[] = ['ellipse', 'star', 'heart', 'hexagon', 'diamond', 'triangle'];

/**
 * Formas geométricas: arrastar desenha (Shift = proporção 1:1 / ângulos de 15°; Alt = a partir do centro).
 * Um toque cria a forma com tamanho padrão.
 */
export class ShapeTool extends Tool {
  readonly id = 'shape' as const;
  private g: { pageId: ID; start: Vec; el: ShapeEl; moved: boolean } | null = null;

  override down(e: ToolEvent): void {
    if (!e.pageId) return;
    const s = settings.get().shape;
    this.g = {
      pageId: e.pageId,
      start: e.local,
      moved: false,
      el: {
        id: uid(),
        type: 'shape',
        shape: s.shape,
        stroke: s.stroke,
        strokeWidth: s.strokeWidth,
        fill: s.fill,
        fillOpacity: s.fillOpacity,
        dash: s.dash,
        x: e.local.x,
        y: e.local.y,
        w: 0,
        h: 0,
        rotation: 0,
      },
    };
  }

  override move(e: ToolEvent): void {
    this.update(e.local, e.shift, e.alt);
  }

  private update(p: Vec, shift: boolean, alt: boolean): void {
    const g = this.g;
    if (!g) return;
    const a = g.start;
    let dx = p.x - a.x;
    let dy = p.y - a.y;
    if (Math.hypot(dx, dy) * this.ed.camera.zoom > 5) g.moved = true;
    if (isLineShape(g.el.shape)) {
      if (shift) {
        const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
        const len = Math.hypot(dx, dy);
        dx = Math.cos(ang) * len;
        dy = Math.sin(ang) * len;
      }
      g.el = { ...g.el, x: a.x, y: a.y, w: dx, h: dy };
    } else {
      if (shift) {
        const m = Math.max(Math.abs(dx), Math.abs(dy));
        dx = Math.sign(dx || 1) * m;
        dy = Math.sign(dy || 1) * m;
      }
      let x0 = a.x;
      let y0 = a.y;
      if (alt) {
        x0 -= dx;
        y0 -= dy;
        dx *= 2;
        dy *= 2;
      }
      g.el = { ...g.el, x: Math.min(x0, x0 + dx), y: Math.min(y0, y0 + dy), w: Math.abs(dx), h: Math.abs(dy) };
    }
    this.ed.requestOverlay();
  }

  override up(e: ToolEvent): void {
    this.update(e.local, e.shift, e.alt);
    const g = this.g;
    this.g = null;
    this.ed.requestOverlay();
    if (!g) return;
    let el = g.el;
    if (!g.moved) {
      if (isLineShape(el.shape)) return;
      const square = SQUARE_DEFAULT.includes(el.shape);
      const w = square ? 120 : 170;
      const h = square ? 120 : 100;
      el = { ...el, x: g.start.x - w / 2, y: g.start.y - h / 2, w, h };
    }
    this.ed.addElements(g.pageId, [el], 'Forma');
  }

  override cancel(): void {
    this.g = null;
    this.ed.requestOverlay();
  }

  override drawOverlay(ctx: CanvasRenderingContext2D): void {
    const g = this.g;
    if (!g || !g.moved) return;
    const ed = this.ed;
    ctx.save();
    ed.applyPageTransform(ctx, g.pageId);
    ctx.beginPath();
    ctx.rect(0, 0, ed.pageSize.w, ed.pageSize.h);
    ctx.clip();
    ed.renderer.drawElement(ctx, g.el, { scale: ed.dpr * ed.camera.zoom, darkPaper: ed.isDarkPaper(g.pageId) });
    ctx.restore();
  }
}
