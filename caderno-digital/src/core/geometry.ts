import type { BoxProps, Rect, Vec } from './types';

/* ------------------------------------------------------------------ */
/* Identificadores                                                      */
/* ------------------------------------------------------------------ */

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** ID aleatório alfanumérico (seguro para URLs, chaves de IndexedDB e hashes). */
export function uid(len = 14): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % 36];
  return s;
}

/* ------------------------------------------------------------------ */
/* Vetores                                                              */
/* ------------------------------------------------------------------ */

export const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v);
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec, s: number): Vec => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const len = (a: Vec): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a: Vec, b: Vec): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerpVec = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const mid = (a: Vec, b: Vec): Vec => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function rotateAround(p: Vec, c: Vec, angle: number): Vec {
  if (angle === 0) return p;
  const s = Math.sin(angle);
  const co = Math.cos(angle);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * co - dy * s, y: c.y + dx * s + dy * co };
}

/** Distância ao quadrado de p ao segmento ab. */
export function distToSegment2(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return dist2(p, a);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1);
  return (p.x - (a.x + t * dx)) ** 2 + (p.y - (a.y + t * dy)) ** 2;
}

/**
 * Intervalo paramétrico [t0, t1] ⊂ [0,1] em que o segmento a→b está dentro do círculo (c, r).
 * Retorna null se não houver interseção. Usado pela borracha precisa.
 */
export function segmentCircleInterval(a: Vec, b: Vec, c: Vec, r: number): [number, number] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const fx = a.x - c.x;
  const fy = a.y - c.y;
  const A = dx * dx + dy * dy;
  const C = fx * fx + fy * fy - r * r;
  if (A < 1e-12) return C <= 0 ? [0, 1] : null;
  const B = 2 * (fx * dx + fy * dy);
  const disc = B * B - 4 * A * C;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t0 = (-B - sq) / (2 * A);
  const t1 = (-B + sq) / (2 * A);
  if (t1 < 0 || t0 > 1) return null;
  return [Math.max(0, t0), Math.min(1, t1)];
}

/** Ponto dentro de polígono (ray casting, regra par-ímpar). */
export function pointInPolygon(p: Vec, poly: readonly Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/* ------------------------------------------------------------------ */
/* Retângulos                                                           */
/* ------------------------------------------------------------------ */

export function rectFromPoints(points: readonly Vec[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function rectUnion(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export const rectsIntersect = (a: Rect, b: Rect): boolean =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

export const rectContains = (r: Rect, p: Vec): boolean => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

export const inflate = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });

/* ------------------------------------------------------------------ */
/* Caixas rotacionadas                                                  */
/* ------------------------------------------------------------------ */

export const boxCenter = (b: BoxProps): Vec => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Cantos da caixa (TL, TR, BR, BL na orientação local), já rotacionados. */
export function boxCorners(b: BoxProps): Vec[] {
  const c = boxCenter(b);
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h },
  ].map((p) => rotateAround(p, c, b.rotation));
}

export const boxAABB = (b: BoxProps): Rect => rectFromPoints(boxCorners(b));

/** Ponto dentro da caixa rotacionada (com folga pad). */
export function pointInBox(p: Vec, b: BoxProps, pad = 0): boolean {
  const c = boxCenter(b);
  const q = rotateAround(p, c, -b.rotation);
  const hw = Math.abs(b.w) / 2 + pad;
  const hh = Math.abs(b.h) / 2 + pad;
  return Math.abs(q.x - c.x) <= hw && Math.abs(q.y - c.y) <= hh;
}

export function normalizeAngle(a: number): number {
  const t = Math.PI * 2;
  return ((a % t) + t) % t;
}

/* ------------------------------------------------------------------ */
/* Matrizes afins (convenção do canvas: x' = a·x + c·y + e)            */
/* ------------------------------------------------------------------ */

export interface Mat {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

export const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** m ∘ n : aplica n primeiro, depois m. */
export function matMul(m: Mat, n: Mat): Mat {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

export const matApply = (m: Mat, p: Vec): Vec => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
export const matTranslate = (x: number, y: number): Mat => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });
export const matScale = (sx: number, sy = sx): Mat => ({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 });
export function matRotate(angle: number): Mat {
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  return { a: c, b: s, c: -s, d: c, e: 0, f: 0 };
}

/** Aplica m em torno do ponto p (translada p → origem, aplica, volta). */
export const matAround = (p: Vec, m: Mat): Mat => matMul(matTranslate(p.x, p.y), matMul(m, matTranslate(-p.x, -p.y)));
