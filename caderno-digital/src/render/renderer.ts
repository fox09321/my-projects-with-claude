import type { ID, ImageEl, Page, PageElement, PageSize, Rect, ShapeEl, StrokeEl, TextEl, Vec } from '../core/types';
import { PEN_PRESETS, calligraphyPolygons, strokeCenterline, strokeOutline } from '../core/stroke';
import { boxCenter, rectsIntersect } from '../core/geometry';
import { elementBounds } from '../core/elements';
import { fontString, layoutText, type TextLayout } from '../core/text-layout';
import { arrowHeadPath, isLineShape, roundRectPath, shapePath } from '../core/shapes';
import { isDark, mix, parseColor } from '../core/color';
import { drawPaper } from './paper';
import type { ImageCache } from './image-cache';

export interface DrawOptions {
  /** px de dispositivo por unidade de página (zoom × devicePixelRatio) */
  scale: number;
  darkPaper: boolean;
}

/* ------------------------------------------------------------------ */
/* Caches por identidade (elementos imutáveis → WeakMap é seguro)       */
/* ------------------------------------------------------------------ */

const strokePaths = new WeakMap<StrokeEl, Path2D>();
const neonCores = new WeakMap<StrokeEl, Path2D>();
const shapePaths = new WeakMap<ShapeEl, Path2D>();
const textLayouts = new WeakMap<TextEl, { epoch: number; layout: TextLayout }>();
let fontEpoch = 0;

/** Chame quando fontes terminarem de carregar: invalida medições de texto. */
export function bumpFontEpoch(): void {
  fontEpoch++;
}

function addPolygon(path: Path2D, poly: readonly Vec[], smooth: boolean): void {
  const n = poly.length;
  if (n < 3) return;
  if (!smooth) {
    path.moveTo(poly[0].x, poly[0].y);
    for (let i = 1; i < n; i++) path.lineTo(poly[i].x, poly[i].y);
    path.closePath();
    return;
  }
  // curvas quadráticas pelos pontos médios: contorno suave mesmo com zoom alto
  const m0x = (poly[n - 1].x + poly[0].x) / 2;
  const m0y = (poly[n - 1].y + poly[0].y) / 2;
  path.moveTo(m0x, m0y);
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    path.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  path.closePath();
}

function addPolyline(path: Path2D, pts: readonly Vec[]): void {
  if (pts.length === 0) return;
  path.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) {
    path.lineTo(pts[0].x + 0.01, pts[0].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    path.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  const last = pts[pts.length - 1];
  path.lineTo(last.x, last.y);
}

export function buildStrokePath(el: StrokeEl, sizeOverride?: number): Path2D {
  const preset = PEN_PRESETS[el.kind];
  const path = new Path2D();
  const size = sizeOverride ?? el.size;
  if (preset.render === 'line') addPolyline(path, strokeCenterline(el.points));
  else if (preset.render === 'calligraphy') for (const poly of calligraphyPolygons(el.points, size, preset.thinning)) addPolygon(path, poly, false);
  else {
    const polys = strokeOutline(el.points, {
      size,
      thinning: preset.thinning,
      taperStart: !!el.taper && !el.cutStart,
      taperEnd: !!el.taper && !el.cutEnd,
    });
    for (const poly of polys) addPolygon(path, poly, true);
  }
  return path;
}

function strokePath(el: StrokeEl): Path2D {
  let p = strokePaths.get(el);
  if (!p) {
    p = buildStrokePath(el);
    strokePaths.set(el, p);
  }
  return p;
}

/* ------------------------------------------------------------------ */
/* Texturas (lápis / giz de cera)                                       */
/* ------------------------------------------------------------------ */

const noiseCanvases = new Map<string, HTMLCanvasElement>();

function noiseFor(kind: 'pencil' | 'crayon'): HTMLCanvasElement {
  let c = noiseCanvases.get(kind);
  if (c) return c;
  c = document.createElement('canvas');
  const size = 96;
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  // ruído determinístico (mesmo grão em todas as sessões/exportações)
  let seed = kind === 'pencil' ? 1234567 : 7654321;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < size * size; i++) {
    const r = rnd();
    let a: number;
    if (kind === 'pencil') a = 0.5 + r * 0.5;
    else a = r < 0.22 ? 0.05 : 0.7 + r * 0.3;
    img.data[i * 4 + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
  if (kind === 'crayon') {
    // borra levemente para formar "manchas"
    const c2 = document.createElement('canvas');
    c2.width = c2.height = size;
    const x2 = c2.getContext('2d')!;
    x2.filter = 'blur(0.6px)';
    x2.drawImage(c, 0, 0);
    c = c2;
  }
  noiseCanvases.set(kind, c);
  return c;
}

const tinted = new Map<string, HTMLCanvasElement>();

function texturePattern(ctx: CanvasRenderingContext2D, color: string, kind: 'pencil' | 'crayon'): CanvasPattern | string {
  const key = kind + color;
  let c = tinted.get(key);
  if (!c) {
    const noise = noiseFor(kind);
    c = document.createElement('canvas');
    c.width = noise.width;
    c.height = noise.height;
    const x = c.getContext('2d')!;
    x.drawImage(noise, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = color;
    x.fillRect(0, 0, c.width, c.height);
    if (tinted.size > 64) tinted.clear();
    tinted.set(key, c);
  }
  return ctx.createPattern(c, 'repeat') ?? color;
}

/* ------------------------------------------------------------------ */
/* Medição de texto                                                     */
/* ------------------------------------------------------------------ */

let measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
  return measureCtx;
}

export function measureTextLayout(el: Pick<TextEl, 'text' | 'w' | 'font' | 'bold' | 'italic' | 'fontSize' | 'color' | 'underline' | 'strike' | 'align' | 'background'>): TextLayout {
  const ctx = getMeasureCtx();
  ctx.font = fontString(el, el.fontSize);
  return layoutText(el.text, el, el.w, (t) => ctx.measureText(t).width);
}

export function textLayoutOf(el: TextEl): TextLayout {
  const c = textLayouts.get(el);
  if (c && c.epoch === fontEpoch) return c.layout;
  const layout = measureTextLayout(el);
  textLayouts.set(el, { epoch: fontEpoch, layout });
  return layout;
}

function fontMetrics(ctx: CanvasRenderingContext2D, size: number): { asc: number; desc: number } {
  const m = ctx.measureText('Hgjáç');
  const asc = m.fontBoundingBoxAscent;
  const desc = m.fontBoundingBoxDescent;
  if (Number.isFinite(asc) && Number.isFinite(desc) && asc > 0) return { asc, desc };
  return { asc: size * 0.8, desc: size * 0.2 };
}

/* ------------------------------------------------------------------ */
/* Renderer                                                             */
/* ------------------------------------------------------------------ */

export class Renderer {
  constructor(readonly images: ImageCache) {}

  /** Desenha uma página inteira (papel + elementos). O ctx já deve mapear unidades de página. */
  drawPage(
    ctx: CanvasRenderingContext2D,
    page: Page,
    size: PageSize,
    opts: { scale: number; view?: Rect; hidden?: ReadonlySet<ID> },
  ): void {
    const bgImage = page.background.image ? this.images.get(page.background.image.assetId) : null;
    drawPaper(ctx, page.background, size.w, size.h, {
      view: opts.view,
      scale: opts.scale,
      image: bgImage ? { source: bgImage.source, w: bgImage.w, h: bgImage.h } : null,
    });
    const o: DrawOptions = { scale: opts.scale, darkPaper: isDark(page.background.paperColor) };
    for (const el of page.elements) {
      if (opts.hidden?.has(el.id)) continue;
      if (opts.view && !rectsIntersect(elementBounds(el), opts.view)) continue;
      this.drawElement(ctx, el, o);
    }
  }

  drawElement(ctx: CanvasRenderingContext2D, el: PageElement, o: DrawOptions): void {
    switch (el.type) {
      case 'stroke':
        return this.drawStroke(ctx, el, o, strokePath(el));
      case 'image':
        return this.drawImage(ctx, el);
      case 'text':
        return this.drawText(ctx, el);
      case 'shape':
        return this.drawShape(ctx, el);
    }
  }

  /** Traço em andamento (sem cache: os pontos mudam a cada frame). */
  drawLiveStroke(ctx: CanvasRenderingContext2D, el: StrokeEl, o: DrawOptions): void {
    this.drawStroke(ctx, el, o, buildStrokePath(el));
  }

  private drawStroke(ctx: CanvasRenderingContext2D, el: StrokeEl, o: DrawOptions, path: Path2D): void {
    const preset = PEN_PRESETS[el.kind];
    ctx.save();
    ctx.globalAlpha *= el.opacity;
    if (preset.render === 'line') {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = el.size;
      ctx.strokeStyle = el.color;
      if (el.kind === 'highlighter') ctx.globalCompositeOperation = o.darkPaper ? 'screen' : 'multiply';
      ctx.stroke(path);
    } else if (preset.glow) {
      ctx.shadowColor = el.color;
      ctx.shadowBlur = Math.max(4, el.size * 2.4 * o.scale);
      ctx.fillStyle = el.color;
      ctx.fill(path);
      ctx.fill(path);
      ctx.shadowBlur = 0;
      let core = neonCores.get(el);
      if (!core) {
        core = buildStrokePath(el, el.size * 0.42);
        neonCores.set(el, core);
      }
      ctx.fillStyle = mix(el.color, '#ffffff', 0.75);
      ctx.fill(core);
    } else if (preset.texture) {
      ctx.fillStyle = texturePattern(ctx, el.color, preset.texture);
      ctx.fill(path);
    } else {
      ctx.fillStyle = el.color;
      ctx.fill(path);
    }
    ctx.restore();
  }

  private applyBoxTransform(ctx: CanvasRenderingContext2D, el: { x: number; y: number; w: number; h: number; rotation: number }): void {
    const c = boxCenter(el);
    ctx.translate(c.x, c.y);
    if (el.rotation) ctx.rotate(el.rotation);
    ctx.translate(-el.w / 2, -el.h / 2);
  }

  private drawImage(ctx: CanvasRenderingContext2D, el: ImageEl): void {
    const img = this.images.get(el.assetId);
    ctx.save();
    this.applyBoxTransform(ctx, el);
    if (el.flipX) {
      ctx.translate(el.w, 0);
      ctx.scale(-1, 1);
    }
    ctx.globalAlpha *= el.opacity ?? 1;
    if (img) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img.source, 0, 0, el.w, el.h);
    } else {
      // placeholder enquanto a imagem decodifica
      ctx.fillStyle = 'rgba(120,130,150,0.14)';
      ctx.fillRect(0, 0, el.w, el.h);
      ctx.strokeStyle = 'rgba(120,130,150,0.5)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 5]);
      ctx.strokeRect(0, 0, el.w, el.h);
    }
    ctx.restore();
  }

  private drawText(ctx: CanvasRenderingContext2D, el: TextEl): void {
    const layout = textLayoutOf(el);
    ctx.save();
    this.applyBoxTransform(ctx, el);
    if (el.background) {
      const bg = new Path2D();
      roundRectPath(bg, 0, 0, el.w, el.h, Math.min(10, el.fontSize * 0.35));
      ctx.fillStyle = el.background;
      ctx.shadowColor = 'rgba(0,0,0,0.12)';
      ctx.shadowBlur = 0;
      ctx.fill(bg);
    }
    ctx.font = fontString(el, el.fontSize);
    ctx.fillStyle = el.color;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = el.align;
    const { asc, desc } = fontMetrics(ctx, el.fontSize);
    const pad = layout.padding;
    const x = el.align === 'left' ? pad : el.align === 'center' ? el.w / 2 : el.w - pad;
    const thick = Math.max(1, el.fontSize / 14);
    layout.lines.forEach((line, i) => {
      const top = pad + i * layout.lineHeight;
      const base = top + (layout.lineHeight - (asc + desc)) / 2 + asc;
      ctx.fillText(line, x, base);
      if ((el.underline || el.strike) && line.length) {
        const lw = ctx.measureText(line).width;
        const x0 = el.align === 'left' ? x : el.align === 'center' ? x - lw / 2 : x - lw;
        if (el.underline) ctx.fillRect(x0, base + el.fontSize * 0.12, lw, thick);
        if (el.strike) ctx.fillRect(x0, base - asc * 0.32, lw, thick);
      }
    });
    ctx.restore();
  }

  private drawShape(ctx: CanvasRenderingContext2D, el: ShapeEl): void {
    ctx.save();
    this.applyBoxTransform(ctx, el);
    const sw = el.strokeWidth;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = sw;
    ctx.strokeStyle = el.stroke;
    if (el.dash === 'dashed') ctx.setLineDash([sw * 3, sw * 2.2]);
    else if (el.dash === 'dotted') ctx.setLineDash([0.01, sw * 2.2]);

    if (isLineShape(el.shape)) {
      const len = Math.hypot(el.w, el.h) || 1;
      const ux = el.w / len;
      const uy = el.h / len;
      const inset = Math.min(len * 0.3, sw * 1.6);
      const sx = el.shape === 'doubleArrow' ? ux * inset : 0;
      const sy = el.shape === 'doubleArrow' ? uy * inset : 0;
      const ex = el.shape === 'line' ? 0 : ux * inset;
      const ey = el.shape === 'line' ? 0 : uy * inset;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(el.w - ex, el.h - ey);
      ctx.stroke();
      if (el.shape !== 'line') {
        ctx.setLineDash([]);
        const head = new Path2D();
        arrowHeadPath(head, 0, 0, el.w, el.h, sw);
        if (el.shape === 'doubleArrow') arrowHeadPath(head, el.w, el.h, 0, 0, sw);
        ctx.fillStyle = el.stroke;
        ctx.fill(head);
        ctx.lineWidth = Math.max(1, sw * 0.6);
        ctx.stroke(head);
      }
      ctx.restore();
      return;
    }
    let path = shapePaths.get(el);
    if (!path) {
      path = new Path2D();
      shapePath(path, el.shape, el.w, el.h);
      shapePaths.set(el, path);
    }
    if (el.fill) {
      ctx.save();
      ctx.globalAlpha *= el.fillOpacity;
      ctx.fillStyle = el.fill;
      ctx.fill(path);
      ctx.restore();
    }
    if (sw > 0) ctx.stroke(path);
    ctx.restore();
  }
}

/** Cor do cursor/seleção legível sobre o papel. */
export const inkOn = (paper: string): string => (isDark(paper) ? '#ffffff' : '#1b1f2a');
export const alphaOf = (c: string): number => parseColor(c).a;
