import type { ID, TextEl, Vec } from '../../core/types';
import { uid } from '../../core/geometry';
import { hitTest } from '../../core/elements';
import { LINE_HEIGHT, textPadding } from '../../core/text-layout';
import { settings } from '../../storage/settings';
import { Tool, type ToolEvent } from '../tool';

/**
 * Texto pelo teclado: toque cria uma caixa (arrastar define a largura);
 * toque num texto existente abre a edição.
 */
export class TextTool extends Tool {
  readonly id = 'text' as const;
  override readonly cursor = 'text';
  private drag: { pageId: ID; start: Vec; cur: Vec } | null = null;

  override down(e: ToolEvent): void {
    const ed = this.ed;
    const page = e.pageId ? ed.getPage(e.pageId) : undefined;
    if (!page || !e.pageId) return;
    const tol = (e.pointerType === 'touch' ? 10 : 4) / ed.camera.zoom;
    for (let i = page.elements.length - 1; i >= 0; i--) {
      const el = page.elements[i];
      if (el.type === 'text' && hitTest(el, e.local, tol)) {
        this.drag = null;
        ed.editText(e.pageId, el);
        return;
      }
    }
    this.drag = { pageId: e.pageId, start: e.local, cur: e.local };
  }

  override move(e: ToolEvent): void {
    if (!this.drag) return;
    this.drag.cur = e.local;
    this.ed.requestOverlay();
  }

  override up(e: ToolEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    d.cur = e.local;
    const ed = this.ed;
    const style = settings.get().text;
    const pw = ed.pageSize.w;
    const ph = ed.pageSize.h;
    const dragW = Math.abs(d.cur.x - d.start.x);
    let x = dragW * ed.camera.zoom > 40 ? Math.min(d.start.x, d.cur.x) : d.start.x;
    let w = dragW * ed.camera.zoom > 40 ? dragW : Math.min(380, pw - x - 24);
    w = Math.max(w, Math.min(140, pw - 16));
    if (x + w > pw - 8) x = Math.max(8, pw - 8 - w);
    const pad = textPadding(style);
    const h = style.fontSize * LINE_HEIGHT + pad * 2;
    const y = Math.min(ph - h - 4, Math.max(4, d.start.y - h / 2));
    const el: TextEl = { id: uid(), type: 'text', text: '', x, y, w, h, rotation: 0, ...style };
    ed.textEditor.open(d.pageId, el, true);
    ed.requestOverlay();
  }

  override cancel(): void {
    this.drag = null;
    this.ed.requestOverlay();
  }

  override drawOverlay(ctx: CanvasRenderingContext2D): void {
    const d = this.drag;
    if (!d) return;
    const ed = this.ed;
    const a = ed.pageToScreen(d.pageId, d.start);
    const b = ed.pageToScreen(d.pageId, d.cur);
    if (Math.abs(b.x - a.x) < 40) return;
    const h = settings.get().text.fontSize * LINE_HEIGHT * ed.camera.zoom;
    ctx.save();
    ctx.setTransform(ed.dpr, 0, 0, ed.dpr, 0, 0);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = ed.accent;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.min(a.x, b.x), a.y - h / 2, Math.abs(b.x - a.x), h);
    ctx.restore();
  }
}
