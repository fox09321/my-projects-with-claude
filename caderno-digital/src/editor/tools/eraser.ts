import type { ID, Page, PageElement, Vec } from '../../core/types';
import { rectsIntersect } from '../../core/geometry';
import { elementBounds } from '../../core/elements';
import { eraseCircleFromStroke, shapeHitsCircle, strokeHitsCircle } from '../../core/eraser';
import { settings } from '../../storage/settings';
import { Tool, type ToolEvent } from '../tool';

/**
 * Borracha com dois modos:
 *  - "parcial": apaga só a parte do traço sob o círculo (corte geométrico exato);
 *  - "traço inteiro": remove traços/formas tocados.
 * O raio é constante na TELA (mesma sensação em qualquer zoom). Texto e imagens não são apagados
 * (use a seleção), o que evita acidentes ao apagar anotações sobre fotos.
 */
export class EraserTool extends Tool {
  readonly id = 'eraser' as const;
  override readonly cursor = 'none';
  private g: { pageId: ID; before: Page; elements: PageElement[]; last: Vec; changed: boolean; dirty: boolean } | null = null;
  private cursorAt: { screen: Vec; pressed: boolean } | null = null;

  private radius(): number {
    return settings.get().eraser.size / 2 / this.ed.camera.zoom;
  }

  override down(e: ToolEvent): void {
    const page = e.pageId ? this.ed.getPage(e.pageId) : undefined;
    if (!page || !e.pageId) return;
    this.g = { pageId: e.pageId, before: page, elements: [...page.elements], last: e.local, changed: false, dirty: false };
    this.cursorAt = { screen: e.screen, pressed: true };
    this.eraseAt(e.local);
    this.flush();
  }

  override move(e: ToolEvent): void {
    const g = this.g;
    if (!g) return;
    const r = this.radius();
    const step = Math.max(0.5, r * 0.5);
    for (const s of e.samples) {
      // varre o caminho entre amostras: movimentos rápidos não deixam "falhas"
      const dx = s.local.x - g.last.x;
      const dy = s.local.y - g.last.y;
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / step));
      for (let i = 1; i <= n; i++) this.eraseAt({ x: g.last.x + (dx * i) / n, y: g.last.y + (dy * i) / n });
      g.last = s.local;
    }
    this.cursorAt = { screen: e.screen, pressed: true };
    this.flush();
    this.ed.requestOverlay();
  }

  private eraseAt(c: Vec): void {
    const g = this.g!;
    const r = this.radius();
    const opt = settings.get().eraser;
    const area = { x: c.x - r, y: c.y - r, w: r * 2, h: r * 2 };
    const els = g.elements;
    let out: PageElement[] | null = null;
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      let repl: PageElement[] | null = null;
      if (rectsIntersect(elementBounds(el), area)) {
        if (el.type === 'stroke') {
          if (!opt.highlighterOnly || el.kind === 'highlighter') {
            if (opt.mode === 'partial') repl = eraseCircleFromStroke(el, c, r);
            else if (strokeHitsCircle(el, c, r)) repl = [];
          }
        } else if (el.type === 'shape' && !opt.highlighterOnly && shapeHitsCircle(el, c, r)) {
          repl = [];
        }
      }
      if (repl) {
        if (!out) out = els.slice(0, i);
        out.push(...repl);
      } else if (out) out.push(el);
    }
    if (out) {
      g.elements = out;
      g.changed = true;
      g.dirty = true;
    }
  }

  /** Mostra o resultado parcial (sem histórico) enquanto o dedo/caneta se move. */
  private flush(): void {
    const g = this.g;
    if (!g || !g.dirty) return;
    g.dirty = false;
    this.ed.setTransient({ ...g.before, elements: g.elements });
  }

  override up(e: ToolEvent): void {
    const g = this.g;
    this.g = null;
    this.cursorAt = e.pointerType === 'touch' ? null : { screen: e.screen, pressed: false };
    this.ed.requestOverlay();
    if (!g || !g.changed) return;
    this.ed.commitPage(g.pageId, { ...g.before, elements: g.elements }, 'Apagar', { before: g.before });
  }

  override cancel(): void {
    const g = this.g;
    this.g = null;
    this.cursorAt = null;
    if (g?.changed) this.ed.setTransient(g.before);
    this.ed.requestOverlay();
  }

  override hover(e: ToolEvent | null): void {
    this.cursorAt = e ? { screen: e.screen, pressed: false } : null;
    this.ed.requestOverlay();
  }

  override deactivate(): void {
    this.cursorAt = null;
  }

  override drawOverlay(ctx: CanvasRenderingContext2D): void {
    const c = this.cursorAt;
    if (!c) return;
    const ed = this.ed;
    const r = settings.get().eraser.size / 2;
    ctx.save();
    ctx.setTransform(ed.dpr, 0, 0, ed.dpr, 0, 0);
    ctx.beginPath();
    ctx.arc(c.screen.x, c.screen.y, r, 0, Math.PI * 2);
    ctx.fillStyle = c.pressed ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.3)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(30,35,50,0.75)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c.screen.x, c.screen.y, r + 1.5, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.stroke();
    ctx.restore();
  }
}
