import type { DashKind, FontKey, PenKind, ShapeKind, TextAlign, TextStyle } from '../core/types';
import { PEN_KINDS, PEN_PRESETS } from '../core/stroke';
import { SHAPES } from '../core/shapes';
import { FONTS } from '../core/text-layout';
import { TEXT_SIZES } from '../core/presets';
import { clamp } from '../core/geometry';
import { measureTextLayout } from '../render/renderer';
import { Editor } from '../editor/editor';
import { isTyping } from '../editor/input';
import type { ToolId } from '../editor/tool';
import { settings, type Settings } from '../storage/settings';
import { hosted } from '../platform';
import type { NotebookView } from './notebook-view';
import { h, icon, isCoarse, isNarrow, pickFiles, type Child } from './dom';
import type { IconName } from './icons';
import { confirmDialog, menu, popover, toast } from './overlay';
import { colorButton, colorPicker } from './color-picker';
import { section, seg, slider, swatches, toggle } from './controls';
import { penSample, shapeIcon } from './visuals';
import { openStickerMaker, openStickerPanel } from './stickers';
import { openPaperDialog } from './paper-dialog';

type ToolButtonId = ToolId | 'image' | 'sticker';

const TOOL_DEFS: { id: ToolButtonId; icon: IconName; label: string; key?: string }[] = [
  { id: 'pen', icon: 'pen', label: 'Caneta', key: 'P' },
  { id: 'highlighter', icon: 'highlighter', label: 'Marca-texto', key: 'M' },
  { id: 'eraser', icon: 'eraser', label: 'Borracha', key: 'E' },
  { id: 'select', icon: 'lasso', label: 'Seleção', key: 'S' },
  { id: 'text', icon: 'text', label: 'Texto', key: 'T' },
  { id: 'shape', icon: 'shapes', label: 'Formas', key: 'F' },
  { id: 'image', icon: 'image', label: 'Imagem' },
  { id: 'sticker', icon: 'sticker', label: 'Stickers' },
  { id: 'hand', icon: 'hand', label: 'Mão (navegar)', key: 'H' },
  { id: 'laser', icon: 'laser', label: 'Laser', key: 'L' },
  { id: 'eyedropper', icon: 'eyedropper', label: 'Conta-gotas', key: 'D' },
];

const HIGHLIGHTER_SIZES = [12, 18, 26];
const ERASER_SIZES = [8, 16, 28, 48];
const SHAPE_WIDTHS = [2, 3, 5, 8];
const LASER_COLORS = ['#ff2d55', '#ff9500', '#ffd60a', '#30d158', '#0a84ff', '#bf5af2'];
const NOTE_COLORS = ['#fff3a3', '#ffd1dc', '#cdeefd', '#d3f5d0', '#e6d9ff', '#ffe0b3', '#1b1f2a'];

/**
 * Barra de ferramentas: linha de ferramentas + linha contextual (cores, espessuras, opções rápidas).
 * Tocar de novo na ferramenta ativa abre o painel completo de opções.
 */
export class Toolbar {
  readonly el: HTMLElement;
  private readonly tools: HTMLElement;
  private readonly ctx: HTMLElement;
  private readonly btns = new Map<ToolButtonId, HTMLButtonElement>();

  constructor(private readonly view: NotebookView) {
    this.tools = h('div', { class: 'tb-tools', role: 'toolbar', 'aria-label': 'Ferramentas' });
    this.ctx = h('div', { class: 'tb-context', role: 'toolbar', 'aria-label': 'Opções da ferramenta' });
    this.el = h('div', { class: 'toolbar', 'data-keep-text': '' }, this.tools, this.ctx);
    // tocar na barra não tira o foco do texto em edição
    this.el.addEventListener('mousedown', (e) => {
      if (this.view.editor?.textEditor.active && !isTyping(e.target)) e.preventDefault();
    });
    for (const d of TOOL_DEFS) {
      const b = h('button', {
        type: 'button',
        class: 'tool-btn',
        title: d.label + (d.key ? ` (${d.key})` : ''),
        'aria-label': d.label,
        onclick: () => this.onTool(d.id, b),
      }, icon(d.icon));
      if (d.id === 'hand' || d.id === 'laser' || d.id === 'eyedropper') b.classList.add('minor');
      this.btns.set(d.id, b);
      this.tools.append(b);
    }
  }

  private get ed(): Editor {
    return this.view.editor;
  }

  private onTool(id: ToolButtonId, b: HTMLButtonElement): void {
    if (id === 'image') return this.imageMenu(b);
    if (id === 'sticker') return openStickerPanel(this.view, b);
    if (this.ed.toolId === id && !this.ed.textEditor.active) {
      this.openOptions(id, b);
      return;
    }
    this.ed.setTool(id);
  }

  sync(): void {
    if (!this.view.editor) return;
    const active = this.ed.toolId;
    for (const [id, b] of this.btns) {
      b.setAttribute('aria-pressed', String(id === active));
      b.classList.toggle('active', id === active);
    }
    const sel = this.btns.get('select')!;
    sel.replaceChildren(icon(settings.get().select.mode === 'rect' ? 'selectRect' : 'lasso'));
    this.renderContext();
  }

  onSettings(s: Settings, prev: Settings): void {
    if (s.pen !== prev.pen || s.highlighter !== prev.highlighter || s.eraser !== prev.eraser || s.text !== prev.text || s.shape !== prev.shape || s.select !== prev.select || s.laserColor !== prev.laserColor || s.penColors !== prev.penColors || s.highlighterColors !== prev.highlighterColors) {
      this.sync();
      this.ed.requestOverlay();
    }
  }

  /** Atalhos [ e ]: diminui/aumenta a espessura da ferramenta atual. */
  bumpSize(dir: 1 | -1): void {
    const s = settings.get();
    const f = dir > 0 ? 1.25 : 0.8;
    if (this.ed.toolId === 'pen') {
      const p = PEN_PRESETS[s.pen.kind];
      const v = clamp(Math.round(s.pen.sizes[s.pen.kind] * f * 10) / 10, p.min, p.max);
      settings.update({ pen: { ...s.pen, sizes: { ...s.pen.sizes, [s.pen.kind]: v } } });
      toast(`Espessura ${v}`);
    } else if (this.ed.toolId === 'highlighter') settings.update({ highlighter: { ...s.highlighter, size: clamp(Math.round(s.highlighter.size * f), 4, 60) } });
    else if (this.ed.toolId === 'eraser') settings.update({ eraser: { ...s.eraser, size: clamp(Math.round(s.eraser.size * f), 4, 120) } });
  }

  /* ------------------------------------------------------------------ */
  /* Linha contextual                                                    */
  /* ------------------------------------------------------------------ */

  private renderContext(): void {
    const ed = this.ed;
    const s = settings.get();
    const mode: ToolId = ed.textEditor.active ? 'text' : ed.toolId;
    const parts: Child[] = [];
    switch (mode) {
      case 'pen': {
        const size = s.pen.sizes[s.pen.kind];
        const kindBtn = h('button', { type: 'button', class: 'kind-chip', title: 'Tipo de caneta', 'aria-label': 'Tipo de caneta: ' + PEN_PRESETS[s.pen.kind].label, onclick: () => this.openOptions('pen', kindBtn) },
          penSample(ed.renderer, s.pen.kind, s.pen.color, Math.max(2, size), PEN_PRESETS[s.pen.kind].opacity * s.pen.opacity, s.pen.taper || PEN_PRESETS[s.pen.kind].taper, 54, 26),
          icon('chevronDown', 'icon xs'));
        parts.push(
          kindBtn,
          sep(),
          this.quickColors(s.penColors, s.pen.color, (c) => settings.update({ pen: { ...settings.get().pen, color: c } })),
          this.pickerButton(s.pen.color, 'Cor da caneta', (c) => settings.update({ pen: { ...settings.get().pen, color: c } }), s.penColors, (list) => settings.update({ penColors: list })),
          sep(),
          ...PEN_PRESETS[s.pen.kind].sizes.map((v) =>
            sizeDot(v, Math.abs(size - v) < 0.05, 3.2, () => settings.update({ pen: { ...settings.get().pen, sizes: { ...settings.get().pen.sizes, [s.pen.kind]: v } } })),
          ),
        );
        break;
      }
      case 'highlighter': {
        const hl = s.highlighter;
        parts.push(
          this.quickColors(s.highlighterColors, hl.color, (c) => settings.update({ highlighter: { ...settings.get().highlighter, color: c } })),
          this.pickerButton(hl.color, 'Cor do marca-texto', (c) => settings.update({ highlighter: { ...settings.get().highlighter, color: c } }), s.highlighterColors, (list) => settings.update({ highlighterColors: list })),
          sep(),
          ...HIGHLIGHTER_SIZES.map((v) => sizeDot(v, hl.size === v, 0.75, () => settings.update({ highlighter: { ...settings.get().highlighter, size: v } }))),
          sep(),
          chipToggle('Reto', hl.straight, (v) => settings.update({ highlighter: { ...settings.get().highlighter, straight: v } }), 'Linha reta automática (ótimo para grifar texto)'),
        );
        break;
      }
      case 'eraser': {
        const er = s.eraser;
        parts.push(
          seg([{ value: 'partial', label: 'Parcial' }, { value: 'stroke', label: 'Traço inteiro' }] as const, er.mode, (v) => settings.update({ eraser: { ...settings.get().eraser, mode: v } }), { label: 'Modo da borracha' }),
          sep(),
          ...ERASER_SIZES.map((v) => sizeDot(v, er.size === v, 0.42, () => settings.update({ eraser: { ...settings.get().eraser, size: v } }))),
          sep(),
          chipToggle('Só marca-texto', er.highlighterOnly, (v) => settings.update({ eraser: { ...settings.get().eraser, highlighterOnly: v } })),
        );
        break;
      }
      case 'select': {
        parts.push(
          seg([{ value: 'lasso', label: 'Laço', icon: 'lasso' }, { value: 'rect', label: 'Retângulo', icon: 'selectRect' }] as const, s.select.mode, (v) => settings.update({ select: { mode: v } }), { iconsOnly: true, label: 'Modo de seleção' }),
          h('button', { type: 'button', class: 'btn sm ghost', onclick: () => ed.selectAll() }, 'Selecionar tudo'),
          Editor.clipboard ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => ed.paste() }, icon('paste'), 'Colar') : null,
        );
        const texts = ed.selectedElements().filter((e) => e.type === 'text');
        if (texts.length) parts.push(sep(), ...this.textControls(texts[0] as TextStyle));
        break;
      }
      case 'text': {
        const style = ed.textEditor.element ?? s.text;
        parts.push(...this.textControls(style));
        break;
      }
      case 'shape': {
        const sh = s.shape;
        const shapeBtn = h('button', { type: 'button', class: 'kind-chip', title: 'Escolher forma', 'aria-label': 'Forma: ' + (SHAPES.find((x) => x.kind === sh.shape)?.label ?? ''), onclick: () => this.openOptions('shape', shapeBtn) }, shapeIcon(sh.shape, 22), icon('chevronDown', 'icon xs'));
        parts.push(
          shapeBtn,
          sep(),
          this.pickerButton(sh.stroke, 'Cor do contorno', (c) => settings.update({ shape: { ...settings.get().shape, stroke: c } }), s.penColors, (list) => settings.update({ penColors: list })),
          ...SHAPE_WIDTHS.map((v) => sizeDot(v, sh.strokeWidth === v, 1.6, () => settings.update({ shape: { ...settings.get().shape, strokeWidth: v } }))),
          sep(),
          this.fillButton(),
        );
        break;
      }
      case 'laser':
        parts.push(swatches(LASER_COLORS, s.laserColor, (c) => settings.update({ laserColor: c }), { size: 'sm', label: 'Cor do laser' }), h('span', { class: 'tb-hint' }, 'Aponte para explicar — o rastro some sozinho'));
        break;
      case 'hand':
        parts.push(h('span', { class: 'tb-hint' }, 'Arraste para rolar · pinça ou Ctrl + roda para zoom'));
        break;
      case 'eyedropper':
        parts.push(h('span', { class: 'tb-hint' }, 'Toque na página para capturar uma cor'));
        break;
    }
    this.ctx.replaceChildren(...(parts.filter(Boolean) as Node[]));
  }

  private quickColors(colors: readonly string[], current: string, onPick: (c: string) => void): HTMLElement {
    const n = isNarrow() ? 5 : 8;
    const list = colors.slice(0, n);
    return swatches(list, current, (c) => {
      onPick(c);
      settings.pushRecentColor(c);
    }, { size: 'sm' });
  }

  private pickerButton(color: string, label: string, onChange: (c: string) => void, favorites?: string[], onFavorites?: (l: string[]) => void): HTMLButtonElement {
    const b = colorButton(color, label, () => popover(b, colorPicker({ value: color, onChange, favorites, onFavorites }), { title: label }));
    return b;
  }

  private fillButton(): HTMLButtonElement {
    const sh = settings.get().shape;
    const b = h('button', {
      type: 'button',
      class: 'btn sm ghost fill-btn',
      title: 'Preenchimento',
      onclick: () =>
        popover(
          b,
          h(
            'div',
            null,
            colorPicker({
              value: sh.fill ?? '#ffe14d',
              onChange: (c) => settings.update({ shape: { ...settings.get().shape, fill: c } }),
              none: { label: 'Sem preenchimento', selected: !sh.fill, onPick: () => settings.update({ shape: { ...settings.get().shape, fill: null } }) },
            }),
            slider('Opacidade do preenchimento', { min: 10, max: 100, value: Math.round(sh.fillOpacity * 100), format: (v) => v + '%', onInput: (v) => settings.update({ shape: { ...settings.get().shape, fillOpacity: v / 100 } }) }),
          ),
          { title: 'Preenchimento' },
        ),
    }, h('span', { class: 'fill-swatch' + (sh.fill ? '' : ' none'), style: sh.fill ? { background: sh.fill } : {} }), 'Preench.');
    return b;
  }

  private textControls(style: TextStyle): HTMLElement[] {
    const font = h('select', { class: 'input sm font-sel', 'aria-label': 'Fonte', onchange: () => this.setText({ font: font.value as FontKey }) });
    for (const [k, f] of Object.entries(FONTS)) font.append(h('option', { value: k, selected: k === style.font, style: { fontFamily: f.stack } }, f.label));
    const size = h('select', { class: 'input sm size-sel', 'aria-label': 'Tamanho', onchange: () => this.setText({ fontSize: Number(size.value) }) });
    const sizes = TEXT_SIZES.includes(style.fontSize) ? TEXT_SIZES : [...TEXT_SIZES, style.fontSize].sort((a, b) => a - b);
    for (const v of sizes) size.append(h('option', { value: String(v), selected: v === style.fontSize }, String(v)));
    const flag = (ic: IconName, label: string, key: 'bold' | 'italic' | 'underline' | 'strike') =>
      h('button', { type: 'button', class: 'icon-btn sm', 'aria-pressed': String(style[key]), title: label, 'aria-label': label, onclick: () => this.setText({ [key]: !style[key] }) }, icon(ic));
    const bg = h('button', {
      type: 'button',
      class: 'btn sm ghost fill-btn',
      title: 'Fundo (post-it)',
      onclick: () =>
        popover(bg, h('div', null,
          swatches(NOTE_COLORS, style.background, (c) => this.setText({ background: c })),
          h('button', { type: 'button', class: 'chip', onclick: () => this.setText({ background: null }) }, h('span', { class: 'none-swatch' }), 'Sem fundo'),
        ), { title: 'Fundo do texto' }),
    }, h('span', { class: 'fill-swatch' + (style.background ? '' : ' none'), style: style.background ? { background: style.background } : {} }), 'Fundo');
    return [
      font,
      size,
      flag('bold', 'Negrito', 'bold'),
      flag('italic', 'Itálico', 'italic'),
      flag('underline', 'Sublinhado', 'underline'),
      flag('strike', 'Tachado', 'strike'),
      seg([{ value: 'left', label: 'Esquerda', icon: 'textLeft' }, { value: 'center', label: 'Centro', icon: 'textCenter' }, { value: 'right', label: 'Direita', icon: 'textRight' }] as { value: TextAlign; label: string; icon: IconName }[], style.align, (v) => this.setText({ align: v }), { iconsOnly: true, label: 'Alinhamento' }),
      this.pickerButton(style.color, 'Cor do texto', (c) => this.setText({ color: c }), settings.get().penColors, (l) => settings.update({ penColors: l })),
      bg,
    ];
  }

  /** Aplica estilo de texto: preferências + texto em edição + textos selecionados. */
  setText(patch: Partial<TextStyle>): void {
    const s = settings.get();
    settings.update({ text: { ...s.text, ...patch } });
    const ed = this.ed;
    if (ed.textEditor.active) {
      ed.textEditor.updateStyle(patch);
      this.renderContext();
      return;
    }
    if (ed.selection) {
      const map = new Map();
      for (const el of ed.selectedElements()) {
        if (el.type !== 'text') continue;
        const n = { ...el, ...patch };
        map.set(el.id, { ...n, h: measureTextLayout(n).height });
      }
      if (map.size) ed.updateElements(ed.selection.pageId, map, 'Formatar texto');
      this.renderContext();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Painéis completos de opções                                         */
  /* ------------------------------------------------------------------ */

  private openOptions(id: ToolButtonId, anchor: HTMLElement): void {
    const s = settings.get();
    const ed = this.ed;
    let body: HTMLElement | null = null;
    let title = '';
    switch (id) {
      case 'pen': {
        title = 'Caneta';
        const kinds = h('div', { class: 'pen-grid' });
        const renderKinds = () => {
          const cur = settings.get().pen;
          kinds.replaceChildren(
            ...PEN_KINDS.map((k: PenKind) =>
              h('button', {
                type: 'button',
                class: 'pen-opt' + (cur.kind === k ? ' active' : ''),
                'aria-pressed': String(cur.kind === k),
                title: PEN_PRESETS[k].hint,
                onclick: () => {
                  settings.update({ pen: { ...settings.get().pen, kind: k } });
                  renderKinds();
                  renderSize();
                },
              }, penSample(ed.renderer, k, cur.color, Math.max(2.4, Math.min(cur.sizes[k], 9)), PEN_PRESETS[k].opacity * cur.opacity, cur.taper || PEN_PRESETS[k].taper, 86, 30), h('span', null, PEN_PRESETS[k].label)),
            ),
          );
        };
        const sizeWrap = h('div');
        const renderSize = () => {
          const cur = settings.get().pen;
          const p = PEN_PRESETS[cur.kind];
          sizeWrap.replaceChildren(
            slider('Espessura', {
              min: p.min,
              max: p.max,
              step: 0.1,
              value: cur.sizes[cur.kind],
              format: (v) => v.toFixed(1),
              onInput: (v) => settings.update({ pen: { ...settings.get().pen, sizes: { ...settings.get().pen.sizes, [cur.kind]: v } } }),
            }),
          );
        };
        renderKinds();
        renderSize();
        body = h(
          'div',
          { class: 'tool-opts' },
          section('Tipo', kinds),
          sizeWrap,
          slider('Opacidade', { min: 10, max: 100, value: Math.round(s.pen.opacity * 100), format: (v) => v + '%', onInput: (v) => settings.update({ pen: { ...settings.get().pen, opacity: v / 100 } }), onCommit: () => renderKinds() }),
          slider('Estabilização do traço', { min: 0, max: 100, value: Math.round(s.smoothing * 100), format: (v) => v + '%', onInput: (v) => settings.update({ smoothing: v / 100 }) }),
          toggle('Pontas afinadas', s.pen.taper, (v) => {
            settings.update({ pen: { ...settings.get().pen, taper: v } });
            renderKinds();
          }, 'Início e fim do traço mais finos, como pincel'),
          toggle('Usar pressão da caneta', s.pressure, (v) => settings.update({ pressure: v }), 'Sem caneta, a espessura varia com a velocidade'),
          toggle('Segurar para linha reta', s.holdToStraighten, (v) => settings.update({ holdToStraighten: v }), 'Pare ~0,6 s no fim do traço'),
          section('Cor', colorPicker({ value: s.pen.color, onChange: (c) => settings.update({ pen: { ...settings.get().pen, color: c } }), favorites: s.penColors, onFavorites: (l) => settings.update({ penColors: l }) })),
        );
        break;
      }
      case 'highlighter':
        title = 'Marca-texto';
        body = h(
          'div',
          { class: 'tool-opts' },
          slider('Espessura', { min: 4, max: 60, value: s.highlighter.size, onInput: (v) => settings.update({ highlighter: { ...settings.get().highlighter, size: v } }) }),
          slider('Opacidade', { min: 15, max: 85, value: Math.round(s.highlighter.opacity * 100), format: (v) => v + '%', onInput: (v) => settings.update({ highlighter: { ...settings.get().highlighter, opacity: v / 100 } }) }),
          toggle('Linha reta automática', s.highlighter.straight, (v) => settings.update({ highlighter: { ...settings.get().highlighter, straight: v } }), 'Ímã na horizontal: ideal para grifar texto'),
          section('Cor', colorPicker({ value: s.highlighter.color, onChange: (c) => settings.update({ highlighter: { ...settings.get().highlighter, color: c } }), favorites: s.highlighterColors, onFavorites: (l) => settings.update({ highlighterColors: l }) })),
        );
        break;
      case 'eraser':
        title = 'Borracha';
        body = h(
          'div',
          { class: 'tool-opts' },
          seg([{ value: 'partial', label: 'Parcial (precisa)' }, { value: 'stroke', label: 'Traço inteiro' }] as const, s.eraser.mode, (v) => settings.update({ eraser: { ...settings.get().eraser, mode: v } })),
          slider('Tamanho', { min: 4, max: 120, value: s.eraser.size, format: (v) => v + ' px', onInput: (v) => settings.update({ eraser: { ...settings.get().eraser, size: v } }) }),
          toggle('Apagar só marca-texto', s.eraser.highlighterOnly, (v) => settings.update({ eraser: { ...settings.get().eraser, highlighterOnly: v } }), 'Preserva a escrita por baixo do grifo'),
          h('p', { class: 'hint' }, 'A borracha apaga traços e formas. Textos e imagens: use a Seleção e toque em Excluir. Botão borracha da caneta também funciona.'),
          h('button', {
            type: 'button',
            class: 'btn danger',
            onclick: async () => {
              const id = ed.currentPageId;
              const page = ed.getPage(id);
              if (!page?.elements.length) return;
              if (await confirmDialog('Limpar a página?', 'Tudo nesta página será apagado (dá para desfazer).', 'Limpar', true)) ed.commitPage(id, { ...page, elements: [] }, 'Limpar página');
            },
          }, icon('trash'), 'Limpar página inteira'),
        );
        break;
      case 'select':
        title = 'Seleção';
        body = h(
          'div',
          { class: 'tool-opts' },
          seg([{ value: 'lasso', label: 'Laço livre', icon: 'lasso' }, { value: 'rect', label: 'Retângulo', icon: 'selectRect' }] as const, s.select.mode, (v) => settings.update({ select: { mode: v } })),
          h('ul', { class: 'tips' },
            h('li', null, 'Toque num item para selecioná-lo; arraste no vazio para laçar vários.'),
            h('li', null, 'Cantos redimensionam, a alça de cima gira (ímã em 90°).'),
            h('li', null, 'Toque duplo num texto para editar.'),
            h('li', null, 'Shift + clique adiciona/remove itens da seleção.'),
          ),
        );
        break;
      case 'text':
        title = 'Texto';
        body = h(
          'div',
          { class: 'tool-opts' },
          section('Fonte', h('div', { class: 'font-list' }, ...Object.entries(FONTS).map(([k, f]) =>
            h('button', { type: 'button', class: 'font-opt' + (s.text.font === k ? ' active' : ''), style: { fontFamily: f.stack }, onclick: () => this.setText({ font: k as FontKey }) }, f.label),
          ))),
          slider('Tamanho', { min: 8, max: 120, value: s.text.fontSize, onInput: (v) => this.setText({ fontSize: v }) }),
          section('Cor', colorPicker({ value: s.text.color, onChange: (c) => this.setText({ color: c }), favorites: s.penColors, onFavorites: (l) => settings.update({ penColors: l }) })),
          section('Fundo (post-it)', swatches(NOTE_COLORS, s.text.background, (c) => this.setText({ background: c })), h('button', { type: 'button', class: 'chip', onclick: () => this.setText({ background: null }) }, h('span', { class: 'none-swatch' }), 'Sem fundo')),
        );
        break;
      case 'shape': {
        title = 'Formas';
        const grid = h('div', { class: 'shape-grid' });
        const renderGrid = () =>
          grid.replaceChildren(
            ...SHAPES.map((x) =>
              h('button', {
                type: 'button',
                class: 'shape-opt' + (settings.get().shape.shape === x.kind ? ' active' : ''),
                title: x.label,
                'aria-label': x.label,
                onclick: () => {
                  settings.update({ shape: { ...settings.get().shape, shape: x.kind as ShapeKind } });
                  renderGrid();
                },
              }, shapeIcon(x.kind, 26), h('span', null, x.label)),
            ),
          );
        renderGrid();
        body = h(
          'div',
          { class: 'tool-opts' },
          grid,
          slider('Espessura do contorno', { min: 1, max: 24, value: s.shape.strokeWidth, onInput: (v) => settings.update({ shape: { ...settings.get().shape, strokeWidth: v } }) }),
          seg([{ value: 'solid', label: 'Contínua' }, { value: 'dashed', label: 'Tracejada' }, { value: 'dotted', label: 'Pontilhada' }] as { value: DashKind; label: string }[], s.shape.dash, (v) => settings.update({ shape: { ...settings.get().shape, dash: v } })),
          section('Cor do contorno', colorPicker({ value: s.shape.stroke, onChange: (c) => settings.update({ shape: { ...settings.get().shape, stroke: c } }), favorites: s.penColors, onFavorites: (l) => settings.update({ penColors: l }) })),
          h('p', { class: 'hint' }, 'Shift: proporção 1:1 e ângulos de 15°. Alt: desenhar a partir do centro. Um toque cria a forma em tamanho padrão.'),
        );
        break;
      }
      case 'laser':
        title = 'Laser';
        body = h('div', { class: 'tool-opts' }, swatches(LASER_COLORS, s.laserColor, (c) => settings.update({ laserColor: c })));
        break;
      case 'hand':
        title = 'Mão';
        body = h('div', { class: 'tool-opts' }, h('p', { class: 'hint' }, 'Com a mão ativa, um dedo (ou o mouse) só rola a página. Em qualquer ferramenta: dois dedos rolam e dão zoom; espaço + arrastar no computador.'));
        break;
      case 'eyedropper':
        title = 'Conta-gotas';
        body = h('div', { class: 'tool-opts' }, h('p', { class: 'hint' }, 'Toque em qualquer ponto da página para usar aquela cor na ferramenta anterior (ou na seleção).'));
        break;
    }
    if (body) popover(anchor, body, { title, className: 'opts-pop' });
  }

  /* ------------------------------------------------------------------ */
  /* Imagens                                                             */
  /* ------------------------------------------------------------------ */

  private imageMenu(anchor: HTMLElement): void {
    const view = this.view;
    const canReadClipboard = !hosted && typeof navigator.clipboard?.read === 'function';
    menu(anchor, [
      {
        label: 'Galeria ou arquivos',
        icon: 'image',
        run: async () => {
          const files = await pickFiles('image/*', true);
          if (files.length) await view.insertImageFiles(files);
        },
      },
      isCoarse()
        ? {
            label: 'Tirar foto',
            icon: 'camera',
            run: async () => {
              const files = await pickFiles('image/*', false, 'environment');
              if (files.length) await view.insertImageFiles(files);
            },
          }
        : null,
      canReadClipboard
        ? {
            label: 'Colar imagem copiada',
            icon: 'paste',
            run: async () => {
              try {
                const files: File[] = [];
                for (const item of await navigator.clipboard.read()) {
                  const type = item.types.find((t) => t.startsWith('image/'));
                  if (type) files.push(new File([await item.getType(type)], 'colado', { type }));
                }
                if (files.length) await view.insertImageFiles(files);
                else toast('Não há imagem na área de transferência.');
              } catch {
                toast('Sem permissão para ler a área de transferência. Use Ctrl+V.');
              }
            },
          }
        : null,
      'sep',
      {
        label: 'Criar sticker de uma foto',
        icon: 'scissors',
        run: async () => {
          const [file] = await pickFiles('image/*');
          if (file) openStickerMaker(view, file);
        },
      },
      { label: 'Usar foto como fundo da página', icon: 'paper', run: () => openPaperDialog(view, { focusImage: true }) },
    ], { title: 'Inserir imagem' });
  }
}

function sep(): HTMLElement {
  return h('span', { class: 'tb-sep', 'aria-hidden': 'true' });
}

/** Botão de espessura: um ponto do tamanho proporcional. */
function sizeDot(value: number, active: boolean, scale: number, onclick: () => void): HTMLButtonElement {
  const d = clamp(value * scale, 3, 20);
  return h('button', { type: 'button', class: 'size-dot' + (active ? ' active' : ''), title: `Espessura ${value}`, 'aria-label': `Espessura ${value}`, 'aria-pressed': String(active), onclick },
    h('span', { style: { width: d + 'px', height: d + 'px' } }));
}

function chipToggle(label: string, on: boolean, change: (v: boolean) => void, title?: string): HTMLButtonElement {
  return h('button', { type: 'button', class: 'chip' + (on ? ' active' : ''), 'aria-pressed': String(on), title: title ?? label, onclick: () => change(!on) }, label);
}
