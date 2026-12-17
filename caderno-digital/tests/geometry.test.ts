import { describe, expect, it } from 'vitest';
import {
  boxAABB, matApply, matAround, matMul, matRotate, matScale, matTranslate, pointInBox, pointInPolygon,
  rectUnion, rotateAround, segmentCircleInterval, uid, distToSegment2,
} from '../src/core/geometry';

describe('geometry', () => {
  it('uid gera ids alfanuméricos únicos', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => uid()));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(id).toMatch(/^[0-9a-z]{14}$/);
  });

  it('segmentCircleInterval: atravessa, tangencia e erra', () => {
    const hit = segmentCircleInterval({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, 2);
    expect(hit).not.toBeNull();
    expect(hit![0]).toBeCloseTo(0.3);
    expect(hit![1]).toBeCloseTo(0.7);
    expect(segmentCircleInterval({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }, 2)).toBeNull();
    // segmento inteiro dentro
    expect(segmentCircleInterval({ x: 4, y: 0 }, { x: 6, y: 0 }, { x: 5, y: 0 }, 3)).toEqual([0, 1]);
    // círculo depois do fim do segmento
    expect(segmentCircleInterval({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 5, y: 0 }, 1)).toBeNull();
  });

  it('distToSegment2', () => {
    expect(distToSegment2({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(9);
    expect(distToSegment2({ x: -3, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(25);
  });

  it('pointInPolygon', () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(false);
  });

  it('caixa rotacionada: AABB e ponto dentro', () => {
    const b = { x: 0, y: 0, w: 10, h: 2, rotation: Math.PI / 2 };
    const r = boxAABB(b);
    expect(r.w).toBeCloseTo(2);
    expect(r.h).toBeCloseTo(10);
    expect(pointInBox({ x: 5, y: 4 }, b)).toBe(true);
    expect(pointInBox({ x: 9, y: 1 }, b)).toBe(false);
  });

  it('matrizes: composição e rotação em torno de um ponto', () => {
    const m = matMul(matTranslate(10, 0), matScale(2));
    expect(matApply(m, { x: 1, y: 1 })).toEqual({ x: 12, y: 2 });
    const r = matAround({ x: 5, y: 5 }, matRotate(Math.PI / 2));
    const p = matApply(r, { x: 10, y: 5 });
    expect(p.x).toBeCloseTo(5);
    expect(p.y).toBeCloseTo(10);
    const q = rotateAround({ x: 10, y: 5 }, { x: 5, y: 5 }, Math.PI / 2);
    expect(q.x).toBeCloseTo(p.x);
    expect(q.y).toBeCloseTo(p.y);
  });

  it('rectUnion', () => {
    expect(rectUnion({ x: 0, y: 0, w: 1, h: 1 }, { x: 2, y: 3, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 3, h: 4 });
  });
});
