import { describe, expect, it } from 'vitest';
import { calligraphyPolygons, cleanPoints, computeRadii, decimate, pressureRadius, strokeOutline, subdivide } from '../src/core/stroke';
import type { StrokePoint } from '../src/core/types';

const line = (n: number, step = 5, p = 0.5): StrokePoint[] => Array.from({ length: n }, (_, i) => ({ x: i * step, y: 0, p }));
const finite = (polys: { x: number; y: number }[][]) => polys.every((poly) => poly.every((v) => Number.isFinite(v.x) && Number.isFinite(v.y)));

describe('stroke', () => {
  it('pressão 0.5 resulta exatamente no tamanho nominal', () => {
    expect(pressureRadius(4, 0.6, 0.5)).toBeCloseTo(2);
    expect(pressureRadius(4, 0.6, 1)).toBeGreaterThan(2);
    expect(pressureRadius(4, 0.6, 0)).toBeLessThan(2);
  });

  it('cleanPoints remove duplicados e pontos inválidos', () => {
    const pts = cleanPoints([{ x: 0, y: 0, p: 0.2 }, { x: 0.1, y: 0, p: 0.9 }, { x: NaN, y: 0, p: 1 }, { x: 5, y: 0, p: 0.5 }]);
    expect(pts).toHaveLength(2);
    expect(pts[0].p).toBe(0.9);
  });

  it('um toque vira um ponto (polígono circular)', () => {
    const polys = strokeOutline([{ x: 10, y: 10, p: 0.5 }], { size: 4, thinning: 0.5, taperStart: false, taperEnd: false });
    expect(polys).toHaveLength(1);
    for (const v of polys[0]) expect(Math.hypot(v.x - 10, v.y - 10)).toBeGreaterThan(1);
  });

  it('linha reta gera contorno com largura correta e sem NaN', () => {
    const polys = strokeOutline(line(20), { size: 4, thinning: 0, taperStart: false, taperEnd: false });
    expect(polys).toHaveLength(1);
    expect(finite(polys)).toBe(true);
    const ys = polys[0].map((v) => v.y);
    expect(Math.max(...ys)).toBeCloseTo(2, 1);
    expect(Math.min(...ys)).toBeCloseTo(-2, 1);
  });

  it('curva fechada em "V" é dividida em trechos (junção redonda)', () => {
    const pts: StrokePoint[] = [];
    for (let i = 0; i <= 10; i++) pts.push({ x: i * 3, y: i * 6, p: 0.5 });
    for (let i = 1; i <= 10; i++) pts.push({ x: 30 + i * 3, y: 60 - i * 6, p: 0.5 });
    const polys = strokeOutline(pts, { size: 3, thinning: 0.3, taperStart: false, taperEnd: false });
    expect(polys.length).toBe(2);
    expect(finite(polys)).toBe(true);
  });

  it('afinamento reduz o raio nas pontas', () => {
    const r = computeRadii(line(30), { size: 10, thinning: 0, taperStart: true, taperEnd: true });
    expect(r[0]).toBeLessThan(r[15]);
    expect(r[29]).toBeLessThan(r[15]);
  });

  it('subdivide insere pontos em segmentos longos e mantém extremos', () => {
    const pts = line(3, 20);
    const out = subdivide(pts, 5).pts;
    expect(out.length).toBeGreaterThan(pts.length);
    expect(out[0]).toEqual(pts[0]);
    expect(out[out.length - 1]).toEqual(pts[2]);
  });

  it('caligrafia: todos os quadriláteros com a mesma orientação', () => {
    const pts = Array.from({ length: 30 }, (_, i) => ({ x: Math.cos(i / 4) * 30, y: Math.sin(i / 4) * 30, p: 0.5 }));
    const polys = calligraphyPolygons(pts, 8, 0.2);
    const signs = polys.map((poly) => {
      let a = 0;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j].x - poly[i].x) * (poly[j].y + poly[i].y);
      return Math.sign(a);
    }).filter((s) => s !== 0);
    expect(new Set(signs).size).toBe(1);
  });

  it('decimate preserva extremos e arredonda', () => {
    const pts = Array.from({ length: 100 }, (_, i) => ({ x: i * 0.1, y: 0, p: 0.5 }));
    const out = decimate(pts);
    expect(out.length).toBeLessThan(pts.length);
    expect(out[0].x).toBe(0);
    expect(out[out.length - 1].x).toBeCloseTo(9.9);
  });
});
