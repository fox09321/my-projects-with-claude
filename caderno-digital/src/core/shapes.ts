import type { ShapeKind } from './types';

/** Interface mínima comum a Path2D e CanvasRenderingContext2D (permite testar sem DOM). */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  ellipse(x: number, y: number, rx: number, ry: number, rotation: number, start: number, end: number, ccw?: boolean): void;
  closePath(): void;
}

export const SHAPES: readonly { kind: ShapeKind; label: string }[] = [
  { kind: 'line', label: 'Linha' },
  { kind: 'arrow', label: 'Seta' },
  { kind: 'doubleArrow', label: 'Seta dupla' },
  { kind: 'rect', label: 'Retângulo' },
  { kind: 'roundRect', label: 'Arredondado' },
  { kind: 'ellipse', label: 'Elipse' },
  { kind: 'triangle', label: 'Triângulo' },
  { kind: 'diamond', label: 'Losango' },
  { kind: 'star', label: 'Estrela' },
  { kind: 'hexagon', label: 'Hexágono' },
  { kind: 'heart', label: 'Coração' },
  { kind: 'speech', label: 'Balão de fala' },
];

export const isLineShape = (k: ShapeKind): boolean => k === 'line' || k === 'arrow' || k === 'doubleArrow';

export function roundRectPath(s: PathSink, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  s.moveTo(x + rr, y);
  s.lineTo(x + w - rr, y);
  s.quadraticCurveTo(x + w, y, x + w, y + rr);
  s.lineTo(x + w, y + h - rr);
  s.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  s.lineTo(x + rr, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - rr);
  s.lineTo(x, y + rr);
  s.quadraticCurveTo(x, y, x + rr, y);
  s.closePath();
}

function polygon(s: PathSink, pts: [number, number][]): void {
  s.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
  s.closePath();
}

export function starPoints(w: number, h: number, spikes = 5, inner = 0.42): [number, number][] {
  // a estrela "em pé" ocupa de -1 (topo) a cos(36°) ≈ 0.809 na vertical: ajustamos para encher a caixa
  const rx = w / (2 * Math.sin((2 * Math.PI) / spikes));
  const ry = h / (1 + Math.cos(Math.PI / spikes));
  const cx = w / 2;
  const cy = ry;
  const pts: [number, number][] = [];
  for (let i = 0; i < spikes * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / spikes;
    const r = i % 2 ? inner : 1;
    pts.push([cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r]);
  }
  return pts;
}

export function heartPath(s: PathSink, w: number, h: number, x = 0, y = 0): void {
  const X = (u: number) => x + w / 2 + (u * w) / 2;
  const Y = (v: number) => y + ((v + 1) * h) / 2;
  s.moveTo(X(0), Y(0.98));
  s.bezierCurveTo(X(-0.18), Y(0.8), X(-1), Y(0.35), X(-1), Y(-0.3));
  s.bezierCurveTo(X(-1), Y(-0.82), X(-0.48), Y(-1.08), X(0), Y(-0.6));
  s.bezierCurveTo(X(0.48), Y(-1.08), X(1), Y(-0.82), X(1), Y(-0.3));
  s.bezierCurveTo(X(1), Y(0.35), X(0.18), Y(0.8), X(0), Y(0.98));
  s.closePath();
}

/** Desenha a forma na caixa local (0,0)–(w,h). Linhas usam w/h com sinal (direção). */
export function shapePath(s: PathSink, kind: ShapeKind, w: number, h: number): void {
  switch (kind) {
    case 'line':
    case 'arrow':
    case 'doubleArrow':
      s.moveTo(0, 0);
      s.lineTo(w, h);
      return;
    case 'rect':
      polygon(s, [[0, 0], [w, 0], [w, h], [0, h]]);
      return;
    case 'roundRect':
      roundRectPath(s, 0, 0, w, h, Math.min(Math.abs(w), Math.abs(h)) * 0.2);
      return;
    case 'ellipse':
      s.moveTo(w, h / 2);
      s.ellipse(w / 2, h / 2, Math.abs(w) / 2, Math.abs(h) / 2, 0, 0, Math.PI * 2);
      s.closePath();
      return;
    case 'triangle':
      polygon(s, [[w / 2, 0], [w, h], [0, h]]);
      return;
    case 'diamond':
      polygon(s, [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
      return;
    case 'star':
      polygon(s, starPoints(w, h));
      return;
    case 'hexagon':
      polygon(s, [[0, h / 2], [w / 4, 0], [(3 * w) / 4, 0], [w, h / 2], [(3 * w) / 4, h], [w / 4, h]]);
      return;
    case 'heart':
      heartPath(s, w, h);
      return;
    case 'speech': {
      const bh = h * 0.78;
      const r = Math.min(Math.abs(w), Math.abs(bh)) * 0.22;
      s.moveTo(r, 0);
      s.lineTo(w - r, 0);
      s.quadraticCurveTo(w, 0, w, r);
      s.lineTo(w, bh - r);
      s.quadraticCurveTo(w, bh, w - r, bh);
      s.lineTo(w * 0.42, bh);
      s.lineTo(w * 0.16, h);
      s.lineTo(w * 0.26, bh);
      s.lineTo(r, bh);
      s.quadraticCurveTo(0, bh, 0, bh - r);
      s.lineTo(0, r);
      s.quadraticCurveTo(0, 0, r, 0);
      s.closePath();
      return;
    }
  }
}

/** Triângulo da ponta da seta em `tip`, apontando na direção from→tip. */
export function arrowHeadPath(s: PathSink, fromX: number, fromY: number, tipX: number, tipY: number, strokeWidth: number): void {
  const ang = Math.atan2(tipY - fromY, tipX - fromX);
  const lenTotal = Math.hypot(tipX - fromX, tipY - fromY);
  const size = Math.min(Math.max(10, strokeWidth * 4.2), lenTotal * 0.45);
  const spread = Math.PI / 7;
  s.moveTo(tipX, tipY);
  s.lineTo(tipX - Math.cos(ang - spread) * size, tipY - Math.sin(ang - spread) * size);
  s.lineTo(tipX - Math.cos(ang + spread) * size, tipY - Math.sin(ang + spread) * size);
  s.closePath();
}
