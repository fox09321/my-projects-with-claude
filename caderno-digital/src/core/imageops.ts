/**
 * Processamento de imagem puro (sem DOM) usado pelo criador de stickers.
 * Trabalha sobre estruturas no formato de ImageData: { data: RGBA bytes, width, height }.
 */

export interface PixelData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const INF = 1e20;

/**
 * Transformada de distância euclidiana exata (Felzenszwalb & Huttenlocher, 2004), O(n).
 * Entrada: `inside[i] = 1` para pixels do objeto. Saída: distância² até o pixel do objeto mais próximo.
 * Usada para gerar o contorno branco dos stickers com espessura uniforme e bordas arredondadas.
 */
export function distanceTransform(inside: Uint8Array, width: number, height: number): Float32Array {
  const n = Math.max(width, height);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const grid = new Float64Array(width * height);
  for (let i = 0; i < grid.length; i++) grid[i] = inside[i] ? 0 : INF;

  const edt1d = (len: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };

  // colunas
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = grid[y * width + x];
    edt1d(height);
    for (let y = 0; y < height; y++) grid[y * width + x] = d[y];
  }
  // linhas
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) f[x] = grid[row + x];
    edt1d(width);
    for (let x = 0; x < width; x++) grid[row + x] = d[x];
  }
  return Float32Array.from(grid);
}

/**
 * Camada de contorno: pixels a até `thickness` px do objeto (alpha ≥ 50%) recebem a cor da borda,
 * com 1px de anti-aliasing. Retorna uma nova PixelData (mesmo tamanho).
 */
export function outlineLayer(src: PixelData, thickness: number, rgb: [number, number, number]): PixelData {
  const { width, height, data } = src;
  const inside = new Uint8Array(width * height);
  for (let i = 0; i < inside.length; i++) inside[i] = data[i * 4 + 3] >= 128 ? 1 : 0;
  const dist2 = distanceTransform(inside, width, height);
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < inside.length; i++) {
    const dd = Math.sqrt(dist2[i]);
    const a = Math.max(0, Math.min(1, thickness + 0.5 - dd));
    if (a <= 0) continue;
    out[i * 4] = rgb[0];
    out[i * 4 + 1] = rgb[1];
    out[i * 4 + 2] = rgb[2];
    out[i * 4 + 3] = Math.round(a * 255);
  }
  return { data: out, width, height };
}

const colorDist = (d: Uint8ClampedArray, i: number, r: number, g: number, b: number): number => {
  const dr = d[i] - r;
  const dg = d[i + 1] - g;
  const db = d[i + 2] - b;
  // pesos aproximam a percepção humana (verde pesa mais)
  return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
};

/**
 * "Varinha mágica": marca em `removed` os pixels parecidos com a cor da semente.
 * contiguous = true → só a região conectada (flood fill com pilha explícita, sem recursão).
 * tolerance ∈ [0, 100].
 */
export function floodSelect(img: PixelData, removed: Uint8Array, sx: number, sy: number, tolerance: number, contiguous = true): number {
  const { width, height, data } = img;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  if (x0 < 0 || y0 < 0 || x0 >= width || y0 >= height) return 0;
  const si = (y0 * width + x0) * 4;
  const r = data[si];
  const g = data[si + 1];
  const b = data[si + 2];
  const limit = (tolerance / 100) * 255;
  let count = 0;
  const match = (p: number) => data[p * 4 + 3] > 0 && colorDist(data, p * 4, r, g, b) <= limit;

  if (!contiguous) {
    for (let p = 0; p < width * height; p++) {
      if (!removed[p] && match(p)) {
        removed[p] = 1;
        count++;
      }
    }
    return count;
  }

  const visited = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  let top = 0;
  stack[top++] = y0 * width + x0;
  visited[y0 * width + x0] = 1;
  while (top > 0) {
    const p = stack[--top];
    if (!match(p)) continue;
    if (!removed[p]) {
      removed[p] = 1;
      count++;
    }
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0 && !visited[p - 1]) (visited[p - 1] = 1), (stack[top++] = p - 1);
    if (x < width - 1 && !visited[p + 1]) (visited[p + 1] = 1), (stack[top++] = p + 1);
    if (y > 0 && !visited[p - width]) (visited[p - width] = 1), (stack[top++] = p - width);
    if (y < height - 1 && !visited[p + width]) (visited[p + width] = 1), (stack[top++] = p + width);
  }
  return count;
}

/** Remove o fundo a partir das bordas (cantos e meios das laterais) — bom para fotos com fundo liso. */
export function removeBorderBackground(img: PixelData, removed: Uint8Array, tolerance: number): number {
  const { width: w, height: h } = img;
  const seeds: [number, number][] = [
    [0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1],
    [w >> 1, 0], [w >> 1, h - 1], [0, h >> 1], [w - 1, h >> 1],
  ];
  let total = 0;
  for (const [x, y] of seeds) if (!removed[y * w + x]) total += floodSelect(img, removed, x, y, tolerance, true);
  return total;
}

/**
 * Remove "papel branco": transparência gradual pela luminância.
 * Ótimo para transformar desenhos feitos no papel (fotografados) em stickers.
 * Retorna um multiplicador de alpha (0..255) por pixel.
 */
export function whiteToAlpha(img: PixelData, strength: number): Uint8Array {
  const { data, width, height } = img;
  const out = new Uint8Array(width * height);
  const hi = 252 - strength * 1.1;
  const lo = hi - 46;
  for (let p = 0; p < out.length; p++) {
    const i = p * 4;
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const t = lum >= hi ? 0 : lum <= lo ? 1 : (hi - lum) / (hi - lo);
    out[p] = Math.round(t * 255);
  }
  return out;
}

/** Suaviza uma máscara binária (0/1) → alpha 0..255 com blur 3×3 (bordas anti-serrilhadas). */
export function featherMask(keep: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          sum += keep[yy * width + xx];
          cnt++;
        }
      }
      out[y * width + x] = Math.round((sum / cnt) * 255);
    }
  }
  return out;
}

/** Retângulo que contém os pixels com alpha > threshold (ou null se vazio). */
export function alphaBounds(img: PixelData, threshold = 8): { x: number; y: number; w: number; h: number } | null {
  const { data, width, height } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
