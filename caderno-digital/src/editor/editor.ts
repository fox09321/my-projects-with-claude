import type {
  AssetRecord,
  ID,
  ImageEl,
  Notebook,
  Page,
  PageBackground,
  PageElement,
  PageSize,
  Rect,
  Section,
  TextEl,
  Vec,
} from '../core/types';
import { History, type Command } from '../core/history';
import { boxCenter, clamp, matAround, matRotate, rectsIntersect, uid } from '../core/geometry';
import { cloneElements, elementsBounds, recolorElement, transformElement, translateElement } from '../core/elements';
import { isDark } from '../core/color';
import { SECTION_COLORS } from '../core/color';
import { measureTextLayout, Renderer } from '../render/renderer';
import { ImageCache } from '../render/image-cache';
import type { Repository } from '../storage/repository';
import { settings } from '../storage/settings';
import { Camera } from './camera';
import { InputController } from './input';
import { TextEditor } from './text-editor';
import type { Tool, ToolId } from './tool';
import { PenTool } from './tools/pen';
import { EraserTool } from './tools/eraser';
import { SelectTool } from './tools/select';
import { TextTool } from './tools/text';
import { ShapeTool } from './tools/shape';
import { EyedropperTool, HandTool, LaserTool } from './tools/misc';

export interface EditorCallbacks {
  onHistory(): void;
  onPage(index: number, total: number, pageId: ID): void;
  onSelection(): void;
  onTool(id: ToolId): void;
  onStructure(): void;
  onCamera(): void;
  onSave(state: 'saving' | 'saved' | 'error'): void;
  onPenDetected(): void;
  onTextEdit(active: boolean): void;
  toast(msg: string): void;
}

interface Slot {
  id: ID;
  index: number;
  y: number;
  section: number;
  sectionStart: boolean;
}

export const PAGE_GAP = 28;
export const SECTION_HEADER = 50;
const VIEW_PAD = 12;

/**
 * Controlador central do caderno aberto.
 *  - Modelo: notebook + mapa de páginas (imutáveis) + histórico (Command).
 *  - Visão: duas camadas de canvas (principal = conteúdo salvo; overlay = traço em andamento,
 *    seleção e cursores) + uma camada DOM (editor de texto).
 *  - Persistência: páginas alteradas ficam "sujas" e são gravadas com debounce.
 */
export class Editor {
  static clipboard: PageElement[] | null = null;

  notebook: Notebook;
  readonly pages = new Map<ID, Page>();
  slots: Slot[] = [];
  private slotById = new Map<ID, Slot>();
  docHeight = 0;

  readonly camera = new Camera();
  readonly history: History;
  readonly images: ImageCache;
  readonly renderer: Renderer;

  readonly stage: HTMLElement;
  readonly main: HTMLCanvasElement;
  readonly overlay: HTMLCanvasElement;
  readonly layer: HTMLElement;
  private readonly mctx: CanvasRenderingContext2D;
  private readonly octx: CanvasRenderingContext2D;
  dpr = 1;
  viewW = 0;
  viewH = 0;

  readonly hidden = new Set<ID>();
  readonly tools: Record<ToolId, Tool>;
  toolId: ToolId = 'pen';
  prevToolId: ToolId = 'pen';
  selection: { pageId: ID; ids: Set<ID> } | null = null;
  /** true enquanto a seleção está sendo movida/girada (a barra flutuante se esconde) */
  selectionBusy = false;
  /** ferramenta temporária do gesto atual (ex.: botão borracha da caneta) */
  overrideTool: Tool | null = null;
  readonly input: InputController;
  readonly textEditor: TextEditor;
  currentIndex = 0;
  accent = '#2456d6';
  deskColor = '#e9e6df';

  private raf = 0;
  private needMain = false;
  private needOverlay = false;
  private lastRenderCost = 0;
  private viewGestures = 0;
  private snapshot: { canvas: HTMLCanvasElement; zoom: number; x: number; y: number } | null = null;
  private wheelTimer = 0;
  private animRaf = 0;
  private resizeObs: ResizeObserver;

  private dirtyPages = new Set<ID>();
  private deletedPages = new Set<ID>();
  private notebookDirty = false;
  private saveTimer = 0;
  private destroyed = false;

  constructor(
    container: HTMLElement,
    readonly repo: Repository,
    notebook: Notebook,
    pages: readonly Page[],
    readonly cb: EditorCallbacks,
  ) {
    this.notebook = notebook;
    for (const p of pages) this.pages.set(p.id, p);

    this.stage = document.createElement('div');
    this.stage.className = 'stage';
    this.main = document.createElement('canvas');
    this.main.className = 'stage-main';
    this.overlay = document.createElement('canvas');
    this.overlay.className = 'stage-overlay';
    this.layer = document.createElement('div');
    this.layer.className = 'stage-layer';
    this.stage.append(this.main, this.overlay, this.layer);
    container.append(this.stage);

    this.mctx = this.main.getContext('2d', { alpha: false })!;
    this.octx = this.overlay.getContext('2d')!;

    this.images = new ImageCache(repo, () => this.requestRender(true, true));
    this.renderer = new Renderer(this.images);
    this.history = new History(300, () => cb.onHistory());

    this.tools = {
      pen: new PenTool(this, 'pen'),
      highlighter: new PenTool(this, 'highlighter'),
      eraser: new EraserTool(this),
      select: new SelectTool(this),
      text: new TextTool(this),
      shape: new ShapeTool(this),
      hand: new HandTool(this),
      laser: new LaserTool(this),
      eyedropper: new EyedropperTool(this),
    };
    this.textEditor = new TextEditor(this, this.layer);
    this.input = new InputController(this, this.overlay);
    this.ensurePages();
    this.relayout();

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(this.stage);
    this.resize();
    this.fitWidth();
    const startId = notebook.lastPageId && this.slotById.has(notebook.lastPageId) ? notebook.lastPageId : this.slots[0]?.id;
    if (startId) this.scrollToPage(startId, false);
    this.updateCurrent();
  }

  /* ================================================================== */
  /* Layout das páginas                                                  */
  /* ================================================================== */

  get pageSize(): PageSize {
    return this.notebook.pageSize;
  }

  get tool(): Tool {
    return this.tools[this.toolId];
  }

  get order(): ID[] {
    return this.slots.map((s) => s.id);
  }

  get currentPageId(): ID {
    return this.slots[clamp(this.currentIndex, 0, this.slots.length - 1)]?.id ?? '';
  }

  /** Garante consistência: toda página referenciada existe e todo caderno tem ≥ 1 página. */
  private ensurePages(): void {
    let sections = this.notebook.sections.map((s) => ({ ...s, pageIds: s.pageIds.filter((id) => this.pages.has(id)) }));
    if (sections.length === 0) sections = [{ id: uid(), title: 'Geral', color: SECTION_COLORS[4], pageIds: [] }];
    const total = sections.reduce((n, s) => n + s.pageIds.length, 0);
    if (total === 0) {
      const page = this.newPage(this.notebook.defaultBackground);
      this.pages.set(page.id, page);
      this.dirtyPages.add(page.id);
      sections[0] = { ...sections[0], pageIds: [page.id] };
      this.notebookDirty = true;
    }
    this.notebook = { ...this.notebook, sections };
  }

  /** Rótulos de seção só aparecem quando há mais de uma seção com páginas. */
  private hasSectionLabels(): boolean {
    return this.notebook.sections.filter((s) => s.pageIds.length).length > 1;
  }

  relayout(): void {
    const multi = this.hasSectionLabels();
    const slots: Slot[] = [];
    let y = 0;
    this.notebook.sections.forEach((sec, si) => {
      sec.pageIds.forEach((id, k) => {
        if (!this.pages.has(id)) return;
        if (multi && k === 0) y += SECTION_HEADER;
        slots.push({ id, index: slots.length, y, section: si, sectionStart: k === 0 });
        y += this.pageSize.h + PAGE_GAP;
      });
    });
    this.slots = slots;
    this.slotById = new Map(slots.map((s) => [s.id, s]));
    this.docHeight = Math.max(0, y - PAGE_GAP);
  }

  slotOf(id: ID): Slot | undefined {
    return this.slotById.get(id);
  }

  pageAtDoc(doc: Vec): { pageId: ID; local: Vec; pageY: number } | null {
    if (doc.x < 0 || doc.x > this.pageSize.w) return null;
    for (const s of this.slots) {
      if (doc.y >= s.y && doc.y <= s.y + this.pageSize.h) return { pageId: s.id, local: { x: doc.x, y: doc.y - s.y }, pageY: s.y };
    }
    return null;
  }

  pageToScreen(pageId: ID, p: Vec): Vec {
    const s = this.slotById.get(pageId);
    return this.camera.toScreen({ x: p.x, y: p.y + (s?.y ?? 0) });
  }

  screenToPage(pageId: ID, sp: Vec): Vec {
    const d = this.camera.toDoc(sp);
    return { x: d.x, y: d.y - (this.slotById.get(pageId)?.y ?? 0) };
  }

  /** Configura ctx para desenhar em unidades da página (px de dispositivo). */
  applyPageTransform(ctx: CanvasRenderingContext2D, pageId: ID): void {
    const s = this.slotById.get(pageId);
    const z = this.camera.zoom * this.dpr;
    ctx.setTransform(z, 0, 0, z, this.camera.x * this.dpr, (this.camera.y + (s?.y ?? 0) * this.camera.zoom) * this.dpr);
  }

  /** Parte visível da página, em coordenadas da página. */
  visibleRect(pageId: ID): Rect {
    const s = this.slotById.get(pageId);
    const z = this.camera.zoom;
    const x0 = Math.max(0, -this.camera.x / z);
    const y0 = Math.max(0, (-this.camera.y) / z - (s?.y ?? 0));
    const x1 = Math.min(this.pageSize.w, (this.viewW - this.camera.x) / z);
    const y1 = Math.min(this.pageSize.h, (this.viewH - this.camera.y) / z - (s?.y ?? 0));
    if (x1 <= x0 || y1 <= y0) return { x: 0, y: 0, w: this.pageSize.w, h: this.pageSize.h };
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  isDarkPaper(pageId: ID): boolean {
    const p = this.pages.get(pageId);
    return p ? isDark(p.background.paperColor) : false;
  }

  /* ================================================================== */
  /* Câmera                                                              */
  /* ================================================================== */

  resize(): void {
    if (this.destroyed) return;
    const r = this.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    if (w === this.viewW && h === this.viewH && dpr === this.dpr) return;
    const first = this.viewW === 0;
    const centerDoc = this.camera.toDoc({ x: this.viewW / 2, y: this.viewH / 2 });
    // estava em "ajustar à largura"? então continua ajustado (ex.: abrir o painel de páginas, girar o tablet)
    const wasFit = !first && Math.abs(this.camera.zoom / this.fitZoom() - 1) < 0.02;
    this.viewW = w;
    this.viewH = h;
    this.dpr = dpr;
    for (const c of [this.main, this.overlay]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = w + 'px';
      c.style.height = h + 'px';
    }
    this.input.updateRect();
    if (!first) {
      // mantém o mesmo ponto do documento no centro (ex.: girar o tablet)
      const fit = this.fitZoom();
      if (wasFit || this.camera.zoom < fit * 0.999 || Math.abs(this.camera.zoom - fit) < 0.02) this.camera.zoom = fit;
      this.camera.x = w / 2 - centerDoc.x * this.camera.zoom;
      this.camera.y = h / 2 - centerDoc.y * this.camera.zoom;
    }
    this.afterCamera();
  }

  fitZoom(): number {
    const pad = this.viewW < 600 ? 8 : 24;
    return clamp((this.viewW - pad * 2) / this.pageSize.w, 0.15, this.viewW < 600 ? 2 : 1.25);
  }

  get minZoom(): number {
    return Math.max(0.08, this.fitZoom() * 0.3);
  }

  readonly maxZoom = 8;

  fitWidth(): void {
    const center = this.camera.toDoc({ x: this.viewW / 2, y: this.viewH / 2 });
    this.camera.zoom = this.fitZoom();
    this.camera.x = (this.viewW - this.pageSize.w * this.camera.zoom) / 2;
    this.camera.y = this.viewH / 2 - center.y * this.camera.zoom;
    this.afterCamera();
  }

  clampCamera(): void {
    const z = this.camera.zoom;
    const docW = this.pageSize.w * z;
    const docH = this.docHeight * z;
    if (docW + VIEW_PAD * 2 <= this.viewW) this.camera.x = (this.viewW - docW) / 2;
    else this.camera.x = clamp(this.camera.x, this.viewW - docW - VIEW_PAD, VIEW_PAD);
    const extraBottom = 110; // espaço para o botão "Nova página"
    const minY = Math.min(VIEW_PAD, this.viewH - docH - VIEW_PAD - extraBottom);
    this.camera.y = clamp(this.camera.y, minY, VIEW_PAD + 40);
  }

  panBy(dx: number, dy: number): void {
    this.camera.x += dx;
    this.camera.y += dy;
    this.afterCamera();
  }

  zoomAt(screen: Vec, zoom: number): void {
    this.camera.zoomAt(screen, clamp(zoom, this.minZoom, this.maxZoom));
    this.afterCamera();
  }

  zoomBy(factor: number): void {
    this.animateZoom(clamp(this.camera.zoom * factor, this.minZoom, this.maxZoom));
  }

  setZoom(zoom: number): void {
    this.animateZoom(clamp(zoom, this.minZoom, this.maxZoom));
  }

  private animateZoom(target: number): void {
    const c = { x: this.viewW / 2, y: this.viewH / 2 };
    const d = this.camera.toDoc(c);
    this.animateCamera({ zoom: target, x: c.x - d.x * target, y: c.y - d.y * target });
  }

  /** Coloca o topo da página no topo da tela. */
  scrollToPage(id: ID, animate = true): void {
    const s = this.slotById.get(id);
    if (!s) return;
    // Na 1ª página de uma seção, deixa à vista o rótulo da seção desenhado acima dela.
    const head = s.sectionStart && this.hasSectionLabels() ? SECTION_HEADER * this.camera.zoom : 0;
    const target = { zoom: this.camera.zoom, x: this.camera.x, y: VIEW_PAD + 8 + head - s.y * this.camera.zoom };
    if (animate) this.animateCamera(target);
    else {
      Object.assign(this.camera, target);
      this.afterCamera();
    }
  }

  /** Garante que a página esteja visível (usado após desfazer em outra página). */
  revealPage(id: ID): void {
    const s = this.slotById.get(id);
    if (!s) return;
    const top = this.camera.y + s.y * this.camera.zoom;
    const bottom = top + this.pageSize.h * this.camera.zoom;
    if (bottom < 40 || top > this.viewH - 40) this.scrollToPage(id);
  }

  animateCamera(target: { zoom: number; x: number; y: number }, ms = 260): void {
    cancelAnimationFrame(this.animRaf);
    const from = { zoom: this.camera.zoom, x: this.camera.x, y: this.camera.y };
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) ms = 0;
    const t0 = performance.now();
    this.beginViewGesture();
    const step = (now: number) => {
      const t = ms ? Math.min(1, (now - t0) / ms) : 1;
      const e = 1 - (1 - t) ** 3;
      this.camera.zoom = from.zoom + (target.zoom - from.zoom) * e;
      this.camera.x = from.x + (target.x - from.x) * e;
      this.camera.y = from.y + (target.y - from.y) * e;
      this.afterCamera();
      if (t < 1) this.animRaf = requestAnimationFrame(step);
      else this.endViewGesture();
    };
    this.animRaf = requestAnimationFrame(step);
  }

  afterCamera(): void {
    this.clampCamera();
    this.updateCurrent();
    this.textEditor.position();
    this.requestRender();
    this.cb.onCamera();
  }

  private updateCurrent(): void {
    if (!this.slots.length) return;
    const cy = this.camera.toDoc({ x: 0, y: this.viewH * 0.4 }).y;
    let best = 0;
    let bestD = Infinity;
    for (const s of this.slots) {
      const d = cy < s.y ? s.y - cy : cy > s.y + this.pageSize.h ? cy - s.y - this.pageSize.h : 0;
      if (d < bestD) {
        bestD = d;
        best = s.index;
      }
    }
    if (best !== this.currentIndex || !this.notebook.lastPageId) {
      this.currentIndex = best;
      const id = this.slots[best].id;
      if (this.notebook.lastPageId !== id) {
        this.notebook = { ...this.notebook, lastPageId: id };
        this.notebookDirty = true;
        this.scheduleSave(false);
      }
    }
    this.cb.onPage(this.currentIndex, this.slots.length, this.currentPageId);
  }

  /** Gestos de navegação: em páginas pesadas usamos um "snapshot" para manter 60fps. */
  beginViewGesture(): void {
    this.viewGestures++;
    if (this.viewGestures === 1 && this.lastRenderCost > 14 && !this.snapshot) {
      const c = document.createElement('canvas');
      c.width = this.main.width;
      c.height = this.main.height;
      c.getContext('2d')!.drawImage(this.main, 0, 0);
      this.snapshot = { canvas: c, zoom: this.camera.zoom, x: this.camera.x, y: this.camera.y };
    }
  }

  endViewGesture(): void {
    this.viewGestures = Math.max(0, this.viewGestures - 1);
    if (this.viewGestures === 0 && this.snapshot) {
      this.snapshot = null;
      this.requestRender(true, true);
    }
  }

  /** Rolagem/zoom por roda do mouse ou trackpad (encerra o gesto após 160ms parado). */
  wheelGesture(): void {
    if (!this.wheelTimer) this.beginViewGesture();
    clearTimeout(this.wheelTimer);
    this.wheelTimer = window.setTimeout(() => {
      this.wheelTimer = 0;
      this.endViewGesture();
    }, 160);
  }

  /* ================================================================== */
  /* Renderização                                                        */
  /* ================================================================== */

  requestRender(main = true, overlay = true): void {
    if (this.destroyed) return;
    this.needMain ||= main;
    this.needOverlay ||= overlay;
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }

  requestOverlay(): void {
    this.requestRender(false, true);
  }

  private frame = (): void => {
    this.raf = 0;
    if (this.needMain) {
      this.needMain = false;
      this.renderMain();
    }
    if (this.needOverlay) {
      this.needOverlay = false;
      this.renderOverlay();
    }
  };

  private renderMain(): void {
    const ctx = this.mctx;
    const dpr = this.dpr;
    const t0 = performance.now();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.deskColor;
    ctx.fillRect(0, 0, this.main.width, this.main.height);

    if (this.snapshot) {
      const s = this.snapshot;
      const k = this.camera.zoom / s.zoom;
      ctx.setTransform(k, 0, 0, k, (this.camera.x - s.x * k) * dpr, (this.camera.y - s.y * k) * dpr);
      ctx.drawImage(s.canvas, 0, 0);
      return;
    }

    const z = this.camera.zoom;
    const { w: pw, h: ph } = this.pageSize;
    this.images.nextFrame();
    const sectionsMulti = this.hasSectionLabels();
    for (const slot of this.slots) {
      const sx = this.camera.x;
      const sy = this.camera.y + slot.y * z;
      if (sectionsMulti && slot.sectionStart) this.drawSectionLabel(ctx, slot, sx, sy);
      if (sy > this.viewH + 4 || sy + ph * z < -4) continue;
      const page = this.pages.get(slot.id);
      if (!page) continue;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.save();
      ctx.shadowColor = 'rgba(15, 20, 35, 0.22)';
      ctx.shadowBlur = 12 * dpr;
      ctx.shadowOffsetY = 2 * dpr;
      ctx.fillStyle = page.background.paperColor;
      ctx.fillRect(sx, sy, pw * z, ph * z);
      ctx.restore();

      ctx.save();
      ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * sx, dpr * sy);
      ctx.beginPath();
      ctx.rect(0, 0, pw, ph);
      ctx.clip();
      this.renderer.drawPage(ctx, page, this.pageSize, {
        scale: dpr * z,
        view: { x: -sx / z, y: -sy / z, w: this.viewW / z, h: this.viewH / z },
        hidden: this.hidden,
      });
      ctx.restore();
    }
    this.lastRenderCost = performance.now() - t0;
  }

  private drawSectionLabel(ctx: CanvasRenderingContext2D, slot: Slot, sx: number, sy: number): void {
    const sec = this.notebook.sections[slot.section];
    if (!sec) return;
    const z = this.camera.zoom;
    const band = (SECTION_HEADER + PAGE_GAP) * z;
    const cy = sy - band / 2 + (PAGE_GAP * z) / 2 - 2;
    if (cy < -40 || cy > this.viewH + 40) return;
    const font = clamp(15 * Math.sqrt(z), 11, 16);
    const hgt = Math.min(font * 1.9, band * 0.8);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.font = `600 ${font}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    const text = sec.title || 'Seção';
    const tw = ctx.measureText(text).width;
    const w = tw + font * 2.4;
    const x = sx;
    const y = cy - hgt / 2;
    ctx.fillStyle = sec.color;
    ctx.beginPath();
    ctx.roundRect?.(x, y, w, hgt, hgt / 2);
    if (!ctx.roundRect) ctx.rect(x, y, w, hgt);
    ctx.fill();
    ctx.fillStyle = isDark(sec.color) ? '#ffffff' : '#14161c';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + font * 1.2, cy + 0.5);
  }

  private renderOverlay(): void {
    const ctx = this.octx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    (this.overrideTool ?? this.tool).drawOverlay(ctx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Caminho rápido: novos elementos no topo da pilha são desenhados sem redesenhar tudo. */
  private appendToMain(pageId: ID, els: readonly PageElement[]): void {
    if (this.needMain || this.snapshot || this.raf) {
      this.requestRender(true, true);
      return;
    }
    const s = this.slotById.get(pageId);
    const page = this.pages.get(pageId);
    if (!s || !page) return;
    const ctx = this.mctx;
    ctx.save();
    this.applyPageTransform(ctx, pageId);
    ctx.beginPath();
    ctx.rect(0, 0, this.pageSize.w, this.pageSize.h);
    ctx.clip();
    const o = { scale: this.dpr * this.camera.zoom, darkPaper: isDark(page.background.paperColor) };
    for (const el of els) this.renderer.drawElement(ctx, el, o);
    ctx.restore();
    this.requestOverlay();
  }

  /* ================================================================== */
  /* Modelo e histórico                                                  */
  /* ================================================================== */

  getPage(id: ID): Page | undefined {
    return this.pages.get(id);
  }

  private newPage(bg: PageBackground): Page {
    return { id: uid(), notebookId: this.notebook.id, background: bg, elements: [], updatedAt: Date.now() };
  }

  /**
   * Substitui uma página registrando no histórico. `before` permite informar o estado original
   * quando houve pré-visualização transitória (ex.: borracha).
   */
  commitPage(pageId: ID, next: Page, label: string, opts: { before?: Page; fast?: readonly PageElement[] } = {}): void {
    const prev = opts.before ?? this.pages.get(pageId);
    if (!prev) return;
    this.pages.set(pageId, next);
    this.markDirty(pageId);
    const restore = (p: Page) => {
      this.pages.set(p.id, p);
      this.markDirty(p.id);
      this.clearSelection();
      this.requestRender();
      this.revealPage(p.id);
    };
    this.history.push({ label, undo: () => restore(prev), redo: () => restore(next) });
    if (opts.fast && !opts.before) this.appendToMain(pageId, opts.fast);
    else this.requestRender();
  }

  /** Altera a página sem histórico (pré-visualização durante um gesto). */
  setTransient(page: Page): void {
    this.pages.set(page.id, page);
    this.requestRender(true, false);
  }

  addElements(pageId: ID, els: readonly PageElement[], label = 'Adicionar'): void {
    const p = this.pages.get(pageId);
    if (!p || !els.length) return;
    this.commitPage(pageId, { ...p, elements: [...p.elements, ...els] }, label, { fast: els });
  }

  updateElements(pageId: ID, changed: ReadonlyMap<ID, PageElement>, label = 'Editar'): void {
    const p = this.pages.get(pageId);
    if (!p || !changed.size) return;
    this.commitPage(pageId, { ...p, elements: p.elements.map((e) => changed.get(e.id) ?? e) }, label);
  }

  removeElements(pageId: ID, ids: ReadonlySet<ID>, label = 'Apagar'): void {
    const p = this.pages.get(pageId);
    if (!p || !ids.size) return;
    this.commitPage(pageId, { ...p, elements: p.elements.filter((e) => !ids.has(e.id)) }, label);
  }

  undo(): void {
    if (this.textEditor.active) this.textEditor.commit();
    this.tool.cancel();
    const c = this.history.undo();
    if (!c) this.cb.toast('Nada para desfazer');
  }

  redo(): void {
    this.tool.cancel();
    const c = this.history.redo();
    if (!c) this.cb.toast('Nada para refazer');
  }

  /* ================================================================== */
  /* Persistência                                                        */
  /* ================================================================== */

  private markDirty(pageId: ID): void {
    this.dirtyPages.add(pageId);
    this.deletedPages.delete(pageId);
    this.scheduleSave();
  }

  private scheduleSave(notify = true): void {
    clearTimeout(this.saveTimer);
    if (notify) this.cb.onSave('saving');
    this.saveTimer = window.setTimeout(() => void this.flush(), 700);
  }

  async flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    const now = Date.now();
    const pages = [...this.dirtyPages].map((id) => this.pages.get(id)).filter((p): p is Page => !!p).map((p) => ({ ...p, updatedAt: now }));
    const deleted = [...this.deletedPages].filter((id) => !this.pages.has(id));
    const nbDirty = this.notebookDirty;
    const contentChanged = pages.length > 0 || deleted.length > 0;
    if (!contentChanged && !nbDirty) return;
    this.dirtyPages.clear();
    this.deletedPages.clear();
    this.notebookDirty = false;
    try {
      if (pages.length) await this.repo.putPages(pages);
      if (deleted.length) await this.repo.deletePages(deleted);
      if (contentChanged) this.notebook = { ...this.notebook, updatedAt: now };
      await this.repo.putNotebook(this.notebook);
      this.cb.onSave('saved');
    } catch (e) {
      console.error(e);
      for (const p of pages) this.dirtyPages.add(p.id);
      for (const id of deleted) this.deletedPages.add(id);
      this.notebookDirty = true;
      this.cb.onSave('error');
    }
  }

  /* ================================================================== */
  /* Estrutura: páginas e seções                                         */
  /* ================================================================== */

  private commitStructure(nbAfter: Notebook, added: readonly Page[], removed: readonly Page[], label: string, focus?: ID): void {
    const nbBefore = this.notebook;
    const apply = (nb: Notebook, add: readonly Page[], rem: readonly Page[]) => {
      if (this.textEditor.active) this.textEditor.commit();
      this.clearSelection();
      this.notebook = { ...nb, lastPageId: this.notebook.lastPageId };
      for (const p of add) {
        this.pages.set(p.id, p);
        this.markDirty(p.id);
      }
      for (const p of rem) {
        this.pages.delete(p.id);
        this.dirtyPages.delete(p.id);
        this.deletedPages.add(p.id);
      }
      this.notebookDirty = true;
      this.relayout();
      this.scheduleSave();
      this.afterCamera();
      this.cb.onStructure();
    };
    const cmd: Command = {
      label,
      redo: () => apply(nbAfter, added, removed),
      undo: () => apply(nbBefore, removed, added),
    };
    cmd.redo();
    this.history.push(cmd);
    if (focus) this.scrollToPage(focus);
  }

  sectionOfPage(pageId: ID): number {
    return this.notebook.sections.findIndex((s) => s.pageIds.includes(pageId));
  }

  addPage(afterId: ID | null = this.currentPageId, sectionId?: ID, background?: PageBackground): ID {
    const sections = this.notebook.sections.map((s) => ({ ...s, pageIds: [...s.pageIds] }));
    let si = sectionId ? sections.findIndex((s) => s.id === sectionId) : afterId ? this.sectionOfPage(afterId) : sections.length - 1;
    if (si < 0) si = sections.length - 1;
    const ref = afterId ? this.pages.get(afterId) : undefined;
    const bg = background ?? (ref ? { ...ref.background } : this.notebook.defaultBackground);
    const page = this.newPage(bg);
    const list = sections[si].pageIds;
    const idx = afterId && !sectionId ? list.indexOf(afterId) : -1;
    if (idx >= 0) list.splice(idx + 1, 0, page.id);
    else list.push(page.id);
    this.commitStructure({ ...this.notebook, sections }, [page], [], 'Nova página', page.id);
    return page.id;
  }

  duplicatePage(id: ID): void {
    const src = this.pages.get(id);
    if (!src) return;
    const copy: Page = { ...this.newPage(src.background), elements: cloneElements(src.elements) };
    const sections = this.notebook.sections.map((s) => {
      const i = s.pageIds.indexOf(id);
      if (i < 0) return s;
      const ids = [...s.pageIds];
      ids.splice(i + 1, 0, copy.id);
      return { ...s, pageIds: ids };
    });
    this.commitStructure({ ...this.notebook, sections }, [copy], [], 'Duplicar página', copy.id);
  }

  deletePage(id: ID): boolean {
    if (this.slots.length <= 1) {
      this.cb.toast('O caderno precisa ter pelo menos uma página.');
      return false;
    }
    const page = this.pages.get(id);
    if (!page) return false;
    const sections = this.notebook.sections.map((s) => ({ ...s, pageIds: s.pageIds.filter((x) => x !== id) }));
    this.commitStructure({ ...this.notebook, sections }, [], [page], 'Excluir página');
    return true;
  }

  movePage(id: ID, toSectionId: ID, toIndex: number): void {
    const sections = this.notebook.sections.map((s) => ({ ...s, pageIds: s.pageIds.filter((x) => x !== id) }));
    const target = sections.find((s) => s.id === toSectionId);
    if (!target) return;
    const list = [...target.pageIds];
    list.splice(clamp(toIndex, 0, list.length), 0, id);
    const next = sections.map((s) => (s.id === toSectionId ? { ...s, pageIds: list } : s));
    this.commitStructure({ ...this.notebook, sections: next }, [], [], 'Mover página');
  }

  /** Move a página uma posição para cima/baixo na ordem global (atravessando seções). */
  shiftPage(id: ID, delta: -1 | 1): void {
    const si = this.sectionOfPage(id);
    if (si < 0) return;
    const sec = this.notebook.sections[si];
    const i = sec.pageIds.indexOf(id);
    const j = i + delta;
    if (j >= 0 && j < sec.pageIds.length) return this.movePage(id, sec.id, j);
    const ns = this.notebook.sections[si + delta];
    if (!ns) return;
    this.movePage(id, ns.id, delta < 0 ? ns.pageIds.length : 0);
  }

  toggleBookmark(id: ID): void {
    const p = this.pages.get(id);
    if (!p) return;
    this.pages.set(id, { ...p, bookmarked: !p.bookmarked });
    this.markDirty(id);
    this.cb.onStructure();
  }

  setBackground(pageIds: readonly ID[], bg: PageBackground, alsoDefault: boolean): void {
    const pages = pageIds.map((id) => this.pages.get(id)).filter((p): p is Page => !!p);
    const before = pages;
    const after = pages.map((p) => ({ ...p, background: bg }));
    const nbBefore = this.notebook;
    const nbAfter = alsoDefault ? { ...this.notebook, defaultBackground: bg } : this.notebook;
    const apply = (list: Page[], nb: Notebook) => {
      for (const p of list) {
        this.pages.set(p.id, p);
        this.markDirty(p.id);
      }
      if (nb !== this.notebook) {
        this.notebook = { ...nb, lastPageId: this.notebook.lastPageId };
        this.notebookDirty = true;
      }
      this.requestRender();
      this.cb.onStructure();
    };
    apply(after, nbAfter);
    this.history.push({ label: 'Mudar papel', undo: () => apply(before, nbBefore), redo: () => apply(after, nbAfter) });
  }

  addSection(title: string, color: string): void {
    const page = this.newPage(this.notebook.defaultBackground);
    const sec: Section = { id: uid(), title, color, pageIds: [page.id] };
    this.commitStructure({ ...this.notebook, sections: [...this.notebook.sections, sec] }, [page], [], 'Nova seção', page.id);
  }

  updateSection(id: ID, patch: Partial<Pick<Section, 'title' | 'color'>>): void {
    const sections = this.notebook.sections.map((s) => (s.id === id ? { ...s, ...patch } : s));
    this.commitStructure({ ...this.notebook, sections }, [], [], 'Editar seção');
  }

  moveSection(id: ID, delta: -1 | 1): void {
    const list = [...this.notebook.sections];
    const i = list.findIndex((s) => s.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this.commitStructure({ ...this.notebook, sections: list }, [], [], 'Mover seção');
  }

  /** Exclui a seção. keepPages = true junta as páginas na seção anterior (ou seguinte). */
  deleteSection(id: ID, keepPages: boolean): void {
    const i = this.notebook.sections.findIndex((s) => s.id === id);
    if (i < 0) return;
    const sec = this.notebook.sections[i];
    let sections = this.notebook.sections.filter((s) => s.id !== id);
    let removed: Page[] = [];
    if (keepPages && sections.length) {
      const ti = Math.max(0, i - 1);
      sections = sections.map((s, k) => (k === ti ? { ...s, pageIds: [...s.pageIds, ...sec.pageIds] } : s));
    } else {
      removed = sec.pageIds.map((pid) => this.pages.get(pid)).filter((p): p is Page => !!p);
    }
    const remaining = sections.reduce((n, s) => n + s.pageIds.length, 0);
    const added: Page[] = [];
    if (sections.length === 0 || remaining === 0) {
      const page = this.newPage(this.notebook.defaultBackground);
      added.push(page);
      if (sections.length === 0) sections = [{ id: uid(), title: 'Geral', color: SECTION_COLORS[4], pageIds: [page.id] }];
      else sections = sections.map((s, k) => (k === 0 ? { ...s, pageIds: [page.id] } : s));
    }
    this.commitStructure({ ...this.notebook, sections }, added, removed, 'Excluir seção');
  }

  updateNotebookMeta(patch: Partial<Pick<Notebook, 'title' | 'cover' | 'folderId' | 'favorite'>>): void {
    this.notebook = { ...this.notebook, ...patch };
    this.notebookDirty = true;
    this.scheduleSave();
    this.cb.onStructure();
  }

  /* ================================================================== */
  /* Ferramentas                                                         */
  /* ================================================================== */

  setTool(id: ToolId): void {
    if (id === this.toolId) return;
    if (this.textEditor.active) this.textEditor.commit();
    this.input.cancelGesture();
    this.tool.cancel();
    this.tool.deactivate();
    if (id !== 'select') this.clearSelection();
    if (id === 'eyedropper' || (this.toolId !== 'eyedropper' && this.toolId !== 'hand')) this.prevToolId = this.toolId;
    this.toolId = id;
    this.overlay.style.cursor = this.tool.cursor;
    this.tool.activate();
    this.requestOverlay();
    this.cb.onTool(id);
  }

  /* ================================================================== */
  /* Seleção                                                             */
  /* ================================================================== */

  select(pageId: ID, ids: Iterable<ID>): void {
    const set = new Set(ids);
    this.selection = set.size ? { pageId, ids: set } : null;
    this.requestOverlay();
    this.cb.onSelection();
  }

  clearSelection(): void {
    if (!this.selection) return;
    this.selection = null;
    this.requestOverlay();
    this.cb.onSelection();
  }

  selectedElements(): PageElement[] {
    const sel = this.selection;
    if (!sel) return [];
    return this.pages.get(sel.pageId)?.elements.filter((e) => sel.ids.has(e.id)) ?? [];
  }

  /** Retângulo da seleção na tela (para posicionar a barra flutuante). */
  selectionScreenRect(): Rect | null {
    const sel = this.selection;
    const els = this.selectedElements();
    const b = elementsBounds(els);
    if (!sel || !b) return null;
    const a = this.pageToScreen(sel.pageId, { x: b.x, y: b.y });
    const c = this.pageToScreen(sel.pageId, { x: b.x + b.w, y: b.y + b.h });
    return { x: a.x, y: a.y, w: c.x - a.x, h: c.y - a.y };
  }

  deleteSelection(): void {
    const sel = this.selection;
    if (!sel) return;
    this.clearSelection();
    this.removeElements(sel.pageId, sel.ids, 'Excluir seleção');
  }

  duplicateSelection(): void {
    const sel = this.selection;
    if (!sel) return;
    const copies = cloneElements(this.selectedElements(), 24, 24);
    this.addElements(sel.pageId, copies, 'Duplicar');
    this.select(sel.pageId, copies.map((c) => c.id));
  }

  copySelection(): boolean {
    const els = this.selectedElements();
    if (!els.length) return false;
    Editor.clipboard = els;
    return true;
  }

  cutSelection(): void {
    if (this.copySelection()) this.deleteSelection();
  }

  /** Cola os elementos copiados no centro da área visível da página atual. */
  paste(): boolean {
    const clip = Editor.clipboard;
    if (!clip?.length) return false;
    const target = this.insertionTarget();
    const b = elementsBounds(clip)!;
    const dx = target.center.x - (b.x + b.w / 2);
    const dy = target.center.y - (b.y + b.h / 2);
    const copies = cloneElements(clip, dx, dy);
    this.addElements(target.pageId, copies, 'Colar');
    this.setTool('select');
    this.select(target.pageId, copies.map((c) => c.id));
    return true;
  }

  recolorSelection(color: string): void {
    const sel = this.selection;
    if (!sel) return;
    const map = new Map<ID, PageElement>();
    for (const el of this.selectedElements()) {
      const r = recolorElement(el, color);
      if (r !== el) map.set(el.id, r);
    }
    this.updateElements(sel.pageId, map, 'Mudar cor');
  }

  reorderSelection(where: 'front' | 'back'): void {
    const sel = this.selection;
    const p = sel && this.pages.get(sel.pageId);
    if (!sel || !p) return;
    const picked = p.elements.filter((e) => sel.ids.has(e.id));
    const rest = p.elements.filter((e) => !sel.ids.has(e.id));
    const elements = where === 'front' ? [...rest, ...picked] : [...picked, ...rest];
    this.commitPage(sel.pageId, { ...p, elements }, where === 'front' ? 'Trazer para frente' : 'Enviar para trás');
  }

  /** Alinhar/distribuir elementos selecionados (organização da página). */
  alignSelection(kind: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom' | 'distH' | 'distV'): void {
    const sel = this.selection;
    const els = this.selectedElements();
    if (!sel || els.length < 2) return;
    const all = elementsBounds(els)!;
    const map = new Map<ID, PageElement>();
    const bounds = els.map((el) => ({ el, b: elementsBounds([el])! }));
    if (kind === 'distH' || kind === 'distV') {
      const horiz = kind === 'distH';
      bounds.sort((a, b) => (horiz ? a.b.x - b.b.x : a.b.y - b.b.y));
      const total = bounds.reduce((n, x) => n + (horiz ? x.b.w : x.b.h), 0);
      const gap = ((horiz ? all.w : all.h) - total) / (bounds.length - 1);
      let cursor = horiz ? all.x : all.y;
      for (const { el, b } of bounds) {
        const d = cursor - (horiz ? b.x : b.y);
        map.set(el.id, translateElement(el, horiz ? d : 0, horiz ? 0 : d));
        cursor += (horiz ? b.w : b.h) + gap;
      }
    } else {
      for (const { el, b } of bounds) {
        let dx = 0;
        let dy = 0;
        if (kind === 'left') dx = all.x - b.x;
        if (kind === 'right') dx = all.x + all.w - (b.x + b.w);
        if (kind === 'centerX') dx = all.x + all.w / 2 - (b.x + b.w / 2);
        if (kind === 'top') dy = all.y - b.y;
        if (kind === 'bottom') dy = all.y + all.h - (b.y + b.h);
        if (kind === 'centerY') dy = all.y + all.h / 2 - (b.y + b.h / 2);
        if (dx || dy) map.set(el.id, translateElement(el, dx, dy));
      }
    }
    this.updateElements(sel.pageId, map, 'Alinhar');
  }

  rotateSelection(angle: number): void {
    const sel = this.selection;
    const els = this.selectedElements();
    const b = elementsBounds(els);
    if (!sel || !b) return;
    const c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const m = matAround(c, matRotate(angle));
    this.updateElements(sel.pageId, new Map(els.map((el) => [el.id, transformElement(el, m, 1, angle)])), 'Girar');
  }

  flipSelectedImage(): void {
    const els = this.selectedElements();
    const sel = this.selection;
    if (!sel) return;
    const map = new Map<ID, PageElement>();
    for (const el of els) if (el.type === 'image') map.set(el.id, { ...el, flipX: !el.flipX });
    this.updateElements(sel.pageId, map, 'Espelhar');
  }

  selectAll(): void {
    const id = this.currentPageId;
    const p = this.pages.get(id);
    if (!p?.elements.length) return;
    this.setTool('select');
    this.select(id, p.elements.map((e) => e.id));
  }

  editText(pageId: ID, el: TextEl): void {
    this.clearSelection();
    this.textEditor.open(pageId, el, false);
  }

  /** Renderiza a seleção em um canvas transparente (para virar sticker). */
  rasterizeSelection(maxSide = 1024): HTMLCanvasElement | null {
    const sel = this.selection;
    const els = this.selectedElements();
    const b = elementsBounds(els);
    if (!sel || !b || b.w < 1 || b.h < 1) return null;
    const pad = 6;
    const s = Math.min(4, maxSide / Math.max(b.w + pad * 2, b.h + pad * 2));
    const c = document.createElement('canvas');
    c.width = Math.ceil((b.w + pad * 2) * s);
    c.height = Math.ceil((b.h + pad * 2) * s);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(s, 0, 0, s, (pad - b.x) * s, (pad - b.y) * s);
    const o = { scale: s, darkPaper: this.isDarkPaper(sel.pageId) };
    for (const el of els) this.renderer.drawElement(ctx, el, o);
    return c;
  }

  /* ================================================================== */
  /* Inserção                                                            */
  /* ================================================================== */

  /** Página atual + centro da área visível dela (onde inserir imagens, stickers e colagens). */
  insertionTarget(): { pageId: ID; center: Vec; maxW: number; maxH: number } {
    const pageId = this.currentPageId;
    const v = this.visibleRect(pageId);
    return { pageId, center: { x: v.x + v.w / 2, y: v.y + v.h / 2 }, maxW: Math.min(v.w, this.pageSize.w) * 0.7, maxH: Math.min(v.h, this.pageSize.h) * 0.7 };
  }

  insertImageAsset(asset: AssetRecord, opts: { sticker?: boolean; maxSide?: number; at?: { pageId: ID; center: Vec } } = {}): ImageEl {
    const t = opts.at ? { ...this.insertionTarget(), ...opts.at } : this.insertionTarget();
    const limit = Math.min(opts.maxSide ?? Infinity, t.maxW, t.maxH);
    const s = Math.min(1, limit / asset.w, limit / asset.h);
    const w = Math.max(16, asset.w * s);
    const h = Math.max(16, asset.h * s);
    const el: ImageEl = {
      id: uid(),
      type: 'image',
      assetId: asset.id,
      x: t.center.x - w / 2,
      y: t.center.y - h / 2,
      w,
      h,
      rotation: opts.sticker ? (Math.random() - 0.5) * 0.12 : 0,
      sticker: opts.sticker || undefined,
    };
    this.addElements(t.pageId, [el], opts.sticker ? 'Sticker' : 'Imagem');
    this.setTool('select');
    this.select(t.pageId, [el.id]);
    return el;
  }

  insertText(text: string): void {
    const t = this.insertionTarget();
    const style = settings.get().text;
    const w = Math.min(420, this.pageSize.w - 48);
    const base: TextEl = { id: uid(), type: 'text', text, x: 0, y: 0, w, h: 0, rotation: 0, ...style };
    const layout = measureTextLayout(base);
    const el = { ...base, h: layout.height, x: clamp(t.center.x - w / 2, 12, this.pageSize.w - w - 12), y: t.center.y - layout.height / 2 };
    this.addElements(t.pageId, [el], 'Colar texto');
    this.setTool('select');
    this.select(t.pageId, [el.id]);
  }

  /** Setas do teclado: move a seleção (Shift = passo maior). */
  nudgeSelection(dx: number, dy: number): void {
    const sel = this.selection;
    if (!sel) return;
    const map = new Map(this.selectedElements().map((el) => [el.id, translateElement(el, dx, dy)] as const));
    this.updateElements(sel.pageId, map, 'Mover');
  }

  /** Aplica a cor capturada pelo conta-gotas à ferramenta usada antes dele. */
  applyPickedColor(color: string): void {
    const s = settings.get();
    switch (this.prevToolId) {
      case 'highlighter':
        settings.update({ highlighter: { ...s.highlighter, color } });
        break;
      case 'shape':
        settings.update({ shape: { ...s.shape, stroke: color } });
        break;
      case 'text':
        settings.update({ text: { ...s.text, color } });
        break;
      default:
        settings.update({ pen: { ...s.pen, color } });
    }
    settings.pushRecentColor(color);
    if (this.selection) this.recolorSelection(color);
    this.cb.toast('Cor capturada: ' + color.toUpperCase());
  }

  /* ================================================================== */
  /* Utilidades                                                          */
  /* ================================================================== */

  /** Conta-gotas: lê o pixel da camada principal. */
  pickColor(screen: Vec): string | null {
    try {
      const d = this.mctx.getImageData(Math.round(screen.x * this.dpr), Math.round(screen.y * this.dpr), 1, 1).data;
      return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    } catch {
      return null;
    }
  }

  /** Elementos de uma página que estão na área visível. */
  visibleElements(pageId: ID): PageElement[] {
    const p = this.pages.get(pageId);
    if (!p) return [];
    const v = this.visibleRect(pageId);
    return p.elements.filter((e) => rectsIntersect(elementsBounds([e])!, v));
  }

  centerOf(el: PageElement): Vec {
    if (el.type === 'stroke') {
      const b = elementsBounds([el])!;
      return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    }
    return boxCenter(el);
  }

  async destroy(): Promise<void> {
    if (this.textEditor.active) this.textEditor.commit();
    await this.flush();
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.animRaf);
    this.resizeObs.disconnect();
    this.input.destroy();
    this.stage.remove();
  }
}
