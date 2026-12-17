import type { ID, ImageEl, Notebook, Page, PageElement, PenKind, ShapeEl, ShapeKind, StrokeEl, StrokePoint, TextEl, TextStyle } from '../core/types';
import { uid } from '../core/geometry';
import { DEFAULT_BACKGROUND, DEFAULT_TEXT_STYLE, PAGE_SIZES, PAPER_PRESETS } from '../core/presets';
import { starPoints } from '../core/shapes';
import { measureTextLayout } from '../render/renderer';
import type { Repository } from '../storage/repository';
import { canvasToBlob, storeAsset } from '../storage/assets';
import { labelSticker } from './stickers';

/* ------------------------------------------------------------------ */
/* Pequenos construtores de elementos                                   */
/* ------------------------------------------------------------------ */

function text(x: number, y: number, w: number, value: string, style: Partial<TextStyle> = {}, rotation = 0): TextEl {
  const base = { ...DEFAULT_TEXT_STYLE, ...style, text: value, w };
  return { id: uid(), type: 'text', x, y, h: measureTextLayout(base).height, rotation, ...base };
}

function stroke(points: [number, number, number?][], kind: PenKind, color: string, size: number, opacity = 1, taper?: boolean): StrokeEl {
  const pts: StrokePoint[] = points.map(([x, y, p]) => ({ x, y, p: p ?? 0.5 }));
  return { id: uid(), type: 'stroke', kind, points: pts, color, size, opacity, taper };
}

function shape(kind: ShapeKind, x: number, y: number, w: number, h: number, stroke: string, fill: string | null = null, extra: Partial<ShapeEl> = {}): ShapeEl {
  return { id: uid(), type: 'shape', shape: kind, x, y, w, h, rotation: 0, stroke, strokeWidth: 3, fill, fillOpacity: 0.35, dash: 'solid', ...extra };
}

/** Ruído determinístico para os rabiscos parecerem feitos à mão (sempre iguais). */
function jitter(seed: number) {
  let s = seed;
  return (amp: number) => {
    s = (s * 16807) % 2147483647;
    return ((s / 2147483647) * 2 - 1) * amp;
  };
}

function wave(x0: number, x1: number, y: number, amp: number, period: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let x = x0; x <= x1; x += 4) out.push([x, y + Math.sin((x - x0) / period) * amp, 0.35 + 0.4 * Math.sin(((x - x0) / (x1 - x0)) * Math.PI)]);
  return out;
}

function loop(cx: number, cy: number, rx: number, ry: number, seed: number): [number, number, number][] {
  const j = jitter(seed);
  const out: [number, number, number][] = [];
  const turns = 1.12;
  const n = 70;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * turns * Math.PI * 2 - 2.2;
    const grow = 1 + (i / n) * 0.06;
    out.push([cx + Math.cos(t) * rx * grow + j(1.2), cy + Math.sin(t) * ry * grow + j(1.2), 0.45 + j(0.08)]);
  }
  return out;
}

function starDoodle(x: number, y: number, size: number, seed: number): [number, number, number][] {
  const j = jitter(seed);
  const pts = starPoints(size, size);
  const out: [number, number, number][] = [];
  const all = [...pts, pts[0], pts[1]];
  for (let i = 0; i < all.length - 1; i++) {
    const [ax, ay] = all[i];
    const [bx, by] = all[i + 1];
    for (let t = 0; t < 1; t += 0.2) out.push([x + ax + (bx - ax) * t + j(0.8), y + ay + (by - ay) * t + j(0.8), 0.5]);
  }
  return out;
}

async function stickerImage(repo: Repository, label: string, color: string, x: number, y: number, maxW: number, rotation: number): Promise<ImageEl | null> {
  try {
    const c = labelSticker(label, color, 'pill');
    if (!c) return null;
    const blob = await canvasToBlob(c, 'image/png');
    const asset = await storeAsset(repo, blob, c.width, c.height);
    const s = Math.min(1, maxW / c.width);
    return { id: uid(), type: 'image', assetId: asset.id, x, y, w: c.width * s, h: c.height * s, rotation, sticker: true };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */

/**
 * Caderno de boas-vindas: um tour "mostrando, não contando" — as próprias páginas usam
 * caneta, marca-texto, formas, post-it, etiqueta e diferentes papéis.
 */
export async function createWelcomeNotebook(repo: Repository): Promise<Notebook> {
  const now = Date.now();
  const nbId: ID = uid();
  const a4 = PAGE_SIZES[0];
  const blue = '#1f4fd1';
  const ink = '#1b1f2a';
  const X = 100;

  /* Página 1 — boas-vindas */
  const p1: PageElement[] = [
    text(X, 72, 560, 'Olá! Este é o seu caderno.', { font: 'pacifico', fontSize: 40, color: blue }),
    stroke(wave(X + 4, X + 470, 148, 3.2, 11), 'brush', '#e64980', 4, 1, true),
    text(X, 186, 600, 'Escreva à mão com o dedo ou a caneta, ou digite pelo teclado. Tudo fica salvo sozinho, neste aparelho, e funciona sem internet.', { font: 'caveat', fontSize: 28, color: ink }),
  ];
  const tips = [
    '✏️  Caneta: 8 pontas (esferográfica, tinteiro, pincel, lápis, giz, marcador, caligrafia e neon). Toque de novo no ícone ativo para ver todas as opções.',
    '🖍️  Marca-texto translúcido com modo “reto” para grifar.',
    '⌨️  Texto: ferramenta T, toque na página e digite. Fontes manuscritas, cores e fundo de post-it.',
    '🖼️  Fotos da galeria/câmera, colar (Ctrl+V) ou arrastar. Faça stickers com recorte e contorno!',
    '📄  Papel: pautado, quadriculado, pontilhado, milimetrado, planner… e até foto de fundo.',
    '🤏  Pinça = zoom · 2 dedos = desfazer · 3 dedos = refazer.',
  ];
  let y = 300;
  for (const t of tips) {
    const el = text(X, y, 590, t, { fontSize: 19, color: '#2b303b' });
    p1.push(el);
    y += el.h + 14;
  }
  // grifo de marca-texto sob a primeira dica
  p1.push(stroke([[X - 2, 312], [X + 236, 312]], 'highlighter', '#ffe14d', 22, 0.45));
  // post-it inclinado + seta apontando para ele
  const note = text(470, y + 46, 236, 'Dica: pare a caneta no fim do traço por meio segundo e ele vira uma reta perfeita!', { font: 'patrick', fontSize: 22, color: '#5c3d00', background: '#fff3a3' }, -0.05);
  p1.push(note);
  p1.push(shape('arrow', 300, y + 70, 150, 40, '#e8553e', null, { strokeWidth: 3.5 }));
  p1.push(stroke(loop(X + 120, y + 88, 120, 34, 11), 'ballpoint', '#e8553e', 2.2));
  p1.push(text(X + 26, y + 70, 200, 'experimente!', { font: 'caveat', fontSize: 34, color: '#e8553e', bold: true }));
  p1.push(stroke(starDoodle(640, 66, 56, 5), 'marker', '#f2a516', 3.4));
  const lbl = await stickerImage(repo, 'IMPORTANTE', '#e8553e', 520, 980, 190, -0.07);
  if (lbl) p1.push(lbl);

  /* Página 2 — canetas e formas */
  const p2: PageElement[] = [text(X, 54, 560, 'Pontas de caneta', { font: 'pacifico', fontSize: 34, color: '#0f9d8a' })];
  const kinds: [PenKind, string, string, number][] = [
    ['ballpoint', 'esferográfica', ink, 2.2],
    ['fountain', 'tinteiro', blue, 3.2],
    ['brush', 'pincel', '#8e44d6', 9],
    ['pencil', 'lápis', '#495057', 2.6],
    ['crayon', 'giz de cera', '#e8553e', 8],
    ['marker', 'marcador', '#2f9e44', 6],
    ['calligraphy', 'caligrafia', '#5c3d2e', 7],
    ['neon', 'neon', '#ff2d95', 4],
  ];
  kinds.forEach(([k, label, color, size], i) => {
    const yy = 150 + i * 64;
    const pts: [number, number, number][] = [];
    for (let t = 0; t <= 1.0001; t += 0.02) pts.push([X + 170 + t * 300, yy + Math.sin(t * Math.PI * 2.2) * 14, 0.3 + 0.55 * Math.sin(t * Math.PI)]);
    p2.push(text(X, yy - 16, 160, label, { font: 'caveat', fontSize: 26, color: '#2b303b' }));
    p2.push(stroke(pts, k, color, size, 1, k === 'brush'));
  });
  p2.push(text(X, 690, 560, 'Formas', { font: 'pacifico', fontSize: 34, color: '#0f9d8a' }));
  p2.push(shape('roundRect', X, 770, 150, 100, '#1c7ed6', '#a5d8ff', { fillOpacity: 0.5 }));
  p2.push(shape('ellipse', X + 190, 770, 120, 100, '#e64980', '#ffd1dc', { fillOpacity: 0.6 }));
  p2.push(shape('star', X + 350, 760, 120, 116, '#f2a516', '#ffe066', { fillOpacity: 0.7 }));
  p2.push(shape('heart', X + 500, 770, 104, 96, '#e8553e', '#ff8787', { fillOpacity: 0.55 }));
  p2.push(shape('speech', X + 20, 910, 240, 120, '#495057', '#ffffff', { fillOpacity: 1, dash: 'dashed', strokeWidth: 2.5 }));
  p2.push(text(X + 44, 936, 196, 'Balão de fala com texto por cima 💬', { font: 'patrick', fontSize: 21, color: '#2b303b' }));
  p2.push(shape('doubleArrow', X + 300, 990, 260, 0, '#0f9d8a', null, { strokeWidth: 3 }));

  /* Página 3 — organização (pontilhado) */
  const p3: PageElement[] = [
    text(80, 64, 600, 'Organize do seu jeito', { font: 'pacifico', fontSize: 34, color: '#3d8b37' }),
    text(80, 140, 620, 'Cada caderno tem seções (como as matérias de um fichário). No painel de páginas você cria seções coloridas, marca páginas favoritas, busca por texto, duplica e reordena arrastando.', { fontSize: 20, color: '#2b303b' }),
    text(80, 260, 620, 'Na biblioteca: pastas, favoritos, capas personalizadas (cor, padrão ou foto) e lixeira com restauração.', { fontSize: 20, color: '#2b303b' }),
    text(80, 360, 260, 'Lista de hoje', { font: 'caveat', fontSize: 34, bold: true, color: '#3d8b37' }),
  ];
  ['Personalizar a capa', 'Trocar o papel', 'Criar um sticker', 'Exportar em PDF'].forEach((t, i) => {
    const yy = 420 + i * 48;
    p3.push(shape('roundRect', 84, yy, 26, 26, '#3d8b37', null, { strokeWidth: 2.5 }));
    p3.push(text(126, yy - 6, 400, t, { font: 'caveat', fontSize: 30, color: ink }));
    if (i === 0) p3.push(stroke([[88, yy + 13, 0.5], [96, yy + 21, 0.6], [112, yy - 2, 0.6]], 'marker', '#3d8b37', 3.4));
  });
  p3.push(text(430, 640, 280, 'Exporte em PDF, PNG ou faça backup para levar ao notebook ou ao tablet.', { font: 'patrick', fontSize: 22, color: '#1b3a5c', background: '#cdeefd' }, 0.04));

  const sec1 = { id: uid(), title: 'Comece aqui', color: '#2456d6', pageIds: [] as ID[] };
  const sec2 = { id: uid(), title: 'Organização', color: '#3d8b37', pageIds: [] as ID[] };
  const mk = (elements: PageElement[], bgIndex: number, bookmarked = false): Page => ({
    id: uid(),
    notebookId: nbId,
    background: PAPER_PRESETS[bgIndex]?.bg ?? DEFAULT_BACKGROUND,
    elements,
    bookmarked: bookmarked || undefined,
    updatedAt: now,
  });
  const pages = [mk(p1, 0, true), mk(p2, 1), mk(p3, 2)];
  sec1.pageIds.push(pages[0].id, pages[1].id);
  sec2.pageIds.push(pages[2].id);

  const nb: Notebook = {
    id: nbId,
    title: 'Bem-vindo(a) ao Caderno',
    cover: { color: '#2456d6', pattern: 'dots', imageAssetId: null },
    pageSize: { w: a4.w, h: a4.h },
    defaultBackground: DEFAULT_BACKGROUND,
    sections: [sec1, sec2],
    folderId: null,
    favorite: true,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await repo.putPages(pages);
  await repo.putNotebook(nb);
  return nb;
}
