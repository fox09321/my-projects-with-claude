import type { BoxElement, PageElement, Rect, StrokeEl, Vec } from './types';
import { isBoxElement } from './types';
import {
  boxAABB,
  boxCenter,
  distToSegment2,
  inflate,
  matApply,
  pointInBox,
  pointInPolygon,
  rectFromPoints,
  rectsIntersect,
  uid,
  type Mat,
} from './geometry';
import { shapeHitsCircle } from './eraser';

/* ------------------------------------------------------------------ */
/* Bounding boxes (com cache por identidade: elementos são imutáveis)   */
/* ------------------------------------------------------------------ */

const boundsCache = new WeakMap<PageElement, Rect>();

export function elementBounds(el: PageElement): Rect {
  let r = boundsCache.get(el);
  if (r) return r;
  if (el.type === 'stroke') {
    r = inflate(rectFromPoints(el.points), el.size * 0.75 + 1);
  } else {
    r = boxAABB(el);
    if (el.type === 'shape') r = inflate(r, el.strokeWidth + (el.shape === 'arrow' || el.shape === 'doubleArrow' ? el.strokeWidth * 4 + 10 : 0));
  }
  boundsCache.set(el, r);
  return r;
}

export function elementsBounds(els: readonly PageElement[]): Rect | null {
  let out: Rect | null = null;
  for (const el of els) {
    const b = elementBounds(el);
    if (!out) out = b;
    else {
      const x = Math.min(out.x, b.x);
      const y = Math.min(out.y, b.y);
      out = { x, y, w: Math.max(out.x + out.w, b.x + b.w) - x, h: Math.max(out.y + out.h, b.y + b.h) - y };
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Hit testing                                                          */
/* ------------------------------------------------------------------ */

export function hitTest(el: PageElement, p: Vec, tolerance: number): boolean {
  if (!rectsIntersect(elementBounds(el), { x: p.x - tolerance, y: p.y - tolerance, w: tolerance * 2, h: tolerance * 2 })) return false;
  if (el.type === 'stroke') {
    const r = el.size / 2 + tolerance;
    const r2 = r * r;
    const pts = el.points;
    if (pts.length === 1) return (pts[0].x - p.x) ** 2 + (pts[0].y - p.y) ** 2 <= r2;
    for (let i = 0; i < pts.length - 1; i++) if (distToSegment2(p, pts[i], pts[i + 1]) <= r2) return true;
    return false;
  }
  if (el.type === 'shape' && (el.shape === 'line' || el.shape === 'arrow' || el.shape === 'doubleArrow')) {
    return shapeHitsCircle(el, p, tolerance);
  }
  return pointInBox(p, el, tolerance);
}

/** Elemento mais ao topo sob o ponto. */
export function topmostAt(elements: readonly PageElement[], p: Vec, tolerance: number): PageElement | null {
  for (let i = elements.length - 1; i >= 0; i--) if (hitTest(elements[i], p, tolerance)) return elements[i];
  return null;
}

/** Elementos "dentro" de um laço (polígono): traços com ≥ 50% dos pontos dentro, caixas pelo centro. */
export function elementsInPolygon(elements: readonly PageElement[], poly: readonly Vec[]): PageElement[] {
  if (poly.length < 3) return [];
  const pb = rectFromPoints(poly);
  return elements.filter((el) => {
    if (!rectsIntersect(elementBounds(el), pb)) return false;
    if (el.type === 'stroke') {
      const pts = el.points;
      const step = Math.max(1, Math.floor(pts.length / 40));
      let inside = 0;
      let total = 0;
      for (let i = 0; i < pts.length; i += step) {
        total++;
        if (pointInPolygon(pts[i], poly)) inside++;
      }
      return inside / total >= 0.5;
    }
    return pointInPolygon(boxCenter(el), poly);
  });
}

/* ------------------------------------------------------------------ */
/* Transformações                                                       */
/* ------------------------------------------------------------------ */

/**
 * Aplica uma transformação afim "semelhança" (translação + rotação + escala uniforme)
 * a um elemento. `s` é o fator de escala e `angle` a rotação contidos em `m`.
 */
export function transformElement<T extends PageElement>(el: T, m: Mat, s: number, angle: number): T {
  if (el.type === 'stroke') {
    const st = el as StrokeEl;
    return {
      ...st,
      points: st.points.map((pt) => {
        const q = matApply(m, pt);
        return { x: q.x, y: q.y, p: pt.p };
      }),
      size: st.size * s,
    } as unknown as T;
  }
  const b = el as BoxElement;
  const c = matApply(m, boxCenter(b));
  const w = b.w * s;
  const h = b.h * s;
  const base = { ...b, x: c.x - w / 2, y: c.y - h / 2, w, h, rotation: b.rotation + angle };
  if (b.type === 'text') return { ...base, fontSize: b.fontSize * s } as unknown as T;
  if (b.type === 'shape') return { ...base, strokeWidth: b.strokeWidth * s } as unknown as T;
  return base as unknown as T;
}

export function translateElement<T extends PageElement>(el: T, dx: number, dy: number): T {
  if (el.type === 'stroke') {
    return { ...el, points: (el as StrokeEl).points.map((p) => ({ x: p.x + dx, y: p.y + dy, p: p.p })) } as unknown as T;
  }
  const b = el as BoxElement;
  return { ...b, x: b.x + dx, y: b.y + dy } as unknown as T;
}

/** Cópias com novos IDs (duplicar/colar). */
export function cloneElements(els: readonly PageElement[], dx = 0, dy = 0): PageElement[] {
  return els.map((el) => ({ ...translateElement(el, dx, dy), id: uid() }));
}

export function recolorElement(el: PageElement, color: string): PageElement {
  switch (el.type) {
    case 'stroke':
      return { ...el, color };
    case 'text':
      return { ...el, color };
    case 'shape':
      return { ...el, stroke: color };
    default:
      return el;
  }
}

export const isRecolorable = (el: PageElement): boolean => el.type !== 'image';

export { isBoxElement };
