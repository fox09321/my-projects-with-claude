import type { StickerRecord, Vec } from '../core/types';
import { clamp, uid } from '../core/geometry';
import { contrastText, parseColor } from '../core/color';
import { heartPath, roundRectPath, starPoints, type PathSink } from '../core/shapes';
import { alphaBounds, featherMask, floodSelect, outlineLayer, removeBorderBackground, whiteToAlpha, type PixelData } from '../core/imageops';
import { canvasToBlob, loadImageElement, storeAsset } from '../storage/assets';
import type { NotebookView } from './notebook-view';
import { h, icon, isNarrow, nodes, pickFiles } from './dom';
import type { IconName } from './icons';
import { closeAllPopovers, openDialog, toast, togglePopover } from './overlay';
import { section, seg, slider, swatches, toggle } from './controls';
import { assetUrl, shapeIcon } from './visuals';

/* ================================================================== */
/* Utilitários de canvas                                               */
/* ================================================================== */

function canvas(w: number, hh: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(hh));
  return c;
}

const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;

/** Contorno de sticker (distância euclidiana exata) atrás do objeto. Mesmo tamanho da entrada. */
function withOutline(obj: HTMLCanvasElement, width: number, color: string): HTMLCanvasElement {
  const out = canvas(obj.width, obj.height);
  const octx = out.getContext('2d')!;
  const rgb = parseColor(color);
  const layer = outlineLayer(ctx2d(obj).getImageData(0, 0, obj.width, obj.height), width, [rgb.r, rgb.g, rgb.b]);
  const id = octx.createImageData(obj.width, obj.height);
  id.data.set(layer.data);
  octx.putImageData(id, 0, 0);
  octx.drawImage(obj, 0, 0);
  return out;
}

/**
 * Acabamento final: recorta no conteúdo, aplica contorno e sombra e limita o tamanho.
 * Retorna null se não sobrou nenhum pixel visível.
 */
function finishSticker(src: HTMLCanvasElement, o: { outline: string | null; width: number; shadow: boolean; max?: number }): HTMLCanvasElement | null {
  const b = alphaBounds(ctx2d(src).getImageData(0, 0, src.width, src.height), 10);
  if (!b) return null;
  const ow = o.outline ? Math.max(0, o.width) : 0;
  const m = Math.ceil(ow) + 2;
  const obj = canvas(b.w + m * 2, b.h + m * 2);
  obj.getContext('2d')!.drawImage(src, b.x, b.y, b.w, b.h, m, m, b.w, b.h);
  const styled = o.outline && ow > 0 ? withOutline(obj, ow, o.outline) : obj;
  const sp = o.shadow ? 16 : 0;
  let out = canvas(styled.width + sp * 2, styled.height + sp * 2);
  const octx = out.getContext('2d')!;
  if (o.shadow) {
    octx.shadowColor = 'rgba(0,0,0,0.28)';
    octx.shadowBlur = 10;
    octx.shadowOffsetY = 4;
  }
  octx.drawImage(styled, sp, sp - (o.shadow ? 3 : 0));
  const max = o.max ?? 720;
  const big = Math.max(out.width, out.height);
  if (big > max) {
    const k = max / big;
    const r = canvas(out.width * k, out.height * k);
    const rctx = r.getContext('2d')!;
    rctx.imageSmoothingQuality = 'high';
    rctx.drawImage(out, 0, 0, r.width, r.height);
    out = r;
  }
  return out;
}

async function saveCanvasAsset(view: NotebookView, c: HTMLCanvasElement) {
  const blob = await canvasToBlob(c, 'image/png');
  return storeAsset(view.app.repo, blob, c.width, c.height);
}

async function insertCanvasSticker(view: NotebookView, c: HTMLCanvasElement | null, maxSide: number): Promise<void> {
  if (!c) return;
  try {
    const asset = await saveCanvasAsset(view, c);
    closeAllPopovers();
    view.editor.insertImageAsset(asset, { sticker: true, maxSide });
  } catch (e) {
    toast((e as Error).message || 'Não foi possível criar o sticker.', { error: true });
  }
}

/* ================================================================== */
/* Emojis, etiquetas e fitas washi (gerados na hora)                   */
/* ================================================================== */

const EMOJI_GROUPS: { name: string; list: string }[] = [
  { name: 'Carinhas', list: '😀 😂 🥰 😍 😎 🤓 🥳 😴 🤔 😅 😭 😡 🤯 🥺 😇 🙃' },
  { name: 'Estudos', list: '📚 📖 ✏️ 📝 📌 📎 🎓 🧠 💡 🔬 🧪 🧮 📐 📅 ⏰ ✅' },
  { name: 'Natureza', list: '🌸 🌻 🌈 ⭐ 🌙 ☀️ 🍀 🌵 🍓 🍉 🐱 🐶 🦋 🐝 🐼 🦄' },
  { name: 'Símbolos', list: '❤️ 💜 💙 💚 💛 🧡 ✨ 🔥 💯 ⚡ 🎉 🎈 🏆 🎵 💬 ❗' },
];

function emojiCanvas(emoji: string): HTMLCanvasElement {
  const size = 300;
  const c = canvas(size, size);
  const ctx = c.getContext('2d')!;
  ctx.font = `${Math.round(size * 0.72)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, size / 2, size / 2 + size * 0.04);
  return c;
}

export type LabelStyle = 'pill' | 'tag' | 'stamp';
const LABELS: { text: string; color: string }[] = [
  { text: 'IMPORTANTE', color: '#e8553e' },
  { text: 'REVISAR', color: '#f08c00' },
  { text: 'PROVA', color: '#8e44d6' },
  { text: 'FEITO ✓', color: '#2f9e44' },
  { text: 'DÚVIDA?', color: '#1c7ed6' },
  { text: 'LEMBRETE', color: '#f2c200' },
  { text: 'TAREFA', color: '#0f9d8a' },
  { text: 'URGENTE', color: '#e64980' },
  { text: 'RESUMO', color: '#495057' },
  { text: 'FÓRMULA', color: '#5c7cfa' },
];
const LABEL_COLORS = ['#e8553e', '#f08c00', '#f2c200', '#2f9e44', '#0f9d8a', '#1c7ed6', '#5c7cfa', '#8e44d6', '#e64980', '#495057'];

export function labelCanvas(text: string, color: string, style: LabelStyle): HTMLCanvasElement {
  const fs = 60;
  const font = `800 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const meas = canvas(1, 1).getContext('2d')!;
  meas.font = font;
  const tw = meas.measureText(text).width;
  const padX = fs * 0.55;
  const padY = fs * 0.36;
  const notch = style === 'tag' ? fs * 0.75 : 0;
  const w = Math.ceil(tw + padX * 2 + notch);
  const hh = Math.ceil(fs + padY * 2);
  const m = 8;
  const c = canvas(w + m * 2, hh + m * 2);
  const ctx = c.getContext('2d')!;
  ctx.translate(m, m);
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const tx = notch + (w - notch) / 2;
  if (style === 'pill') {
    const p = new Path2D();
    roundRectPath(p, 0, 0, w, hh, hh / 2);
    ctx.fillStyle = color;
    ctx.fill(p);
    ctx.fillStyle = contrastText(color);
    ctx.fillText(text, tx, hh / 2 + fs * 0.04);
  } else if (style === 'tag') {
    const p = new Path2D();
    const r = 10;
    p.moveTo(notch, 0);
    p.lineTo(w - r, 0);
    p.quadraticCurveTo(w, 0, w, r);
    p.lineTo(w, hh - r);
    p.quadraticCurveTo(w, hh, w - r, hh);
    p.lineTo(notch, hh);
    p.lineTo(0, hh / 2);
    p.closePath();
    ctx.fillStyle = color;
    ctx.fill(p);
    // furinho da etiqueta
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(notch * 0.62, hh / 2, fs * 0.13, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = contrastText(color);
    ctx.fillText(text, tx, hh / 2 + fs * 0.04);
  } else {
    // carimbo: borda dupla + tinta falhada
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 7;
    const p = new Path2D();
    roundRectPath(p, 4, 4, w - 8, hh - 8, 14);
    ctx.stroke(p);
    ctx.lineWidth = 2.5;
    const p2 = new Path2D();
    roundRectPath(p2, 13, 13, w - 26, hh - 26, 8);
    ctx.stroke(p2);
    ctx.fillText(text, tx, hh / 2 + fs * 0.04);
    ctx.globalCompositeOperation = 'destination-out';
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < (w * hh) / 90; i++) {
      ctx.globalAlpha = 0.25 + rnd() * 0.6;
      ctx.beginPath();
      ctx.arc(rnd() * w, rnd() * hh, 0.6 + rnd() * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  return c;
}

/** Etiqueta pronta (com contorno branco e sombra), usada também no caderno de boas-vindas. */
export function labelSticker(text: string, color: string, style: LabelStyle = 'pill'): HTMLCanvasElement | null {
  return finishSticker(labelCanvas(text, color, style), { outline: style === 'stamp' ? null : '#ffffff', width: 7, shadow: style !== 'stamp', max: 900 });
}

type TapePattern = 'plain' | 'dots' | 'stripes' | 'grid' | 'hearts' | 'zigzag';
const TAPES: { color: string; pattern: TapePattern }[] = [
  { color: '#ffb3c7', pattern: 'dots' },
  { color: '#a5d8ff', pattern: 'stripes' },
  { color: '#b2f2bb', pattern: 'grid' },
  { color: '#ffe066', pattern: 'plain' },
  { color: '#d0bfff', pattern: 'hearts' },
  { color: '#ffc078', pattern: 'zigzag' },
  { color: '#e9ecef', pattern: 'stripes' },
  { color: '#96f2d7', pattern: 'dots' },
  { color: '#f783ac', pattern: 'hearts' },
  { color: '#c5f6fa', pattern: 'grid' },
];

/** Fita adesiva decorativa (washi tape) semitransparente com bordas serrilhadas. */
export function tapeCanvas(color: string, pattern: TapePattern, w = 640, hh = 120): HTMLCanvasElement {
  const c = canvas(w, hh);
  const ctx = c.getContext('2d')!;
  const teeth = 10;
  const tw = hh * 0.08;
  const path = new Path2D();
  path.moveTo(tw, 0);
  path.lineTo(w - tw, 0);
  for (let i = 0; i <= teeth; i++) path.lineTo(w - (i % 2 ? 0 : tw), (i / teeth) * hh);
  path.lineTo(tw, hh);
  for (let i = teeth; i >= 0; i--) path.lineTo(i % 2 ? 0 : tw, (i / teeth) * hh);
  path.closePath();
  ctx.save();
  ctx.clip(path);
  ctx.globalAlpha = 0.86;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, hh);
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  const u = hh / 120;
  switch (pattern) {
    case 'dots':
      for (let y = 14 * u, row = 0; y < hh; y += 26 * u, row++) for (let x = (row % 2 ? 26 : 13) * u; x < w; x += 26 * u) {
        ctx.beginPath();
        ctx.arc(x, y, 5.5 * u, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    case 'stripes':
      ctx.lineWidth = 13 * u;
      for (let x = -hh; x < w + hh; x += 36 * u) {
        ctx.beginPath();
        ctx.moveTo(x, hh);
        ctx.lineTo(x + hh, 0);
        ctx.stroke();
      }
      break;
    case 'grid':
      ctx.lineWidth = 2.5 * u;
      for (let x = 0; x < w; x += 22 * u) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, hh);
        ctx.stroke();
      }
      for (let y = 0; y < hh; y += 22 * u) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      break;
    case 'hearts':
      for (let y = 10 * u, row = 0; y < hh - 10 * u; y += 46 * u, row++) for (let x = (row % 2 ? 36 : 12) * u; x < w; x += 48 * u) {
        const p = new Path2D();
        heartPath(p, 22 * u, 20 * u, x, y);
        ctx.fill(p);
      }
      break;
    case 'zigzag': {
      ctx.lineWidth = 7 * u;
      for (const y0 of [hh * 0.3, hh * 0.7]) {
        ctx.beginPath();
        for (let x = 0, i = 0; x < w + 20; x += 18 * u, i++) {
          const y = y0 + (i % 2 ? -9 : 9) * u;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      break;
    }
    case 'plain': {
      // fibras do papel japonês
      ctx.globalAlpha = 0.12;
      let seed = 3;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      ctx.lineWidth = 1;
      for (let i = 0; i < w / 3; i++) {
        const x = rnd() * w;
        const y = rnd() * hh;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + (rnd() - 0.5) * 30, y + (rnd() - 0.5) * 8);
        ctx.stroke();
      }
      break;
    }
  }
  ctx.restore();
  return c;
}

/* ================================================================== */
/* Painel de stickers                                                  */
/* ================================================================== */

type PanelTab = 'mine' | 'emoji' | 'labels' | 'tapes';
let lastTab: PanelTab = 'mine';
let labelStyle: LabelStyle = 'pill';

async function insertSaved(view: NotebookView, s: StickerRecord): Promise<void> {
  const asset = await view.app.repo.getAsset(s.assetId);
  if (!asset) return toast('A imagem deste sticker não foi encontrada.', { error: true });
  closeAllPopovers();
  view.editor.insertImageAsset(asset, { sticker: true, maxSide: 220 });
}

export function openStickerPanel(view: NotebookView, anchor: HTMLElement): void {
  togglePopover(
    anchor,
    () => {
      const content = h('div', { class: 'sp-content' });
      const render = () => {
        content.replaceChildren();
        if (lastTab === 'mine') void renderMine(view, content);
        else if (lastTab === 'emoji') renderEmoji(view, content);
        else if (lastTab === 'labels') renderLabels(view, content);
        else renderTapes(view, content);
      };
      const tabs = seg(
        [
          { value: 'mine', label: 'Meus' },
          { value: 'emoji', label: 'Emojis' },
          { value: 'labels', label: 'Etiquetas' },
          { value: 'tapes', label: 'Fitas' },
        ] as const,
        lastTab,
        (v) => {
          lastTab = v;
          render();
        },
        { label: 'Categorias de stickers' },
      );
      render();
      return h('div', { class: 'sticker-panel' }, tabs, content);
    },
    { title: 'Stickers', className: 'sticker-pop' },
  );
}

async function renderMine(view: NotebookView, content: HTMLElement): Promise<void> {
  const repo = view.app.repo;
  const list = (await repo.listStickers()).sort((a, b) => b.createdAt - a.createdAt);
  const grid = h('div', { class: 'sticker-grid' });
  grid.append(
    h('button', {
      type: 'button',
      class: 'sticker-new',
      onclick: async () => {
        const [f] = await pickFiles('image/*');
        if (f) {
          closeAllPopovers();
          void openStickerMaker(view, f);
        }
      },
    }, icon('plus'), h('span', null, 'Criar de uma foto')),
  );
  for (const s of list) {
    const img = h('img', { alt: 'Sticker', draggable: false });
    void assetUrl(repo, s.assetId).then((u) => {
      if (u) img.src = u;
    });
    const item = h(
      'div',
      { class: 'sticker-item' },
      h('button', { type: 'button', class: 'sticker-btn', title: 'Inserir sticker', 'aria-label': 'Inserir sticker', onclick: () => insertSaved(view, s) }, img),
      h('button', {
        type: 'button',
        class: 'sticker-del',
        title: 'Remover da coleção',
        'aria-label': 'Remover sticker da coleção',
        onclick: async (e: MouseEvent) => {
          e.stopPropagation();
          await repo.deleteSticker(s.id);
          item.remove();
          toast('Sticker removido da coleção', { action: { label: 'Desfazer', run: () => void repo.putSticker(s).then(() => grid.isConnected && grid.insertBefore(item, grid.children[1] ?? null)) } });
        },
      }, icon('close', 'icon xs')),
    );
    grid.append(item);
  }
  content.append(
    ...nodes(list.length ? null : h('p', { class: 'hint' }, 'Sua coleção aparece aqui. Crie stickers de fotos da galeria ou de um desenho seu (selecione → “Sticker”).'), grid),
  );
}

function renderEmoji(view: NotebookView, content: HTMLElement): void {
  for (const g of EMOJI_GROUPS) {
    const grid = h('div', { class: 'emoji-grid' });
    for (const e of g.list.split(' ')) {
      grid.append(h('button', { type: 'button', class: 'emoji-btn', title: e, 'aria-label': 'Emoji ' + e, onclick: () => insertCanvasSticker(view, finishSticker(emojiCanvas(e), { outline: '#ffffff', width: 9, shadow: true }), 110) }, e));
    }
    content.append(h('h4', { class: 'sp-group' }, g.name), grid);
  }
}

function renderLabels(view: NotebookView, content: HTMLElement): void {
  const make = (text: string, color: string) => {
    const c = labelCanvas(text, color, labelStyle);
    return finishSticker(c, { outline: labelStyle === 'stamp' ? null : '#ffffff', width: 7, shadow: labelStyle !== 'stamp', max: 900 });
  };
  const presets = h('div', { class: 'label-grid' });
  const renderPresets = () =>
    presets.replaceChildren(
      ...LABELS.map((l) => {
        const prev = labelCanvas(l.text, l.color, labelStyle);
        prev.className = 'label-prev';
        return h('button', { type: 'button', class: 'label-btn', title: l.text, 'aria-label': 'Etiqueta ' + l.text, onclick: () => insertCanvasSticker(view, make(l.text, l.color), 230) }, prev);
      }),
    );
  renderPresets();

  let color = LABEL_COLORS[5];
  const input = h('input', { type: 'text', class: 'input', maxLength: 28, placeholder: 'Seu texto (ex.: CAP. 3)', 'aria-label': 'Texto da etiqueta' });
  const create = () => {
    const t = input.value.trim();
    if (!t) {
      input.focus();
      return;
    }
    void insertCanvasSticker(view, make(t.toUpperCase(), color), 230);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') create();
  });
  content.append(
    seg(
      [
        { value: 'pill', label: 'Pílula' },
        { value: 'tag', label: 'Etiqueta' },
        { value: 'stamp', label: 'Carimbo' },
      ] as const,
      labelStyle,
      (v) => {
        labelStyle = v;
        renderPresets();
      },
      { label: 'Estilo da etiqueta' },
    ),
    presets,
    h('h4', { class: 'sp-group' }, 'Personalizada'),
    h('div', { class: 'opt-row' }, input, h('button', { type: 'button', class: 'btn primary sm', onclick: create }, 'Criar')),
    swatches(LABEL_COLORS, color, (c) => (color = c), { size: 'sm', label: 'Cor da etiqueta' }),
  );
}

function renderTapes(view: NotebookView, content: HTMLElement): void {
  const grid = h('div', { class: 'tape-grid' });
  for (const t of TAPES) {
    const prev = tapeCanvas(t.color, t.pattern, 200, 38);
    prev.className = 'tape-prev';
    grid.append(h('button', { type: 'button', class: 'tape-btn', 'aria-label': 'Fita decorativa', onclick: () => insertCanvasSticker(view, tapeCanvas(t.color, t.pattern), 300) }, prev));
  }
  content.append(h('p', { class: 'hint' }, 'Fitas washi semitransparentes para “colar” fotos e destacar títulos.'), grid);
}

/* ================================================================== */
/* Criador de stickers                                                 */
/* ================================================================== */

type Cut = 'none' | 'circle' | 'rounded' | 'heart' | 'star' | 'hexagon' | 'badge' | 'lasso';
type MakerTool = 'frame' | 'lasso' | 'wand';

const CUTS: { value: Exclude<Cut, 'lasso'>; label: string; icon?: IconName }[] = [
  { value: 'none', label: 'Inteira', icon: 'image' },
  { value: 'circle', label: 'Círculo', icon: 'circle' },
  { value: 'rounded', label: 'Arredondada', icon: 'square' },
  { value: 'heart', label: 'Coração', icon: 'heart' },
  { value: 'star', label: 'Estrela' },
  { value: 'hexagon', label: 'Hexágono', icon: 'hexagon' },
  { value: 'badge', label: 'Selo', icon: 'badge' },
];
const OUTLINE_COLORS = ['#ffffff', '#1b1f2a', '#ffe14d', '#ff8fab', '#74c0fc', '#8ce99a', '#b197fc'];
const WORK_MAX = 800;
const MARGIN = 36;

function polygonPath(p: PathSink, pts: [number, number][], ox: number, oy: number): void {
  p.moveTo(ox + pts[0][0], oy + pts[0][1]);
  for (let i = 1; i < pts.length; i++) p.lineTo(ox + pts[i][0], oy + pts[i][1]);
  p.closePath();
}

/**
 * Criador de stickers: recorte por forma (círculo, coração, estrela…), laço livre ou
 * varinha mágica (remove o fundo por cor), "papel branco → transparente" para desenhos
 * fotografados, contorno branco estilo sticker e sombra.
 */
export async function openStickerMaker(view: NotebookView, source: Blob | HTMLCanvasElement): Promise<void> {
  let src: CanvasImageSource;
  let sw: number;
  let sh: number;
  try {
    if (source instanceof Blob) {
      const img = await loadImageElement(source);
      src = img;
      sw = img.naturalWidth || img.width;
      sh = img.naturalHeight || img.height;
    } else {
      src = source;
      sw = source.width;
      sh = source.height;
    }
  } catch (e) {
    toast((e as Error).message || 'Não foi possível abrir a imagem.', { error: true });
    return;
  }
  const k = Math.min(1, WORK_MAX / Math.max(sw, sh, 1));
  const W = Math.max(1, Math.round(sw * k));
  const H = Math.max(1, Math.round(sh * k));
  const base = canvas(W, H);
  const bctx = ctx2d(base);
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(src, 0, 0, W, H);
  const pixels: PixelData = bctx.getImageData(0, 0, W, H);
  const N = W * H;

  /* ---------- estado ---------- */
  let tool: MakerTool = 'frame';
  let cut: Cut = 'none';
  const frame = { cx: W / 2, cy: H / 2, s: 0.9 };
  let lasso: Vec[] | null = null;
  let drawing: Vec[] | null = null;
  const removed = new Uint8Array(N);
  let anyRemoved = false;
  const undoStack: Uint8Array[] = [];
  let tolerance = 30;
  let contiguous = true;
  let white = 0;
  let whiteCache: { strength: number; data: Uint8Array } | null = null;
  let outline = true;
  let outlineColor = '#ffffff';
  let outlineW = 12;
  let shadow = true;
  let soft = true;

  /* ---------- geometria do recorte ---------- */
  const frameRect = () => {
    if (cut === 'rounded') {
      const w = W * frame.s;
      const hh = H * frame.s;
      return { x: frame.cx - w / 2, y: frame.cy - hh / 2, w, h: hh };
    }
    const m = Math.min(W, H) * frame.s;
    return { x: frame.cx - m / 2, y: frame.cy - m / 2, w: m, h: m };
  };

  const cutPath = (): Path2D | null => {
    if (cut === 'none') return null;
    const p = new Path2D();
    if (cut === 'lasso') {
      if (!lasso || lasso.length < 3) return null;
      p.moveTo(lasso[0].x, lasso[0].y);
      for (const q of lasso) p.lineTo(q.x, q.y);
      p.closePath();
      return p;
    }
    const r = frameRect();
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    switch (cut) {
      case 'circle':
        p.ellipse(cx, cy, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
        break;
      case 'rounded':
        roundRectPath(p, r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.16);
        break;
      case 'heart':
        heartPath(p, r.w, r.h, r.x, r.y);
        break;
      case 'star':
        polygonPath(p, starPoints(r.w, r.h), r.x, r.y);
        break;
      case 'hexagon':
        polygonPath(p, [[0, r.h / 2], [r.w / 4, 0], [(3 * r.w) / 4, 0], [r.w, r.h / 2], [(3 * r.w) / 4, r.h], [r.w / 4, r.h]], r.x, r.y);
        break;
      case 'badge': {
        const n = 16;
        const R = r.w / 2;
        for (let i = 0; i < n; i++) {
          const a0 = (i / n) * Math.PI * 2 - Math.PI / 2;
          const a1 = ((i + 1) / n) * Math.PI * 2 - Math.PI / 2;
          const am = (a0 + a1) / 2;
          if (i === 0) p.moveTo(cx + Math.cos(a0) * R * 0.86, cy + Math.sin(a0) * R * 0.86);
          p.quadraticCurveTo(cx + Math.cos(am) * R * 1.08, cy + Math.sin(am) * R * 1.08, cx + Math.cos(a1) * R * 0.86, cy + Math.sin(a1) * R * 0.86);
        }
        p.closePath();
        break;
      }
    }
    return p;
  };

  /* ---------- composição ---------- */
  const maskCanvas = canvas(W, H);
  const mctx = ctx2d(maskCanvas);
  /** Objeto recortado (sem contorno) num canvas com margem para o contorno. */
  const composeObject = (): HTMLCanvasElement => {
    const path = cutPath();
    let cutA: Uint8ClampedArray | null = null;
    if (path) {
      mctx.clearRect(0, 0, W, H);
      mctx.fillStyle = '#000';
      mctx.fill(path);
      cutA = mctx.getImageData(0, 0, W, H).data;
    }
    let keepA: Uint8Array | null = null;
    if (anyRemoved) {
      const keep = new Uint8Array(N);
      for (let i = 0; i < N; i++) keep[i] = removed[i] ? 0 : 1;
      keepA = soft ? featherMask(keep, W, H) : keep.map((v) => v * 255);
    }
    let whiteA: Uint8Array | null = null;
    if (white > 0) {
      if (!whiteCache || whiteCache.strength !== white) whiteCache = { strength: white, data: whiteToAlpha(pixels, white) };
      whiteA = whiteCache.data;
    }
    const obj = canvas(W + MARGIN * 2, H + MARGIN * 2);
    const octx = obj.getContext('2d')!;
    const out = octx.createImageData(W, H);
    const s = pixels.data;
    const o = out.data;
    for (let p = 0; p < N; p++) {
      const i = p * 4;
      let a = s[i + 3];
      if (cutA) a = (a * cutA[i + 3]) / 255;
      if (keepA) a = (a * keepA[p]) / 255;
      if (whiteA) a = (a * whiteA[p]) / 255;
      o[i] = s[i];
      o[i + 1] = s[i + 1];
      o[i + 2] = s[i + 2];
      o[i + 3] = a;
    }
    octx.putImageData(out, MARGIN, MARGIN);
    return obj;
  };

  let styled: HTMLCanvasElement = composeObject();
  let fastPending = false;
  const recompute = (fast: boolean) => {
    const obj = composeObject();
    styled = outline && outlineW > 0 && !fast ? withOutline(obj, outlineW, outlineColor) : obj;
    fastPending = fast;
  };

  /* ---------- palco (prévia interativa) ---------- */
  const display = h('canvas', { class: 'sm-canvas', 'aria-label': 'Prévia do sticker', role: 'img' });
  const stage = h('div', { class: 'sm-stage' }, display);
  let geo = { sc: 1, ox: 0, oy: 0 };
  const paint = () => {
    const r = display.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(r.width * dpr);
    const bh = Math.round(r.height * dpr);
    if (display.width !== bw || display.height !== bh) {
      display.width = bw;
      display.height = bh;
    }
    const PW = W + MARGIN * 2;
    const PH = H + MARGIN * 2;
    const sc = Math.min(r.width / PW, r.height / PH);
    const ox = (r.width - PW * sc) / 2;
    const oy = (r.height - PH * sc) / 2;
    geo = { sc, ox, oy };
    const ctx = display.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    // "fantasma" da foto original: mostra o que foi removido
    ctx.globalAlpha = 0.14;
    ctx.drawImage(base, ox + MARGIN * sc, oy + MARGIN * sc, W * sc, H * sc);
    ctx.globalAlpha = 1;
    ctx.save();
    if (shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.3)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 4;
    }
    ctx.drawImage(styled, ox, oy, PW * sc, PH * sc);
    ctx.restore();
    // sobreposições em coordenadas da imagem
    ctx.setTransform(dpr * sc, 0, 0, dpr * sc, dpr * (ox + MARGIN * sc), dpr * (oy + MARGIN * sc));
    ctx.lineWidth = 2 / sc;
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2456d6';
    if (tool === 'frame' && cut !== 'none' && cut !== 'lasso') {
      const p = cutPath();
      if (p) {
        ctx.setLineDash([8 / sc, 6 / sc]);
        ctx.stroke(p);
        ctx.setLineDash([]);
      }
    }
    const path = drawing ?? (tool === 'lasso' ? lasso : null);
    if (path && path.length > 1) {
      ctx.beginPath();
      ctx.moveTo(path[0].x, path[0].y);
      for (const q of path) ctx.lineTo(q.x, q.y);
      if (!drawing) ctx.closePath();
      ctx.setLineDash([6 / sc, 5 / sc]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  };
  let raf = 0;
  const schedule = (fast = false) => {
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      raf = 0;
      recompute(fast);
      paint();
    });
  };
  const repaint = () => requestAnimationFrame(paint);

  const toImage = (e: PointerEvent): Vec => {
    const r = display.getBoundingClientRect();
    return { x: (e.clientX - r.left - geo.ox) / geo.sc - MARGIN, y: (e.clientY - r.top - geo.oy) / geo.sc - MARGIN };
  };

  const pointers = new Map<number, Vec>();
  let pinch: { d: number; s: number } | null = null;
  let last: Vec | null = null;
  let downAt: { x: number; y: number } | null = null;
  display.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    display.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && tool === 'frame') {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: frame.s };
      return;
    }
    const p = toImage(e);
    downAt = { x: e.clientX, y: e.clientY };
    if (tool === 'frame') last = p;
    else if (tool === 'lasso') {
      drawing = [p];
      repaint();
    }
  });
  display.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      frame.s = clamp((pinch.s * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, pinch.d), 0.15, 1.3);
      schedule(true);
      return;
    }
    const p = toImage(e);
    if (tool === 'frame' && last && cut !== 'none' && cut !== 'lasso') {
      frame.cx = clamp(frame.cx + p.x - last.x, -W * 0.2, W * 1.2);
      frame.cy = clamp(frame.cy + p.y - last.y, -H * 0.2, H * 1.2);
      last = p;
      schedule(true);
    } else if (tool === 'lasso' && drawing) {
      const q = drawing[drawing.length - 1];
      if (Math.hypot(p.x - q.x, p.y - q.y) > 2 / geo.sc) {
        drawing.push(p);
        repaint();
      }
    }
  });
  const finish = (e: PointerEvent, cancelled: boolean) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) {
        pinch = null;
        schedule(false);
      }
      return;
    }
    const p = toImage(e);
    if (tool === 'frame') {
      last = null;
      if (fastPending) schedule(false);
    } else if (tool === 'lasso' && drawing) {
      if (!cancelled && drawing.length > 8) {
        lasso = drawing;
        cut = 'lasso';
      }
      drawing = null;
      schedule(false);
      renderTool();
    } else if (tool === 'wand' && !cancelled && downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 8) {
      if (p.x < 0 || p.y < 0 || p.x >= W || p.y >= H) return;
      undoStack.push(removed.slice());
      if (undoStack.length > 25) undoStack.shift();
      const n = floodSelect(pixels, removed, p.x, p.y, tolerance, contiguous);
      if (n) {
        anyRemoved = true;
        schedule(false);
        renderTool();
      } else {
        undoStack.pop();
        toast('Nada para remover aqui (área já transparente).');
      }
    }
    downAt = null;
  };
  display.addEventListener('pointerup', (e) => finish(e, false));
  display.addEventListener('pointercancel', (e) => finish(e, true));
  display.addEventListener(
    'wheel',
    (e) => {
      if (tool !== 'frame' || cut === 'none' || cut === 'lasso') return;
      e.preventDefault();
      frame.s = clamp(frame.s * Math.exp(-e.deltaY * 0.0015), 0.15, 1.3);
      schedule(true);
      clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => schedule(false), 160);
    },
    { passive: false },
  );
  let wheelTimer = 0;

  /* ---------- controles ---------- */
  const toolPanel = h('div', { class: 'sm-tool' });
  const renderTool = () => {
    if (tool === 'frame') {
      const grid = h(
        'div',
        { class: 'cut-grid', role: 'radiogroup', 'aria-label': 'Formato do recorte' },
        ...CUTS.map((c) =>
          h(
            'button',
            {
              type: 'button',
              role: 'radio',
              'aria-checked': String(cut === c.value),
              class: 'cut-opt' + (cut === c.value ? ' active' : ''),
              onclick: () => {
                cut = c.value;
                if (cut !== 'none') frame.s = Math.min(frame.s, 1);
                schedule(false);
                renderTool();
              },
            },
            c.icon ? icon(c.icon) : shapeIcon('star', 24),
            h('span', null, c.label),
          ),
        ),
      );
      toolPanel.replaceChildren(
        ...nodes(
        grid,
        cut !== 'none' && cut !== 'lasso'
          ? slider('Tamanho do recorte', { min: 15, max: 130, value: Math.round(frame.s * 100), format: (v) => v + '%', onInput: (v) => ((frame.s = v / 100), schedule(true)), onCommit: () => schedule(false) })
          : null,
        h('p', { class: 'hint' }, cut === 'none' ? 'Escolha um formato. Depois arraste na imagem para posicionar (pinça ou roda do mouse para o tamanho).' : cut === 'lasso' ? 'Recorte livre ativo (feito com o Laço).' : 'Arraste na imagem para posicionar o recorte.'),
        ),
      );
    } else if (tool === 'lasso') {
      toolPanel.replaceChildren(
        ...nodes(
          h('p', { class: 'hint' }, 'Contorne com o dedo, a caneta ou o mouse o que você quer manter. Solte para fechar o laço.'),
          cut === 'lasso'
            ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => ((lasso = null), (cut = 'none'), schedule(false), renderTool()) }, icon('close'), 'Limpar laço')
            : null,
        ),
      );
    } else {
      toolPanel.replaceChildren(
        h('p', { class: 'hint' }, 'Toque nas áreas de fundo para apagá-las (cores parecidas somem juntas).'),
        slider('Tolerância de cor', { min: 4, max: 80, value: tolerance, onInput: (v) => (tolerance = v) }),
        toggle('Só a área conectada', contiguous, (v) => (contiguous = v), 'Desligado: apaga a cor na imagem inteira'),
        h(
          'div',
          { class: 'opt-row wrap' },
          h('button', {
            type: 'button',
            class: 'btn sm',
            onclick: () => {
              undoStack.push(removed.slice());
              const n = removeBorderBackground(pixels, removed, tolerance);
              if (n) {
                anyRemoved = true;
                schedule(false);
                renderTool();
              } else {
                undoStack.pop();
                toast('Não encontrei um fundo liso nas bordas. Toque no fundo para removê-lo.');
              }
            },
          }, icon('wand'), 'Remover fundo automático'),
          h('button', {
            type: 'button',
            class: 'btn sm ghost',
            disabled: !undoStack.length,
            onclick: () => {
              const prev = undoStack.pop();
              if (!prev) return;
              removed.set(prev);
              anyRemoved = removed.includes(1);
              schedule(false);
              renderTool();
            },
          }, icon('undo'), 'Desfazer'),
          h('button', {
            type: 'button',
            class: 'btn sm ghost',
            disabled: !anyRemoved,
            onclick: () => {
              undoStack.push(removed.slice());
              removed.fill(0);
              anyRemoved = false;
              schedule(false);
              renderTool();
            },
          }, icon('restore'), 'Restaurar'),
        ),
        slider('Papel branco → transparente', { min: 0, max: 100, value: white, format: (v) => (v ? v + '%' : 'desligado'), onInput: (v) => ((white = v), schedule(true)), onCommit: () => schedule(false) }),
        h('p', { class: 'hint' }, 'Ideal para desenhos e letterings fotografados no papel.'),
      );
    }
  };

  const tools = seg(
    [
      { value: 'frame', label: 'Formato', icon: 'shapes' },
      { value: 'lasso', label: 'Laço', icon: 'lasso' },
      { value: 'wand', label: 'Varinha', icon: 'wand' },
    ] as const,
    tool,
    (v) => {
      tool = v;
      renderTool();
      repaint();
    },
    { label: 'Ferramenta de recorte' },
  );

  const outlineRow = h('div', { class: 'opt-row wrap' });
  const renderOutlineRow = () =>
    outlineRow.replaceChildren(
      ...(outline
        ? [
            swatches(OUTLINE_COLORS, outlineColor, (c) => ((outlineColor = c), schedule(false)), { size: 'sm', label: 'Cor do contorno' }),
            slider('Espessura do contorno', { min: 2, max: 30, value: outlineW, format: (v) => v + ' px', onInput: (v) => (outlineW = v), onCommit: () => schedule(false) }),
          ]
        : []),
    );
  renderOutlineRow();

  const controls = h(
    'div',
    { class: 'sm-controls' },
    tools,
    toolPanel,
    section(
      'Acabamento',
      toggle('Contorno de sticker', outline, (v) => {
        outline = v;
        renderOutlineRow();
        schedule(false);
      }),
      outlineRow,
      toggle('Sombra', shadow, (v) => ((shadow = v), repaint())),
      toggle('Bordas suaves', soft, (v) => ((soft = v), schedule(false)), 'Suaviza o recorte da varinha'),
    ),
  );
  renderTool();

  const save = async (insert: boolean): Promise<boolean> => {
    const obj = composeObject();
    const final = finishSticker(obj, { outline: outline ? outlineColor : null, width: outlineW, shadow, max: 720 });
    if (!final) {
      toast('O sticker ficou vazio. Restaure parte da imagem.', { error: true });
      return false;
    }
    try {
      const asset = await saveCanvasAsset(view, final);
      await view.app.repo.putSticker({ id: uid(), assetId: asset.id, w: final.width, h: final.height, createdAt: Date.now() });
      if (insert) view.editor.insertImageAsset(asset, { sticker: true, maxSide: 240 });
      toast(insert ? 'Sticker criado (e guardado em “Meus stickers”)' : 'Sticker guardado em “Meus stickers”');
      return true;
    } catch (e) {
      toast((e as Error).message || 'Não foi possível salvar o sticker.', { error: true });
      return false;
    }
  };

  const d = openDialog({
    title: 'Criar sticker',
    wide: true,
    className: 'sticker-dlg',
    body: h('div', { class: 'sm-layout' }, stage, controls),
    actions: [
      { label: 'Cancelar', kind: 'ghost' },
      { label: isNarrow() ? 'Só guardar' : 'Guardar na coleção', run: () => save(false) },
      { label: 'Inserir na página', kind: 'primary', run: () => save(true) },
    ],
    onClose: () => ro.disconnect(),
  });
  const ro = new ResizeObserver(() => paint());
  ro.observe(stage);
  void d;
  schedule(false);
}

/** "Transformar em sticker": rasteriza a seleção (traços, textos, imagens) e abre o criador. */
export function stickerFromSelection(view: NotebookView): void {
  const c = view.editor.rasterizeSelection(800);
  if (!c) {
    toast('Selecione algo primeiro.');
    return;
  }
  void openStickerMaker(view, c);
}
