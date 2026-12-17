import type { ShapeEl, StrokeEl, StrokePoint, Vec } from './types';
import { boxCenter, distToSegment2, rotateAround, segmentCircleInterval, uid } from './geometry';

/**
 * Borracha precisa: remove apenas a parte do traço que está dentro do círculo (c, r),
 * cortando os segmentos exatamente na circunferência. O traço pode virar 0, 1 ou vários pedaços.
 *
 * Retorna `null` quando o traço não foi tocado (evita recriar objetos sem necessidade).
 */
export function eraseCircleFromStroke(stroke: StrokeEl, c: Vec, radius: number): StrokeEl[] | null {
  const pts = stroke.points;
  const r = radius + stroke.size * 0.35;
  const r2 = r * r;
  if (pts.length === 0) return null;
  if (pts.length === 1) {
    const p = pts[0];
    return (p.x - c.x) ** 2 + (p.y - c.y) ** 2 <= r2 ? [] : null;
  }

  const pieces: StrokePoint[][] = [];
  let current: StrokePoint[] = [];
  let touched = false;
  const lerpPt = (a: StrokePoint, b: StrokePoint, t: number): StrokePoint => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    p: a.p + (b.p - a.p) * t,
  });

  if ((pts[0].x - c.x) ** 2 + (pts[0].y - c.y) ** 2 > r2) current.push(pts[0]);
  else touched = true;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const hit = segmentCircleInterval(a, b, c, r);
    if (!hit) {
      current.push(b);
      continue;
    }
    touched = true;
    const [t0, t1] = hit;
    if (t0 > 0) current.push(lerpPt(a, b, t0));
    if (current.length) pieces.push(current);
    current = [];
    if (t1 < 1) {
      current.push(lerpPt(a, b, t1));
      current.push(b);
    }
  }
  if (current.length) pieces.push(current);
  if (!touched) return null;

  const first = pts[0];
  const last = pts[pts.length - 1];
  const out: StrokeEl[] = [];
  for (const piece of pieces) {
    // descarta "migalhas" (pedaços minúsculos que sobrariam na borda do círculo)
    let length = 0;
    for (let i = 1; i < piece.length; i++) length += Math.hypot(piece[i].x - piece[i - 1].x, piece[i].y - piece[i - 1].y);
    if (piece.length < 2 || length < Math.max(0.8, stroke.size * 0.3)) continue;
    out.push({
      ...stroke,
      id: uid(),
      points: piece,
      cutStart: piece[0] !== first || stroke.cutStart,
      cutEnd: piece[piece.length - 1] !== last || stroke.cutEnd,
    });
  }
  return out;
}

/** O círculo (c, r) encosta no traço? (borracha de traço inteiro) */
export function strokeHitsCircle(stroke: StrokeEl, c: Vec, radius: number): boolean {
  const r = radius + stroke.size / 2;
  const r2 = r * r;
  const pts = stroke.points;
  if (pts.length === 1) return (pts[0].x - c.x) ** 2 + (pts[0].y - c.y) ** 2 <= r2;
  for (let i = 0; i < pts.length - 1; i++) if (distToSegment2(c, pts[i], pts[i + 1]) <= r2) return true;
  return false;
}

/** Distância do ponto ao contorno de uma forma (para borracha/seleção de formas sem preenchimento). */
export function shapeHitsCircle(shape: ShapeEl, c: Vec, radius: number): boolean {
  const center = boxCenter(shape);
  const p = rotateAround(c, center, -shape.rotation);
  const r = radius + shape.strokeWidth / 2;
  const x0 = Math.min(shape.x, shape.x + shape.w);
  const y0 = Math.min(shape.y, shape.y + shape.h);
  const x1 = Math.max(shape.x, shape.x + shape.w);
  const y1 = Math.max(shape.y, shape.y + shape.h);
  if (shape.shape === 'line' || shape.shape === 'arrow' || shape.shape === 'doubleArrow') {
    return distToSegment2(p, { x: shape.x, y: shape.y }, { x: shape.x + shape.w, y: shape.y + shape.h }) <= r * r;
  }
  if (shape.fill) return p.x >= x0 - r && p.x <= x1 + r && p.y >= y0 - r && p.y <= y1 + r;
  if (shape.shape === 'ellipse') {
    const rx = (x1 - x0) / 2;
    const ry = (y1 - y0) / 2;
    const cx = x0 + rx;
    const cy = y0 + ry;
    const d = Math.hypot((p.x - cx) / Math.max(rx, 1e-6), (p.y - cy) / Math.max(ry, 1e-6));
    const approx = Math.abs(d - 1) * Math.min(rx, ry);
    return approx <= r;
  }
  // demais formas: aproximação pela borda da caixa
  const inside = p.x >= x0 - r && p.x <= x1 + r && p.y >= y0 - r && p.y <= y1 + r;
  const deep = p.x > x0 + r && p.x < x1 - r && p.y > y0 + r && p.y < y1 - r;
  return inside && !deep;
}
