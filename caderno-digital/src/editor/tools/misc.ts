import type { ID, Vec } from '../../core/types';
import { settings } from '../../storage/settings';
import { Tool, type ToolEvent } from '../tool';

/** Mão: só navega (o InputController trata o arraste como rolagem). */
export class HandTool extends Tool {
  readonly id = 'hand' as const;
  override readonly cursor = 'grab';
}

const LASER_MS = 700;

/** Ponteiro laser para apresentar/explicar: rastro que some sozinho, não altera a página. */
export class LaserTool extends Tool {
  readonly id = 'laser' as const;
  override readonly cursor = 'crosshair';
  private trail: { pageId: ID; x: number; y: number; t: number }[] = [];
  private head: { pageId: ID; p: Vec } | null = null;
  private pressed = false;
  private raf = 0;

  override down(e: ToolEvent): void {
    this.pressed = true;
    this.add(e);
  }

  override move(e: ToolEvent): void {
    this.add(e);
  }

  override up(): void {
    this.pressed = false;
    this.loop();
  }

  override hover(e: ToolEvent | null): void {
    this.head = e?.pageId && e.pointerType !== 'touch' ? { pageId: e.pageId, p: e.local } : null;
    this.ed.requestOverlay();
  }

  override cancel(): void {
    this.pressed = false;
    this.trail = [];
    this.ed.requestOverlay();
  }

  override deactivate(): void {
    this.cancel();
    this.head = null;
  }

  private add(e: ToolEvent): void {
    if (!e.pageId) return;
    const now = performance.now();
    for (const s of e.samples) this.trail.push({ pageId: e.pageId, x: s.local.x, y: s.local.y, t: now });
    this.head = { pageId: e.pageId, p: e.local };
    this.loop();
  }

  private loop(): void {
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (): void => {
    this.raf = 0;
    const now = performance.now();
    this.trail = this.trail.filter((p) => now - p.t < LASER_MS);
    if (!this.pressed && !this.trail.length && this.head && this.ed.toolId !== 'laser') this.head = null;
    this.ed.requestOverlay();
    if (this.trail.length || this.pressed) this.loop();
  };

  override drawOverlay(ctx: CanvasRenderingContext2D): void {
    const ed = this.ed;
    const color = settings.get().laserColor;
    const now = performance.now();
    ctx.save();
    ctx.setTransform(ed.dpr, 0, 0, ed.dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pts = this.trail.map((p) => ({ ...ed.pageToScreen(p.pageId, p), t: p.t }));
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const life = 1 - (now - b.t) / LASER_MS;
      if (life <= 0) continue;
      ctx.globalAlpha = life;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 + life * 4;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (this.head && (this.pressed || this.trail.length || ed.toolId === 'laser')) {
      const h = ed.pageToScreen(this.head.pageId, this.head.p);
      ctx.beginPath();
      ctx.arc(h.x, h.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.shadowBlur = 16;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(h.x, h.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
    }
    ctx.restore();
  }
}

/** Conta-gotas: captura uma cor da página e aplica à ferramenta anterior. */
export class EyedropperTool extends Tool {
  readonly id = 'eyedropper' as const;
  override readonly cursor = 'crosshair';
  private at: { screen: Vec; color: string | null; touch: boolean } | null = null;

  private preview(e: ToolEvent): void {
    this.at = { screen: e.screen, color: this.ed.pickColor(e.screen), touch: e.pointerType === 'touch' };
    this.ed.requestOverlay();
  }

  override down(e: ToolEvent): void {
    this.preview(e);
  }

  override move(e: ToolEvent): void {
    this.preview(e);
  }

  override hover(e: ToolEvent | null): void {
    if (e) this.preview(e);
    else {
      this.at = null;
      this.ed.requestOverlay();
    }
  }

  override up(e: ToolEvent): void {
    const color = this.ed.pickColor(e.screen);
    this.at = null;
    if (color) this.ed.applyPickedColor(color);
    this.ed.setTool(this.ed.prevToolId === 'eyedropper' ? 'pen' : this.ed.prevToolId);
  }

  override cancel(): void {
    this.at = null;
  }

  override drawOverlay(ctx: CanvasRenderingContext2D): void {
    const a = this.at;
    if (!a?.color) return;
    const ed = this.ed;
    // lupa acima do dedo (no toque o dedo cobriria a cor)
    const cx = a.screen.x;
    const cy = a.screen.y - (a.touch ? 64 : 34);
    ctx.save();
    ctx.setTransform(ed.dpr, 0, 0, ed.dpr, 0, 0);
    ctx.shadowColor = 'rgba(0,0,0,0.3)';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fillStyle = a.color;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.arc(cx, cy, 26.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(a.screen.x, a.screen.y, 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}
