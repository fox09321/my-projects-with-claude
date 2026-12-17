import type { PenKind, StrokePoint, Vec } from './types';
import { clamp } from './geometry';

/**
 * Geometria dos traços.
 *
 * Um traço é uma lista de pontos (x, y, pressão). Para desenhar com largura variável
 * geramos o CONTORNO (polígono) do traço: para cada ponto deslocamos ±raio na direção
 * normal, e fechamos com "tampas" semicirculares. Preencher um único polígono garante
 * opacidade uniforme mesmo com transparência (sem manchas nas sobreposições).
 *
 * Em curvas muito fechadas (ex.: a ponta de um "V") o contorno é dividido em trechos,
 * cada um com suas tampas redondas — o que resulta numa junção arredondada e nítida.
 */

export type PenRender = 'outline' | 'line' | 'calligraphy';

export interface PenPreset {
  readonly label: string;
  readonly hint: string;
  /** quanto a pressão afeta a largura (0 = largura constante) */
  readonly thinning: number;
  /** estabilizador de entrada (0..0.9) */
  readonly streamline: number;
  readonly opacity: number;
  readonly taper: boolean;
  readonly render: PenRender;
  readonly texture?: 'pencil' | 'crayon';
  readonly glow?: boolean;
  readonly sizes: readonly [number, number, number];
  readonly min: number;
  readonly max: number;
}

export const PEN_KINDS: readonly PenKind[] = ['ballpoint', 'fountain', 'brush', 'pencil', 'crayon', 'marker', 'calligraphy', 'neon'];

export const PEN_PRESETS: Readonly<Record<PenKind, PenPreset>> = {
  ballpoint: { label: 'Esferográfica', hint: 'Traço firme e uniforme', thinning: 0.15, streamline: 0.4, opacity: 1, taper: false, render: 'outline', sizes: [1.4, 2.2, 3.4], min: 0.5, max: 16 },
  fountain: { label: 'Caneta tinteiro', hint: 'Varia com a pressão/velocidade', thinning: 0.6, streamline: 0.45, opacity: 1, taper: false, render: 'outline', sizes: [1.8, 3, 4.6], min: 0.5, max: 20 },
  brush: { label: 'Pincel', hint: 'Pontas afinadas e expressivas', thinning: 0.85, streamline: 0.5, opacity: 1, taper: true, render: 'outline', sizes: [5, 9, 16], min: 1, max: 80 },
  pencil: { label: 'Lápis', hint: 'Textura de grafite', thinning: 0.3, streamline: 0.3, opacity: 0.92, taper: false, render: 'outline', texture: 'pencil', sizes: [1.4, 2.4, 3.8], min: 0.5, max: 20 },
  crayon: { label: 'Giz de cera', hint: 'Textura granulada', thinning: 0.2, streamline: 0.35, opacity: 0.95, taper: false, render: 'outline', texture: 'crayon', sizes: [5, 8, 13], min: 2, max: 40 },
  marker: { label: 'Marcador', hint: 'Largura constante, cor sólida', thinning: 0, streamline: 0.45, opacity: 1, taper: false, render: 'line', sizes: [4, 7, 11], min: 1, max: 60 },
  calligraphy: { label: 'Caligrafia', hint: 'Bico chanfrado a 45°', thinning: 0.25, streamline: 0.5, opacity: 1, taper: false, render: 'calligraphy', sizes: [4, 7, 11], min: 1.5, max: 40 },
  neon: { label: 'Neon', hint: 'Brilho luminoso', thinning: 0.1, streamline: 0.45, opacity: 1, taper: false, render: 'outline', glow: true, sizes: [2.5, 4, 7], min: 1, max: 30 },
  highlighter: { label: 'Marca-texto', hint: 'Translúcido, não cobre o texto', thinning: 0, streamline: 0.55, opacity: 0.45, taper: false, render: 'line', sizes: [12, 18, 26], min: 4, max: 60 },
};

/* ------------------------------------------------------------------ */
/* Pressão                                                              */
/* ------------------------------------------------------------------ */

/** Raio (meia largura) para uma pressão p ∈ [0,1]. Com p = 0.5 a largura é exatamente `size`. */
export function pressureRadius(size: number, thinning: number, p: number): number {
  const base = size / 2;
  return Math.max(base * 0.12, base * (1 + thinning * (2 * p - 1)));
}

/**
 * Pressão simulada pela velocidade (mouse e dedo não informam pressão):
 * movimento lento → traço mais grosso, rápido → mais fino. `screenDistance` em px de tela.
 */
export function simulatePressure(prev: number, screenDistance: number): number {
  const speed = Math.min(1, screenDistance / 24);
  const target = 0.62 - 0.5 * speed;
  return prev + (target - prev) * 0.35;
}

/** Curva de sensibilidade (gama). gamma < 1 deixa a caneta "mais sensível". */
export const applyPressureCurve = (p: number, gamma: number): number => clamp(Math.pow(clamp(p, 0, 1), gamma), 0.02, 1);

/* ------------------------------------------------------------------ */
/* Pré-processamento                                                    */
/* ------------------------------------------------------------------ */

/** Remove pontos praticamente duplicados (mantendo a maior pressão). */
export function cleanPoints(points: readonly StrokePoint[], minDist = 0.3): StrokePoint[] {
  const out: StrokePoint[] = [];
  const md2 = minDist * minDist;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const last = out[out.length - 1];
    if (!last || (p.x - last.x) ** 2 + (p.y - last.y) ** 2 > md2) out.push(p);
    else if (p.p > last.p) out[out.length - 1] = { x: last.x, y: last.y, p: p.p };
  }
  return out;
}

export function pathLength(pts: readonly Vec[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return l;
}

const cr = (a: number, b: number, c: number, d: number, t: number, t2: number, t3: number) =>
  0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);

/**
 * Suaviza a polilinha inserindo pontos de uma spline Catmull-Rom nos segmentos maiores que `step`.
 * `radii` (opcional) é interpolado linearmente junto.
 */
export function subdivide(points: readonly StrokePoint[], step: number, radii?: readonly number[]): { pts: StrokePoint[]; radii: number[] } {
  const n = points.length;
  const outP: StrokePoint[] = [];
  const outR: number[] = [];
  if (n === 0) return { pts: outP, radii: outR };
  outP.push(points[0]);
  outR.push(radii ? radii[0] : 0);
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(n - 1, i + 2)];
    const d = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const k = Math.min(24, Math.floor(d / step));
    for (let j = 1; j <= k; j++) {
      const t = j / (k + 1);
      const t2 = t * t;
      const t3 = t2 * t;
      outP.push({ x: cr(p0.x, p1.x, p2.x, p3.x, t, t2, t3), y: cr(p0.y, p1.y, p2.y, p3.y, t, t2, t3), p: p1.p + (p2.p - p1.p) * t });
      outR.push(radii ? radii[i] + (radii[i + 1] - radii[i]) * t : 0);
    }
    outP.push(p2);
    outR.push(radii ? radii[i + 1] : 0);
  }
  return { pts: outP, radii: outR };
}

/** Raios por ponto: pressão → largura, afinamento das pontas e suavização. */
export function computeRadii(
  pts: readonly StrokePoint[],
  o: { size: number; thinning: number; taperStart: boolean; taperEnd: boolean },
): number[] {
  const n = pts.length;
  const r = pts.map((p) => pressureRadius(o.size, o.thinning, p.p));
  if ((o.taperStart || o.taperEnd) && n > 1) {
    const L = [0];
    for (let i = 1; i < n; i++) L.push(L[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const total = L[n - 1];
    const taperLen = Math.max(4, Math.min(total * 0.35, o.size * 3.5));
    for (let i = 0; i < n; i++) {
      let f = 1;
      if (o.taperStart) f = Math.min(f, L[i] / taperLen);
      if (o.taperEnd) f = Math.min(f, (total - L[i]) / taperLen);
      f = clamp(f, 0, 1);
      r[i] *= Math.max(0.1, 1 - (1 - f) * (1 - f));
    }
  }
  // dois passes de filtro [1 2 1]/4 para evitar "degraus" de largura
  for (let pass = 0; pass < 2; pass++) {
    const c = r.slice();
    for (let i = 1; i < n - 1; i++) r[i] = (c[i - 1] + 2 * c[i] + c[i + 1]) / 4;
  }
  return r;
}

function isSharpTurn(a: Vec, b: Vec, c: Vec): boolean {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(vx, vy);
  if (lu < 0.5 || lv < 0.5) return false;
  return (ux * vx + uy * vy) / (lu * lv) < -0.25; // curva > ~104°
}

export function circlePolygon(c: Vec, r: number, segments = 16): Vec[] {
  const out: Vec[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    out.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
  }
  return out;
}

/** Contorno fechado (lado esquerdo → tampa final → lado direito invertido → tampa inicial). */
function ribbon(pts: readonly StrokePoint[], r: readonly number[]): Vec[] {
  const n = pts.length;
  const left: Vec[] = [];
  const right: Vec[] = [];
  let lastDx = 1;
  let lastDy = 0;
  for (let i = 0; i < n; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(n - 1, i + 1)];
    let dx = next.x - prev.x;
    let dy = next.y - prev.y;
    const l = Math.hypot(dx, dy);
    if (l < 1e-9) {
      dx = lastDx;
      dy = lastDy;
    } else {
      dx /= l;
      dy /= l;
    }
    lastDx = dx;
    lastDy = dy;
    const nx = -dy;
    const ny = dx;
    left.push({ x: pts[i].x + nx * r[i], y: pts[i].y + ny * r[i] });
    right.push({ x: pts[i].x - nx * r[i], y: pts[i].y - ny * r[i] });
  }
  const dirAt = (i: number, j: number): Vec => {
    const dx = pts[j].x - pts[i].x;
    const dy = pts[j].y - pts[i].y;
    const l = Math.hypot(dx, dy);
    return l < 1e-9 ? { x: 1, y: 0 } : { x: dx / l, y: dy / l };
  };
  const cap = (c: Vec, rad: number, d: Vec, end: boolean): Vec[] => {
    const k = rad > 6 ? 12 : rad > 2 ? 8 : 5;
    const nx = -d.y;
    const ny = d.x;
    const out: Vec[] = [];
    for (let j = 1; j < k; j++) {
      const t = (Math.PI * j) / k;
      const cs = Math.cos(t);
      const sn = Math.sin(t);
      out.push(
        end
          ? { x: c.x + rad * (nx * cs + d.x * sn), y: c.y + rad * (ny * cs + d.y * sn) }
          : { x: c.x + rad * (-nx * cs - d.x * sn), y: c.y + rad * (-ny * cs - d.y * sn) },
      );
    }
    return out;
  };
  const endCap = cap(pts[n - 1], r[n - 1], dirAt(Math.max(0, n - 2), n - 1), true);
  const startCap = cap(pts[0], r[0], dirAt(0, Math.min(n - 1, 1)), false);
  right.reverse();
  return [...left, ...endCap, ...right, ...startCap];
}

export interface OutlineOptions {
  size: number;
  thinning: number;
  taperStart: boolean;
  taperEnd: boolean;
}

/** Contorno(s) de um traço de largura variável. Retorna 1+ polígonos para preencher juntos (nonzero). */
export function strokeOutline(points: readonly StrokePoint[], o: OutlineOptions): Vec[][] {
  const pts = cleanPoints(points);
  if (pts.length === 0) return [];
  const radii = computeRadii(pts, o);
  if (pts.length === 1 || pathLength(pts) < 0.6) {
    const rr = Math.max(o.size * 0.35, ...radii);
    return [circlePolygon(pts[0], rr, 20)];
  }
  const cuts = [0];
  for (let i = 1; i < pts.length - 1; i++) if (isSharpTurn(pts[i - 1], pts[i], pts[i + 1])) cuts.push(i);
  cuts.push(pts.length - 1);
  const step = Math.max(1.2, o.size * 0.3);
  const polys: Vec[][] = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const a = cuts[k];
    const b = cuts[k + 1];
    const sub = subdivide(pts.slice(a, b + 1), step, radii.slice(a, b + 1));
    polys.push(ribbon(sub.pts, sub.radii));
  }
  return polys;
}

/** Linha central suavizada (para marcador/marca-texto, desenhados com stroke() de largura fixa). */
export function strokeCenterline(points: readonly StrokePoint[]): StrokePoint[] {
  const pts = cleanPoints(points);
  return pts.length > 2 ? subdivide(pts, 2).pts : pts;
}

function orient(poly: Vec[]): Vec[] {
  let area = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) area += (poly[j].x - poly[i].x) * (poly[j].y + poly[i].y);
  return area < 0 ? poly.reverse() : poly;
}

/**
 * Caneta caligráfica (bico chanfrado): cada segmento varre um paralelogramo na direção do bico.
 * Todos os quadriláteros têm a mesma orientação → união sem buracos com a regra nonzero.
 */
export function calligraphyPolygons(points: readonly StrokePoint[], size: number, thinning: number, nibAngle = -Math.PI / 4): Vec[][] {
  const clean = cleanPoints(points);
  if (clean.length === 0) return [];
  const pts = clean.length > 2 ? subdivide(clean, Math.max(1, size * 0.25)).pts : clean;
  const half = size / 2;
  const nx = Math.cos(nibAngle) * half;
  const ny = Math.sin(nibAngle) * half;
  const minHalf = Math.max(0.3, size * 0.07);
  const k = (p: number) => 1 + thinning * (2 * p - 1);
  if (pts.length === 1) {
    const p = pts[0];
    const s = k(p.p);
    const mx = -ny / half * minHalf * 2;
    const my = nx / half * minHalf * 2;
    return [orient([
      { x: p.x + nx * s + mx, y: p.y + ny * s + my },
      { x: p.x - nx * s + mx, y: p.y - ny * s + my },
      { x: p.x - nx * s - mx, y: p.y - ny * s - my },
      { x: p.x + nx * s - mx, y: p.y + ny * s - my },
    ])];
  }
  const polys: Vec[][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const sa = k(a.p);
    const sb = k(b.p);
    polys.push(orient([
      { x: a.x + nx * sa, y: a.y + ny * sa },
      { x: b.x + nx * sb, y: b.y + ny * sb },
      { x: b.x - nx * sb, y: b.y - ny * sb },
      { x: a.x - nx * sa, y: a.y - ny * sa },
    ]));
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy) || 1;
    const mx = (-dy / l) * minHalf;
    const my = (dx / l) * minHalf;
    polys.push(orient([
      { x: a.x + mx, y: a.y + my },
      { x: b.x + mx, y: b.y + my },
      { x: b.x - mx, y: b.y - my },
      { x: a.x - mx, y: a.y - my },
    ]));
  }
  return polys;
}

/** Reduz pontos muito próximos antes de salvar (economia de armazenamento). */
export function decimate(points: readonly StrokePoint[], minDist = 0.6): StrokePoint[] {
  if (points.length <= 2) return points.slice();
  const out: StrokePoint[] = [points[0]];
  const md2 = minDist * minDist;
  for (let i = 1; i < points.length - 1; i++) {
    const last = out[out.length - 1];
    const p = points[i];
    if ((p.x - last.x) ** 2 + (p.y - last.y) ** 2 >= md2 || Math.abs(p.p - last.p) > 0.12) out.push(p);
  }
  out.push(points[points.length - 1]);
  return out.map((p) => ({ x: round2(p.x), y: round2(p.y), p: round2(p.p) }));
}

const round2 = (v: number) => Math.round(v * 100) / 100;
