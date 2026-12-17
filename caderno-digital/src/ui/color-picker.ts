import { PALETTES, hsvToRgb, isValidHex, normalizeHex, parseColor, rgbToHsv, toHex } from '../core/color';
import { clamp } from '../core/geometry';
import { settings } from '../storage/settings';
import { h, icon } from './dom';
import { section, swatches } from './controls';

export interface ColorPickerOptions {
  value: string;
  onChange: (color: string) => void;
  /** cores favoritas editáveis (ex.: paleta da caneta) */
  favorites?: string[];
  onFavorites?: (colors: string[]) => void;
  /** mostra a opção "sem cor" (preenchimento/fundo) */
  none?: { label: string; selected: boolean; onPick: () => void };
}

/**
 * Seletor de cor completo: favoritas (editáveis), recentes, paletas prontas
 * e cor personalizada (quadrado saturação/brilho + matiz + hexadecimal).
 */
export function colorPicker(o: ColorPickerOptions): HTMLElement {
  let value = normalizeHex(o.value);
  const root = h('div', { class: 'color-picker' });

  const pick = (c: string, commit = true) => {
    value = normalizeHex(c);
    o.onChange(value);
    if (commit) settings.pushRecentColor(value);
    syncCustom();
    markSelected();
  };

  const markSelected = () => {
    for (const s of root.querySelectorAll<HTMLElement>('.swatch')) s.setAttribute('aria-selected', String(s.title.toLowerCase() === value.toLowerCase()));
  };

  // ---- favoritas
  let editing = false;
  const favWrap = h('div');
  const renderFav = () => {
    favWrap.replaceChildren();
    if (!o.favorites) return;
    const list = o.favorites;
    const sw = swatches(list, value, (c) => {
      if (editing) {
        const next = list.filter((x) => x !== c);
        o.favorites = next;
        o.onFavorites?.(next);
        renderFav();
      } else pick(c);
    });
    if (editing) sw.classList.add('editing');
    sw.append(
      h('button', {
        type: 'button',
        class: 'swatch add',
        title: 'Adicionar a cor atual',
        'aria-label': 'Adicionar a cor atual às favoritas',
        onclick: () => {
          if (list.includes(value)) return;
          const next = [...list, value].slice(-16);
          o.favorites = next;
          o.onFavorites?.(next);
          renderFav();
        },
      }, icon('plus')),
    );
    favWrap.append(sw);
  };
  if (o.favorites) {
    const editBtn = h('button', {
      type: 'button',
      class: 'link-btn',
      onclick: () => {
        editing = !editing;
        editBtn.textContent = editing ? 'Concluir' : 'Editar';
        renderFav();
      },
    }, 'Editar');
    root.append(h('div', { class: 'opt-section' }, h('h3', { class: 'with-action' }, h('span', null, 'Minhas cores'), editBtn), favWrap));
    renderFav();
  }

  if (o.none) {
    const n = o.none;
    root.append(
      h('button', {
        type: 'button',
        class: 'chip' + (n.selected ? ' active' : ''),
        onclick: () => n.onPick(),
      }, h('span', { class: 'none-swatch', 'aria-hidden': 'true' }), n.label),
    );
  }

  // ---- recentes
  const recent = settings.get().recentColors;
  if (recent.length) root.append(section('Recentes', swatches(recent, value, (c) => pick(c), { size: 'sm' })));

  // ---- paletas
  let paletteIdx = 0;
  const palBody = h('div');
  const tabs = h('div', { class: 'chips' });
  const renderPalette = () => {
    palBody.replaceChildren(swatches(PALETTES[paletteIdx].colors, value, (c) => pick(c)));
    tabs.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', i === paletteIdx));
  };
  PALETTES.forEach((p, i) =>
    tabs.append(
      h('button', {
        type: 'button',
        class: 'chip',
        onclick: () => {
          paletteIdx = i;
          renderPalette();
        },
      }, p.name),
    ),
  );
  root.append(section('Paletas', tabs, palBody));
  renderPalette();

  // ---- personalizada (HSV)
  let hsv = rgbToHsv(parseColor(value));
  const sv = h('canvas', { class: 'sv', width: 240, height: 140, 'aria-label': 'Saturação e brilho' });
  const knob = h('div', { class: 'sv-knob' });
  const svWrap = h('div', { class: 'sv-wrap' }, sv, knob);
  const hue = h('input', { type: 'range', class: 'hue', min: '0', max: '360', step: '1', value: String(Math.round(hsv.h)), 'aria-label': 'Matiz' });
  const preview = h('span', { class: 'color-preview' });
  const hex = h('input', { class: 'input hex', value: value.toUpperCase(), maxLength: 7, spellcheck: false, 'aria-label': 'Código hexadecimal' });

  const drawSV = () => {
    const ctx = sv.getContext('2d')!;
    const { width: w, height: hh } = sv;
    ctx.fillStyle = toHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }));
    ctx.fillRect(0, 0, w, hh);
    const g1 = ctx.createLinearGradient(0, 0, w, 0);
    g1.addColorStop(0, '#fff');
    g1.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, w, hh);
    const g2 = ctx.createLinearGradient(0, 0, 0, hh);
    g2.addColorStop(0, 'rgba(0,0,0,0)');
    g2.addColorStop(1, '#000');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, w, hh);
  };
  function syncCustom(fromHsv = false) {
    if (!fromHsv) hsv = rgbToHsv(parseColor(value));
    drawSV();
    knob.style.left = hsv.s * 100 + '%';
    knob.style.top = (1 - hsv.v) * 100 + '%';
    knob.style.background = value;
    hue.value = String(Math.round(hsv.h));
    preview.style.background = value;
    if (document.activeElement !== hex) hex.value = value.toUpperCase();
  }
  const fromHsv = (commit: boolean) => {
    value = toHex(hsvToRgb(hsv));
    o.onChange(value);
    if (commit) settings.pushRecentColor(value);
    syncCustom(true);
    markSelected();
  };
  const svPointer = (e: PointerEvent) => {
    const r = sv.getBoundingClientRect();
    hsv = { ...hsv, s: clamp((e.clientX - r.left) / r.width, 0, 1), v: clamp(1 - (e.clientY - r.top) / r.height, 0, 1) };
    fromHsv(false);
  };
  svWrap.addEventListener('pointerdown', (e) => {
    svWrap.setPointerCapture(e.pointerId);
    svPointer(e);
    const move = (ev: PointerEvent) => svPointer(ev);
    const up = () => {
      svWrap.removeEventListener('pointermove', move);
      svWrap.removeEventListener('pointerup', up);
      svWrap.removeEventListener('pointercancel', up);
      fromHsv(true);
    };
    svWrap.addEventListener('pointermove', move);
    svWrap.addEventListener('pointerup', up);
    svWrap.addEventListener('pointercancel', up);
  });
  hue.addEventListener('input', () => {
    hsv = { ...hsv, h: Number(hue.value), s: hsv.s || 0.85, v: hsv.v || 0.85 };
    fromHsv(false);
  });
  hue.addEventListener('change', () => fromHsv(true));
  hex.addEventListener('input', () => {
    let v = hex.value.trim();
    if (!v.startsWith('#')) v = '#' + v;
    if (isValidHex(v) && (v.length === 7 || v.length === 4)) pick(v, false);
  });
  hex.addEventListener('change', () => settings.pushRecentColor(value));

  const tools = h('div', { class: 'opt-row' }, preview, hex);
  const ED = (window as unknown as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
  if (ED) {
    tools.append(
      h('button', {
        type: 'button',
        class: 'icon-btn',
        title: 'Capturar cor da tela',
        'aria-label': 'Capturar cor da tela',
        onclick: async () => {
          try {
            const r = await new ED().open();
            pick(r.sRGBHex);
          } catch {
            /* cancelado */
          }
        },
      }, icon('eyedropper')),
    );
  }
  root.append(section('Personalizada', svWrap, hue, tools));
  syncCustom();
  return root;
}

/** Botão que mostra a cor atual (abre o seletor). */
export function colorButton(color: string, label: string, onclick: (e: MouseEvent) => void): HTMLButtonElement {
  return h('button', { type: 'button', class: 'color-btn', title: label, 'aria-label': label, onclick }, h('span', { style: { background: color } }));
}
