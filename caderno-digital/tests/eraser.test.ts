import { describe, expect, it } from 'vitest';
import { eraseCircleFromStroke, strokeHitsCircle } from '../src/core/eraser';
import type { StrokeEl } from '../src/core/types';

const stroke = (n = 21): StrokeEl => ({
  id: 's1', type: 'stroke', kind: 'ballpoint', color: '#000', size: 2, opacity: 1,
  points: Array.from({ length: n }, (_, i) => ({ x: i * 5, y: 0, p: 0.5 })),
});

describe('borracha', () => {
  it('não toca → null (sem alteração)', () => {
    expect(eraseCircleFromStroke(stroke(), { x: 50, y: 50 }, 5)).toBeNull();
  });

  it('apagar o meio divide o traço em dois, cortando na circunferência', () => {
    const out = eraseCircleFromStroke(stroke(), { x: 50, y: 0 }, 5)!;
    expect(out).toHaveLength(2);
    const [a, b] = out;
    const r = 5 + 2 * 0.35;
    expect(a.points[a.points.length - 1].x).toBeCloseTo(50 - r);
    expect(b.points[0].x).toBeCloseTo(50 + r);
    expect(a.cutEnd).toBe(true);
    expect(a.cutStart).toBeFalsy();
    expect(b.cutStart).toBe(true);
    expect(new Set([a.id, b.id, 's1']).size).toBe(3);
  });

  it('apagar a ponta mantém um pedaço', () => {
    const out = eraseCircleFromStroke(stroke(), { x: 0, y: 0 }, 6)!;
    expect(out).toHaveLength(1);
    expect(out[0].points[0].x).toBeGreaterThan(6);
  });

  it('círculo grande apaga tudo', () => {
    expect(eraseCircleFromStroke(stroke(), { x: 50, y: 0 }, 200)).toEqual([]);
  });

  it('strokeHitsCircle considera a espessura', () => {
    expect(strokeHitsCircle(stroke(), { x: 10, y: 4.5 }, 3.6)).toBe(true);
    expect(strokeHitsCircle(stroke(), { x: 10, y: 10 }, 3)).toBe(false);
  });
});
