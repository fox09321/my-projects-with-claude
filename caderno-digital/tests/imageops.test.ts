import { describe, expect, it } from 'vitest';
import { alphaBounds, distanceTransform, floodSelect, outlineLayer, whiteToAlpha } from '../src/core/imageops';

function img(w: number, h: number, fill: (x: number, y: number) => [number, number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(fill(x, y), (y * w + x) * 4);
  return { data, width: w, height: h };
}

describe('processamento de imagem', () => {
  it('distanceTransform é euclidiana exata', () => {
    const w = 9, h = 9;
    const inside = new Uint8Array(w * h);
    inside[4 * w + 4] = 1;
    const d = distanceTransform(inside, w, h);
    expect(d[4 * w + 4]).toBe(0);
    expect(d[4 * w + 7]).toBe(9);
    expect(d[7 * w + 8]).toBe(9 + 16);
  });

  it('outlineLayer cria borda ao redor do objeto', () => {
    const src = img(20, 20, (x, y) => (x >= 8 && x < 12 && y >= 8 && y < 12 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const out = outlineLayer(src, 3, [255, 255, 255]);
    const a = (x: number, y: number) => out.data[(y * 20 + x) * 4 + 3];
    expect(a(10, 10)).toBe(255);
    expect(a(6, 10)).toBe(255); // 2px fora
    expect(a(2, 10)).toBe(0); // longe
  });

  it('floodSelect contíguo não atravessa barreiras', () => {
    // fundo branco com uma linha preta vertical no meio
    const im = img(10, 4, (x) => (x === 5 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    const removed = new Uint8Array(40);
    const n = floodSelect(im, removed, 0, 0, 10, true);
    expect(n).toBe(5 * 4);
    expect(removed[9]).toBe(0);
    const all = new Uint8Array(40);
    expect(floodSelect(im, all, 0, 0, 10, false)).toBe(9 * 4);
  });

  it('whiteToAlpha deixa branco transparente e preto opaco', () => {
    const im = img(2, 1, (x) => (x === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const m = whiteToAlpha(im, 20);
    expect(m[0]).toBe(0);
    expect(m[1]).toBe(255);
  });

  it('alphaBounds', () => {
    const im = img(10, 10, (x, y) => (x >= 2 && x <= 4 && y >= 3 && y <= 7 ? [0, 0, 0, 255] : [0, 0, 0, 0]));
    expect(alphaBounds(im)).toEqual({ x: 2, y: 3, w: 3, h: 5 });
  });
});
