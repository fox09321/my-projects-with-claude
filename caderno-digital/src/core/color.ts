/** Utilitários de cor (parse, HSV, contraste) e paletas do app. */

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

export function parseColor(input: string): RGBA {
  const s = input.trim().toLowerCase();
  if (s.startsWith('#')) {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length === 6 || h.length === 8) {
      const n = parseInt(h.slice(0, 6), 16);
      if (!Number.isNaN(n)) {
        const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a };
      }
    }
  }
  const m = s.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3 && parts.every((v) => !Number.isNaN(v))) {
      return { r: clamp255(parts[0]), g: clamp255(parts[1]), b: clamp255(parts[2]), a: parts[3] ?? 1 };
    }
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

export function isValidHex(s: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s.trim());
}

export function toHex(c: { r: number; g: number; b: number }): string {
  return '#' + [c.r, c.g, c.b].map((v) => clamp255(v).toString(16).padStart(2, '0')).join('');
}

export function normalizeHex(s: string): string {
  return toHex(parseColor(s));
}

export function withAlpha(color: string, alpha: number): string {
  const c = parseColor(color);
  return `rgba(${c.r},${c.g},${c.b},${Math.max(0, Math.min(1, alpha * c.a))})`;
}

/** Luminância relativa (WCAG). */
export function luminance(color: string): number {
  const { r, g, b } = parseColor(color);
  const lin = (v: number) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export const isDark = (color: string): boolean => luminance(color) < 0.22;

/** Cor de texto (preto/branco) com melhor contraste sobre `bg`. */
export function contrastText(bg: string): string {
  return luminance(bg) > 0.36 ? '#14161c' : '#ffffff';
}

export function mix(a: string, b: string, t: number): string {
  const x = parseColor(a);
  const y = parseColor(b);
  return toHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}

export interface HSV {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

export function rgbToHsv({ r, g, b }: { r: number; g: number; b: number }): HSV {
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

export function hsvToRgb({ h, s, v }: HSV): { r: number; g: number; b: number } {
  const c = v * s;
  const hh = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 1) [r, g, b] = [c, x, 0];
  else if (hh < 2) [r, g, b] = [x, c, 0];
  else if (hh < 3) [r, g, b] = [0, c, x];
  else if (hh < 4) [r, g, b] = [0, x, c];
  else if (hh < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = v - c;
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

/* ------------------------------------------------------------------ */
/* Paletas                                                              */
/* ------------------------------------------------------------------ */

export const DEFAULT_PEN_COLORS = ['#1b1f2a', '#1f4fd1', '#d12a2a', '#16935a', '#8a3ffc', '#f08c00', '#e64980', '#5c3d2e'];
export const DEFAULT_HIGHLIGHTER_COLORS = ['#ffe14d', '#8cf08c', '#ff9ecb', '#7ad7ff', '#ffb35c', '#c7a6ff'];

export const PALETTES: { name: string; colors: string[] }[] = [
  { name: 'Clássicas', colors: ['#000000', '#1b1f2a', '#495057', '#868e96', '#ffffff', '#1f4fd1', '#d12a2a', '#16935a', '#f08c00', '#8a3ffc'] },
  { name: 'Vibrantes', colors: ['#ff1744', '#ff9100', '#ffd600', '#00e676', '#00b0ff', '#2979ff', '#651fff', '#d500f9', '#f50057', '#1de9b6'] },
  { name: 'Pastel', colors: ['#ffadad', '#ffd6a5', '#fdffb6', '#caffbf', '#9bf6ff', '#a0c4ff', '#bdb2ff', '#ffc6ff', '#f1c0e8', '#cfbaf0'] },
  { name: 'Terrosas', colors: ['#5c3d2e', '#8d5b3b', '#b5835a', '#d4a373', '#e9c46a', '#6b705c', '#a5a58d', '#cb997e', '#7f5539', '#386641'] },
  { name: 'Oceano', colors: ['#03045e', '#023e8a', '#0077b6', '#0096c7', '#00b4d8', '#48cae4', '#90e0ef', '#ade8f4', '#2a9d8f', '#264653'] },
];

export const PAPER_COLORS = [
  { name: 'Branco', color: '#ffffff' },
  { name: 'Marfim', color: '#fbf7ea' },
  { name: 'Amarelo', color: '#fff7cc' },
  { name: 'Cinza', color: '#f1f3f5' },
  { name: 'Azul', color: '#eaf2ff' },
  { name: 'Rosa', color: '#ffeef5' },
  { name: 'Verde', color: '#ebf8ee' },
  { name: 'Kraft', color: '#e2c9a0' },
  { name: 'Grafite', color: '#24272e' },
  { name: 'Lousa', color: '#1f3b2d' },
  { name: 'Noite', color: '#141a2e' },
];

export const LINE_COLORS = ['#a9c4ee', '#c9ced6', '#9fd3c7', '#f2b8c6', '#d9c27a', '#7d8597', '#4a5a7a', '#5e7d6a', '#ffffff'];

export const COVER_COLORS = [
  '#2456d6', '#0f9d8a', '#e8553e', '#f2a516', '#8e44d6', '#e64980', '#2f3640', '#3d8b37', '#00a8e8', '#b5651d', '#c2185b', '#6c7a89',
];

export const ACCENT_COLORS = ['#2456d6', '#0f9d8a', '#e8553e', '#f08c00', '#8e44d6', '#e64980', '#3d8b37', '#00a8e8', '#2f3640'];

export const SECTION_COLORS = ['#e8553e', '#f2a516', '#3d8b37', '#00a8e8', '#2456d6', '#8e44d6', '#e64980', '#6c7a89', '#0f9d8a', '#b5651d'];
