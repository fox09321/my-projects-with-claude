import type { Cover, ID, Page, PageBackground, PageSize, PenKind, ShapeKind, StrokeEl, StrokePoint } from '../core/types';
import { arrowHeadPath, isLineShape, shapePath, type PathSink } from '../core/shapes';
import { drawPaper } from '../render/paper';
import type { Renderer } from '../render/renderer';
import type { Repository } from '../storage/repository';
import { h } from './dom';

/* ================================================================== */
/* Capas                                                               */
/* ================================================================== */

const coverUrls = new Map<ID, string>();

/** URL (blob:) da imagem de capa; carregada sob demanda e reaproveitada. */
export async function assetUrl(repo: Repository, id: ID): Promise<string | null> {
  const cached = coverUrls.get(id);
  if (cached) return cached;
  const a = await repo.getAsset(id);
  if (!a) return null;
  const url = URL.createObjectURL(a.blob);
  coverUrls.set(id, url);
  return url;
}

const svgUrl = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
const WAVES = svgUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><path d="M0 10 Q10 0 20 10 T40 10" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="3"/></svg>',
);
const HEARTS = svgUrl(
  '<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34"><path d="M17 26 C9 20 6 16.5 6 13 a5 5 0 0 1 11-2 a5 5 0 0 1 11 2 c0 3.5-3 7-11 13z" fill="rgba(255,255,255,0.22)"/></svg>',
);

export function coverBackground(cover: Cover): string {
  const w = 'rgba(255,255,255,0.16)';
  const w2 = 'rgba(255,255,255,0.3)';
  switch (cover.pattern) {
    case 'stripes':
      return `repeating-linear-gradient(90deg, ${w} 0 10px, transparent 10px 24px)`;
    case 'dots':
      return `radial-gradient(${w2} 2.2px, transparent 2.9px) 0 0 / 16px 16px`;
    case 'grid':
      return `linear-gradient(${w} 1px, transparent 1px) 0 0 / 14px 14px, linear-gradient(90deg, ${w} 1px, transparent 1px) 0 0 / 14px 14px`;
    case 'diagonal':
      return `repeating-linear-gradient(45deg, ${w} 0 8px, transparent 8px 19px)`;
    case 'waves':
      return `${WAVES} 0 0 / 40px 20px`;
    case 'hearts':
      return `${HEARTS} 0 0 / 34px 34px`;
    default:
      return 'none';
  }
}

/** Capa do caderno (cor + padrão + foto opcional + etiqueta com o título). */
export function coverElement(repo: Repository, cover: Cover, title: string, opts: { favorite?: boolean; label?: boolean } = {}): HTMLElement {
  const el = h('div', { class: 'cover', style: { backgroundColor: cover.color } });
  const pattern = h('div', { class: 'cover-pattern', style: { background: coverBackground(cover) } });
  el.append(pattern, h('div', { class: 'cover-spine' }));
  if (cover.imageAssetId) {
    const img = h('div', { class: 'cover-photo' });
    el.append(img);
    void assetUrl(repo, cover.imageAssetId).then((u) => {
      if (u) img.style.backgroundImage = `url("${u}")`;
    });
  }
  if (opts.label !== false) el.append(h('div', { class: 'cover-label' }, h('span', null, title || 'Sem título')));
  if (opts.favorite) el.append(h('div', { class: 'cover-fav', 'aria-label': 'Favorito' }, '★'));
  return el;
}

/* ================================================================== */
/* Papel e miniaturas                                                  */
/* ================================================================== */

/** Pequena prévia de um tipo de papel. */
export function paperPreview(bg: PageBackground, size: PageSize, width = 72): HTMLCanvasElement {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const height = Math.round((width * size.h) / size.w);
  const c = h('canvas', { class: 'paper-preview', width: Math.round(width * dpr), height: Math.round(height * dpr) });
  c.style.width = width + 'px';
  c.style.height = height + 'px';
  const ctx = c.getContext('2d')!;
  // amplia o padrão para ficar legível na miniatura (como um "zoom" no canto da folha)
  const zoom = 2.2;
  const s = (width / size.w) * dpr * zoom;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  drawPaper(ctx, { ...bg, image: null }, size.w, size.h, { scale: s });
  return c;
}

const thumbs = new WeakMap<Page, { canvas: HTMLCanvasElement; width: number; complete: boolean }>();

/** Miniatura da página (cache por identidade: páginas são imutáveis). */
export function pageThumb(renderer: Renderer, page: Page, size: PageSize, width: number): HTMLCanvasElement {
  const cached = thumbs.get(page);
  if (cached && cached.width === width && cached.complete) return cloneCanvas(cached.canvas);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const height = Math.round((width * size.h) / size.w);
  const c = document.createElement('canvas');
  c.width = Math.round(width * dpr);
  c.height = Math.round(height * dpr);
  const ctx = c.getContext('2d')!;
  const s = (width / size.w) * dpr;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  let complete = true;
  for (const el of page.elements) if (el.type === 'image' && !renderer.images.get(el.assetId)) complete = false;
  if (page.background.image && !renderer.images.get(page.background.image.assetId)) complete = false;
  renderer.drawPage(ctx, page, size, { scale: s });
  thumbs.set(page, { canvas: c, width, complete });
  return cloneCanvas(c);
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d')!.drawImage(src, 0, 0);
  c.className = 'thumb-canvas';
  return c;
}

/* ================================================================== */
/* Ícones gerados: formas e pontas de caneta                           */
/* ================================================================== */

class SvgPath implements PathSink {
  d = '';
  moveTo(x: number, y: number): void {
    this.d += `M${r(x)} ${r(y)}`;
  }
  lineTo(x: number, y: number): void {
    this.d += `L${r(x)} ${r(y)}`;
  }
  bezierCurveTo(a: number, b: number, c: number, d: number, x: number, y: number): void {
    this.d += `C${r(a)} ${r(b)} ${r(c)} ${r(d)} ${r(x)} ${r(y)}`;
  }
  quadraticCurveTo(a: number, b: number, x: number, y: number): void {
    this.d += `Q${r(a)} ${r(b)} ${r(x)} ${r(y)}`;
  }
  ellipse(x: number, y: number, rx: number, ry: number): void {
    this.d += `M${r(x + rx)} ${r(y)}A${r(rx)} ${r(ry)} 0 1 1 ${r(x - rx)} ${r(y)}A${r(rx)} ${r(ry)} 0 1 1 ${r(x + rx)} ${r(y)}`;
  }
  closePath(): void {
    this.d += 'Z';
  }
}
const r = (v: number) => Math.round(v * 10) / 10;

/** Ícone SVG de uma forma (para o seletor de formas e o criador de stickers). */
export function shapeIcon(kind: ShapeKind, size = 24): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const p = new SvgPath();
  const line = isLineShape(kind);
  const pad = 3;
  if (line) {
    p.moveTo(pad + 1, 21 - pad);
    p.lineTo(21 - pad, pad + 1);
    if (kind !== 'line') arrowHeadPath(p, pad + 1, 21 - pad, 21 - pad + 1, pad, 1.6);
    if (kind === 'doubleArrow') arrowHeadPath(p, 21 - pad, pad + 1, pad, 21 - pad + 1, 1.6);
  } else {
    const t = new SvgPath();
    shapePath(t, kind, 18, kind === 'rect' || kind === 'roundRect' || kind === 'speech' ? 14 : 18);
    p.d = t.d;
  }
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', p.d);
  if (!line) path.setAttribute('transform', kind === 'rect' || kind === 'roundRect' || kind === 'speech' ? 'translate(3 5)' : 'translate(3 3)');
  svg.append(path);
  return svg;
}

/** Amostra de traço desenhada com o renderer real (prévia fiel da caneta). */
export function penSample(renderer: Renderer, kind: PenKind, color: string, size: number, opacity: number, taper: boolean, w = 96, hh = 34, dark = false): HTMLCanvasElement {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const c = h('canvas', { class: 'pen-sample', width: Math.round(w * dpr), height: Math.round(hh * dpr) });
  c.style.width = w + 'px';
  c.style.height = hh + 'px';
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pts: StrokePoint[] = [];
  const n = 40;
  const sz = Math.min(size, hh * 0.32);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push({ x: 8 + t * (w - 16), y: hh / 2 + Math.sin(t * Math.PI * 2) * (hh / 2 - sz - 4), p: 0.35 + 0.5 * Math.sin(t * Math.PI) });
  }
  const el: StrokeEl = { id: 's', type: 'stroke', kind, points: pts, color, size: sz, opacity, taper };
  renderer.drawElement(ctx, el, { scale: dpr, darkPaper: dark });
  return c;
}
