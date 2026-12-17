import type { ID, Vec } from '../core/types';
import { clamp, dist } from '../core/geometry';
import { settings } from '../storage/settings';
import type { Editor } from './editor';
import type { Tool, ToolEvent, ToolSample } from './tool';

interface Ptr {
  id: number;
  type: string;
  start: Vec;
  pos: Vec;
  startTime: number;
  /** maior distância (px de tela) percorrida desde o toque */
  moved: number;
  role: 'tool' | 'nav' | 'ignored';
}

type Mode = 'idle' | 'tool' | 'pan' | 'pinch';

/** Eventos de gesto do Safari (trackpad do Mac). Não fazem parte do lib.dom. */
interface GestureEvt extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

const NEAR_PAGE_PX = 48;
const TAP_MS = 420;
const TAP_SLOP = 12;

/**
 * Traduz Pointer Events em gestos:
 *  - 1 ponteiro → ferramenta ativa (caneta, borracha…) ou rolagem (mão / dedo no "modo caneta");
 *  - 2 dedos → pinça (zoom + rolagem); toque rápido com 2 dedos = desfazer, 3 dedos = refazer;
 *  - roda do mouse / trackpad → rolagem; Ctrl + roda (ou pinça no trackpad) → zoom;
 *  - rejeição de palma: com a caneta encostada, toques são ignorados;
 *  - botão borracha da caneta (buttons & 32) → borracha temporária.
 */
export class InputController {
  private rect: DOMRect;
  private ptrs = new Map<number, Ptr>();
  private mode: Mode = 'idle';

  private toolPtr = -1;
  private toolPage: ID | null = null;
  private gestureTool: Tool | null = null;
  private toolStart = 0;
  private toolPath = 0;

  private panPtr = -1;
  private panSamples: { x: number; y: number; t: number }[] = [];
  private inertiaRaf = 0;
  private pinch: { a: number; b: number; anchor: Vec; zoom0: number; dist0: number } | null = null;
  private tap: { t0: number; max: number; moved: boolean; zoom: number } | null = null;
  private gesture: { zoom0: number } | null = null;

  private penDown = false;
  private lastPenTime = 0;
  penDetected = false;
  private space = false;

  constructor(
    private readonly ed: Editor,
    private readonly el: HTMLElement,
  ) {
    this.rect = el.getBoundingClientRect();
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onCancel);
    el.addEventListener('pointerleave', this.onLeave);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', this.prevent);
    el.addEventListener('gesturestart', this.onGestureStart as EventListener);
    el.addEventListener('gesturechange', this.onGestureChange as EventListener);
    el.addEventListener('gestureend', this.onGestureEnd as EventListener);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
  }

  destroy(): void {
    const el = this.el;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointermove', this.onMove);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointercancel', this.onCancel);
    el.removeEventListener('pointerleave', this.onLeave);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.prevent);
    el.removeEventListener('gesturestart', this.onGestureStart as EventListener);
    el.removeEventListener('gesturechange', this.onGestureChange as EventListener);
    el.removeEventListener('gestureend', this.onGestureEnd as EventListener);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    this.stopInertia();
  }

  updateRect(): void {
    this.rect = this.el.getBoundingClientRect();
  }

  get busy(): boolean {
    return this.mode !== 'idle';
  }

  /** No "modo caneta", o dedo só navega (rola/zoom) e a caneta desenha. */
  get touchNavigates(): boolean {
    const mode = settings.get().penMode;
    return mode === 'on' || (mode === 'auto' && this.penDetected) || this.ed.toolId === 'hand';
  }

  /* ------------------------------------------------------------------ */
  /* Conversões                                                          */
  /* ------------------------------------------------------------------ */

  private screen(e: { clientX: number; clientY: number }): Vec {
    return { x: e.clientX - this.rect.left, y: e.clientY - this.rect.top };
  }

  private sample(e: PointerEvent, pageId: ID | null): ToolSample {
    const screen = this.screen(e);
    const local = pageId ? this.ed.screenToPage(pageId, screen) : this.ed.camera.toDoc(screen);
    return { local, screen, pressure: e.pressure, time: e.timeStamp };
  }

  private event(e: PointerEvent, pageId: ID | null, withSamples = false): ToolEvent {
    const base = this.sample(e, pageId);
    let samples: ToolSample[] = [base];
    let predicted: ToolSample[] = [];
    if (withSamples) {
      const co = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      if (co.length > 1) samples = co.map((c) => this.sample(c, pageId));
      const pr = typeof e.getPredictedEvents === 'function' ? e.getPredictedEvents() : [];
      predicted = pr.slice(0, 2).map((c) => this.sample(c, pageId));
    }
    return {
      ...base,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      pageId,
      hasPressure: e.pointerType === 'pen' && settings.get().pressure,
      shift: e.shiftKey,
      alt: e.altKey,
      mod: e.ctrlKey || e.metaKey,
      samples,
      predicted,
    };
  }

  /** Página sob o ponto; se estiver fora, aceita a página mais próxima a até 48px. */
  private pageFor(screen: Vec): ID | null {
    const ed = this.ed;
    const doc = ed.camera.toDoc(screen);
    const hit = ed.pageAtDoc(doc);
    if (hit) return hit.pageId;
    const { w, h } = ed.pageSize;
    let best: ID | null = null;
    let bestD = NEAR_PAGE_PX / ed.camera.zoom;
    for (const s of ed.slots) {
      const dx = doc.x < 0 ? -doc.x : doc.x > w ? doc.x - w : 0;
      const dy = doc.y < s.y ? s.y - doc.y : doc.y > s.y + h ? doc.y - s.y - h : 0;
      const d = Math.max(dx, dy);
      if (d < bestD) {
        bestD = d;
        best = s.id;
      }
    }
    return best;
  }

  /* ------------------------------------------------------------------ */
  /* Pointer events                                                      */
  /* ------------------------------------------------------------------ */

  private onDown = (e: PointerEvent): void => {
    e.preventDefault();
    this.stopInertia();
    this.updateRect();
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      /* alguns navegadores recusam em ponteiros sintéticos */
    }
    const s = this.screen(e);
    const p: Ptr = { id: e.pointerId, type: e.pointerType, start: s, pos: s, startTime: performance.now(), moved: 0, role: 'ignored' };
    this.ptrs.set(e.pointerId, p);
    const ed = this.ed;

    if (e.pointerType === 'pen') {
      this.penDown = true;
      this.lastPenTime = performance.now();
      if (!this.penDetected && settings.get().penMode === 'auto') {
        this.penDetected = true;
        ed.cb.onPenDetected();
      }
      if (this.tap) this.tap.moved = true;
    }

    // Toque fora do texto em edição finaliza a edição (com a ferramenta Texto, só isso).
    if (ed.textEditor.active) {
      ed.textEditor.commit();
      if (ed.toolId === 'text') return;
    }

    if (e.pointerType === 'touch') return this.touchDown(p, e);

    // ---- caneta e mouse ----
    if (e.pointerType === 'pen' && this.mode !== 'idle') {
      const owner = this.ownerType();
      if (owner === 'touch') {
        // a palma chegou antes da caneta: abandona o gesto do dedo
        this.abortCurrent();
        for (const q of this.ptrs.values()) if (q.type === 'touch') q.role = 'ignored';
      }
    }
    if (this.mode !== 'idle') return;

    const mouseNav = e.pointerType === 'mouse' && (e.button === 1 || e.button === 2 || this.space);
    if (mouseNav || ed.toolId === 'hand') return this.startPan(p);

    let tool = ed.tool;
    if (e.pointerType === 'pen' && (e.buttons & 32 || e.button === 5 || e.buttons & 2)) {
      // botão lateral / ponta borracha: apaga sem trocar de ferramenta (e some com o cursor da atual)
      tool = ed.tools.eraser;
      if (tool !== ed.tool) ed.tool.hover(null);
    }
    if (!this.startTool(p, e, tool)) this.startPan(p);
  };

  private touchDown(p: Ptr, e: PointerEvent): void {
    const touches = [...this.ptrs.values()].filter((q) => q.type === 'touch');
    if (touches.length === 1) this.tap = { t0: performance.now(), max: 1, moved: this.penDown, zoom: this.ed.camera.zoom };
    else if (this.tap) this.tap.max = Math.max(this.tap.max, touches.length);

    // rejeição de palma: caneta encostada (ou usada há instantes)
    if (this.penDown || performance.now() - this.lastPenTime < 250) return;

    if (this.mode === 'tool' && this.ownerType() === 'touch') {
      const first = this.ptrs.get(this.toolPtr)!;
      const young = performance.now() - this.toolStart < 300 || this.toolPath < 30;
      if (young) this.abortCurrent();
      else this.finishTool(e);
      this.startPinch(first.id, p.id);
      return;
    }
    if (this.mode === 'pan' && this.ptrs.get(this.panPtr)?.type === 'touch') {
      const first = this.panPtr;
      this.endPan(false);
      this.startPinch(first, p.id);
      return;
    }
    if (this.mode !== 'idle') return;

    if (this.touchNavigates) return this.startPan(p);
    if (!this.startTool(p, e, this.ed.tool)) this.startPan(p);
  }

  private onMove = (e: PointerEvent): void => {
    const p = this.ptrs.get(e.pointerId);
    if (!p) {
      if (e.pointerType !== 'touch' && this.mode === 'idle') this.hover(e);
      return;
    }
    const s = this.screen(e);
    const prev = p.pos;
    p.pos = s;
    p.moved = Math.max(p.moved, dist(s, p.start));
    if (p.type === 'touch' && this.tap && p.moved > TAP_SLOP) this.tap.moved = true;

    if (this.mode === 'tool' && e.pointerId === this.toolPtr && this.gestureTool) {
      this.toolPath += dist(prev, s);
      this.gestureTool.move(this.event(e, this.toolPage, true));
    } else if (this.mode === 'pan' && e.pointerId === this.panPtr) {
      this.ed.panBy(s.x - prev.x, s.y - prev.y);
      const t = performance.now();
      this.panSamples.push({ x: s.x, y: s.y, t });
      while (this.panSamples.length > 2 && t - this.panSamples[0].t > 100) this.panSamples.shift();
    } else if (this.mode === 'pinch' && this.pinch && (e.pointerId === this.pinch.a || e.pointerId === this.pinch.b)) {
      this.updatePinch();
    }
  };

  private onUp = (e: PointerEvent): void => {
    const p = this.ptrs.get(e.pointerId);
    if (!p) return;
    this.ptrs.delete(e.pointerId);
    if (e.pointerType === 'pen') {
      this.penDown = [...this.ptrs.values()].some((q) => q.type === 'pen');
      this.lastPenTime = performance.now();
    }

    if (this.mode === 'tool' && e.pointerId === this.toolPtr) this.finishTool(e);
    else if (this.mode === 'pan' && e.pointerId === this.panPtr) this.endPan(p.type !== 'mouse');
    else if (this.mode === 'pinch' && this.pinch && (e.pointerId === this.pinch.a || e.pointerId === this.pinch.b)) {
      const other = e.pointerId === this.pinch.a ? this.pinch.b : this.pinch.a;
      this.endPinch();
      const rest = this.ptrs.get(other);
      if (rest) this.startPan(rest);
    }
    if (p.type === 'touch') this.checkTap();
  };

  private onCancel = (e: PointerEvent): void => {
    const p = this.ptrs.get(e.pointerId);
    if (!p) return;
    if (this.mode === 'tool' && e.pointerId === this.toolPtr) this.abortCurrent();
    this.ptrs.delete(e.pointerId);
    if (e.pointerType === 'pen') this.penDown = [...this.ptrs.values()].some((q) => q.type === 'pen');
    if (this.mode === 'pan' && e.pointerId === this.panPtr) this.endPan(false);
    if (this.mode === 'pinch' && this.pinch && (e.pointerId === this.pinch.a || e.pointerId === this.pinch.b)) this.endPinch();
    if (![...this.ptrs.values()].some((q) => q.type === 'touch')) this.tap = null;
  };

  private onLeave = (e: PointerEvent): void => {
    if (!this.ptrs.has(e.pointerId) && e.pointerType !== 'touch') this.ed.tool.hover(null);
  };

  private hover(e: PointerEvent): void {
    const s = this.screen(e);
    const hit = this.ed.pageAtDoc(this.ed.camera.toDoc(s));
    this.ed.tool.hover(this.event(e, hit?.pageId ?? null));
  }

  private prevent = (e: Event): void => e.preventDefault();

  /* ------------------------------------------------------------------ */
  /* Ferramenta                                                          */
  /* ------------------------------------------------------------------ */

  private ownerType(): string | null {
    const id = this.mode === 'tool' ? this.toolPtr : this.mode === 'pan' ? this.panPtr : this.pinch?.a ?? -1;
    return this.ptrs.get(id)?.type ?? null;
  }

  private startTool(p: Ptr, e: PointerEvent, tool: Tool): boolean {
    const pageId = this.pageFor(p.start);
    if (!pageId) return false;
    p.role = 'tool';
    this.mode = 'tool';
    this.toolPtr = p.id;
    this.toolPage = pageId;
    this.gestureTool = tool;
    this.toolStart = performance.now();
    this.toolPath = 0;
    this.ed.overrideTool = tool === this.ed.tool ? null : tool;
    tool.down(this.event(e, pageId));
    return true;
  }

  private finishTool(e: PointerEvent): void {
    const tool = this.gestureTool;
    const page = this.toolPage;
    this.resetTool();
    tool?.up(this.event(e, page));
    this.ed.overrideTool = null;
    this.ed.requestOverlay();
  }

  private resetTool(): void {
    this.mode = 'idle';
    this.toolPtr = -1;
    this.gestureTool = null;
  }

  /** Cancela o gesto atual sem efeitos (ex.: segundo dedo virou pinça, palma). */
  private abortCurrent(): void {
    if (this.mode === 'tool') {
      const tool = this.gestureTool;
      this.resetTool();
      tool?.cancel();
      this.ed.overrideTool = null;
      this.ed.requestOverlay();
    } else if (this.mode === 'pan') this.endPan(false);
    else if (this.mode === 'pinch') this.endPinch();
  }

  /** Chamado pelo editor ao trocar de ferramenta no meio de um gesto. */
  cancelGesture(): void {
    if (this.mode === 'tool') this.abortCurrent();
  }

  /* ------------------------------------------------------------------ */
  /* Navegação                                                           */
  /* ------------------------------------------------------------------ */

  private startPan(p: Ptr): void {
    p.role = 'nav';
    this.mode = 'pan';
    this.panPtr = p.id;
    this.panSamples = [{ x: p.pos.x, y: p.pos.y, t: performance.now() }];
    this.ed.beginViewGesture();
    if (p.type === 'mouse') this.el.style.cursor = 'grabbing';
  }

  private endPan(inertia: boolean): void {
    this.mode = 'idle';
    this.panPtr = -1;
    this.el.style.cursor = this.space ? 'grab' : this.ed.tool.cursor;
    const s = this.panSamples;
    const a = s[0];
    const b = s[s.length - 1];
    const dt = b && a ? b.t - a.t : 0;
    if (inertia && dt > 10 && performance.now() - b.t < 60) {
      const vx = (b.x - a.x) / dt;
      const vy = (b.y - a.y) / dt;
      if (Math.hypot(vx, vy) > 0.3) return this.startInertia(vx, vy);
    }
    this.ed.endViewGesture();
  }

  private startInertia(vx: number, vy: number): void {
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(40, now - last);
      last = now;
      const decay = Math.pow(0.94, dt / 16);
      vx *= decay;
      vy *= decay;
      const bx = this.ed.camera.x;
      const by = this.ed.camera.y;
      this.ed.panBy(vx * dt, vy * dt);
      // parou nas bordas → encerra
      const stuck = Math.abs(this.ed.camera.x - bx) < 0.01 && Math.abs(this.ed.camera.y - by) < 0.01;
      if (Math.hypot(vx, vy) > 0.02 && !stuck) this.inertiaRaf = requestAnimationFrame(step);
      else {
        this.inertiaRaf = 0;
        this.ed.endViewGesture();
      }
    };
    this.inertiaRaf = requestAnimationFrame(step);
  }

  private stopInertia(): void {
    if (this.inertiaRaf) {
      cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = 0;
      this.ed.endViewGesture();
    }
  }

  private startPinch(a: number, b: number): void {
    const pa = this.ptrs.get(a);
    const pb = this.ptrs.get(b);
    if (!pa || !pb) return;
    pa.role = pb.role = 'nav';
    const c = { x: (pa.pos.x + pb.pos.x) / 2, y: (pa.pos.y + pb.pos.y) / 2 };
    this.pinch = { a, b, anchor: this.ed.camera.toDoc(c), zoom0: this.ed.camera.zoom, dist0: Math.max(12, dist(pa.pos, pb.pos)) };
    this.mode = 'pinch';
    this.ed.beginViewGesture();
  }

  private updatePinch(): void {
    const pin = this.pinch;
    const pa = pin && this.ptrs.get(pin.a);
    const pb = pin && this.ptrs.get(pin.b);
    if (!pin || !pa || !pb) return;
    const c = { x: (pa.pos.x + pb.pos.x) / 2, y: (pa.pos.y + pb.pos.y) / 2 };
    const ed = this.ed;
    const zoom = clamp((pin.zoom0 * dist(pa.pos, pb.pos)) / pin.dist0, ed.minZoom, ed.maxZoom);
    ed.camera.zoom = zoom;
    ed.camera.x = c.x - pin.anchor.x * zoom;
    ed.camera.y = c.y - pin.anchor.y * zoom;
    ed.afterCamera();
  }

  private endPinch(): void {
    this.pinch = null;
    this.mode = 'idle';
    const ed = this.ed;
    // "ímã": perto de ajustar à largura, encaixa
    const fit = ed.fitZoom();
    if (Math.abs(ed.camera.zoom / fit - 1) < 0.06 && ed.camera.zoom !== fit) {
      ed.endViewGesture();
      ed.fitWidth();
      return;
    }
    ed.endViewGesture();
  }

  /** Toque rápido com 2 dedos = desfazer; com 3 = refazer. */
  private checkTap(): void {
    if ([...this.ptrs.values()].some((q) => q.type === 'touch')) return;
    const t = this.tap;
    this.tap = null;
    if (!t || t.moved || t.max < 2 || !settings.get().twoFingerUndo) return;
    if (performance.now() - t.t0 > TAP_MS) return;
    if (Math.abs(this.ed.camera.zoom / t.zoom - 1) > 0.03) return;
    if (t.max === 2) this.ed.undo();
    else this.ed.redo();
  }

  /* ------------------------------------------------------------------ */
  /* Roda do mouse, trackpad e teclado                                   */
  /* ------------------------------------------------------------------ */

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.stopInertia();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.ed.viewH : 1;
    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;
    this.ed.wheelGesture();
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(clamp(-dy, -60, 60) * 0.01);
      this.ed.zoomAt(this.screen(e), this.ed.camera.zoom * factor);
    } else {
      if (e.shiftKey && !dx) {
        dx = dy;
        dy = 0;
      }
      this.ed.panBy(-dx, -dy);
    }
  };

  private onGestureStart = (e: GestureEvt): void => {
    e.preventDefault();
    if ([...this.ptrs.values()].some((q) => q.type === 'touch')) return;
    this.gesture = { zoom0: this.ed.camera.zoom };
    this.ed.beginViewGesture();
  };

  private onGestureChange = (e: GestureEvt): void => {
    e.preventDefault();
    if (!this.gesture) return;
    this.updateRect();
    this.ed.zoomAt(this.screen(e), this.gesture.zoom0 * e.scale);
  };

  private onGestureEnd = (e: GestureEvt): void => {
    e.preventDefault();
    if (!this.gesture) return;
    this.gesture = null;
    this.ed.endViewGesture();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.code !== 'Space' || e.repeat || isTyping(e.target)) return;
    this.space = true;
    if (this.mode === 'idle') this.el.style.cursor = 'grab';
    e.preventDefault();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code !== 'Space') return;
    this.space = false;
    if (this.mode === 'idle') this.el.style.cursor = this.ed.tool.cursor;
  };

  private onWindowBlur = (): void => {
    this.space = false;
  };
}

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}
