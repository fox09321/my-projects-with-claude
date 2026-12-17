import type { ID, ImageFit, PageBackground } from '../core/types';
import { PAPER_PRESETS, PATTERNS } from '../core/presets';
import { LINE_COLORS, PAPER_COLORS, isDark } from '../core/color';
import { drawPaper } from '../render/paper';
import { prepareImage, storeAsset } from '../storage/assets';
import { settings } from '../storage/settings';
import type { NotebookView } from './notebook-view';
import { h, icon, isNarrow, nodes, pickFiles } from './dom';
import { openDialog, popover, toast } from './overlay';
import { section, seg, slider, swatches, toggle } from './controls';
import { colorButton, colorPicker } from './color-picker';
import { paperPreview } from './visuals';

const MARGIN_COLORS = ['#ef8a8a', '#e8553e', '#f2a516', '#a9c4ee', '#9fd3c7', '#9a9a9a'];
const FITS: { value: ImageFit; label: string }[] = [
  { value: 'cover', label: 'Cobrir' },
  { value: 'contain', label: 'Caber' },
  { value: 'stretch', label: 'Esticar' },
  { value: 'tile', label: 'Repetir' },
];

type Scope = 'page' | 'section' | 'all';

/**
 * Diálogo "Papel": modelos prontos, padrão (pautado, quadriculado, pontilhado, planners…),
 * cores do papel/linhas/margem, espaçamento, espessura, foto de fundo e escopo
 * (esta página, a seção ou o caderno todo), com prévia ao vivo.
 */
export function openPaperDialog(view: NotebookView, opts: { pageId?: ID; focusImage?: boolean } = {}): void {
  const ed = view.editor;
  const pageId = opts.pageId ?? ed.currentPageId;
  const page = ed.getPage(pageId);
  if (!page) return;
  const size = ed.pageSize;
  let bg: PageBackground = page.background;
  let scope: Scope = 'page';
  let alsoDefault = false;

  /* ---------- prévia ---------- */
  const previewW = isNarrow() ? 112 : 200;
  const previewH = Math.round((previewW * size.h) / size.w);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const preview = h('canvas', { class: 'pd-preview', width: Math.round(previewW * dpr), height: Math.round(previewH * dpr), 'aria-label': 'Prévia do papel', role: 'img' });
  preview.style.width = previewW + 'px';
  preview.style.height = previewH + 'px';
  const drawPreview = () => {
    const ctx = preview.getContext('2d')!;
    const s = (previewW / size.w) * dpr;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    const img = bg.image ? ed.images.get(bg.image.assetId) : null;
    if (bg.image && !img) void ed.images.load(bg.image.assetId).then(() => drawPreview());
    drawPaper(ctx, bg, size.w, size.h, { scale: s, image: img ? { source: img.source, w: img.w, h: img.h } : null });
  };
  const detail = h('div', { class: 'pd-detail' });
  const drawDetail = () => detail.replaceChildren(paperPreview(bg, size, previewW));

  let raf = 0;
  const refreshPreview = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      drawPreview();
      drawDetail();
    });
  };

  /* ---------- controles ---------- */
  const controls = h('div', { class: 'pd-controls' });
  /** rebuild = reconstrói os controles (seleções); sliders e seletor de cor só atualizam a prévia */
  const set = (patch: Partial<PageBackground>, rebuild = true) => {
    bg = { ...bg, ...patch };
    refreshPreview();
    if (rebuild) renderControls();
  };

  const customColor = (current: string, label: string, apply: (c: string) => void) => {
    const b = colorButton(current, label, () =>
      popover(b, colorPicker({ value: current, onChange: (c) => apply(c) }), { title: label, onClose: () => renderControls() }),
    );
    return b;
  };

  const chooseImage = async () => {
    const [file] = await pickFiles('image/*');
    if (!file) return;
    try {
      toast('Preparando imagem…', { ms: 1500 });
      const prepared = await prepareImage(file, Math.max(settings.get().imageMax, 2048), true);
      const asset = await storeAsset(view.app.repo, prepared.blob, prepared.w, prepared.h);
      await ed.images.load(asset.id);
      // foto de fundo: papel liso por baixo por padrão (o usuário pode voltar o padrão)
      set({ image: { assetId: asset.id, fit: bg.image?.fit ?? 'cover', opacity: bg.image?.opacity ?? 1 } });
    } catch (e) {
      toast((e as Error).message || 'Não foi possível abrir a imagem.', { error: true });
    }
  };

  const renderControls = () => {
    const presets = h(
      'div',
      { class: 'preset-grid' },
      ...PAPER_PRESETS.map((p) =>
        h('button', { type: 'button', class: 'preset-opt', title: p.name, onclick: () => set({ ...p.bg, image: bg.image }) }, paperPreview(p.bg, size, 58), h('span', null, p.name)),
      ),
    );
    const patterns = h(
      'div',
      { class: 'pattern-grid', role: 'radiogroup', 'aria-label': 'Padrão do papel' },
      ...PATTERNS.map((p) =>
        h(
          'button',
          { type: 'button', role: 'radio', 'aria-checked': String(bg.pattern === p.kind), class: 'pattern-opt' + (bg.pattern === p.kind ? ' active' : ''), onclick: () => set({ pattern: p.kind }) },
          paperPreview({ ...bg, pattern: p.kind }, size, 62),
          h('span', null, p.label),
        ),
      ),
    );
    const dark = isDark(bg.paperColor);
    const imageBlock = bg.image
      ? h(
          'div',
          { class: 'pd-image' },
          seg(FITS, bg.image.fit, (v) => set({ image: { ...bg.image!, fit: v } }, false), { label: 'Ajuste da imagem' }),
          slider('Opacidade da imagem', { min: 10, max: 100, value: Math.round(bg.image.opacity * 100), format: (v) => v + '%', onInput: (v) => set({ image: { ...bg.image!, opacity: v / 100 } }, false) }),
          h(
            'div',
            { class: 'opt-row' },
            h('button', { type: 'button', class: 'btn sm', onclick: chooseImage }, icon('image'), 'Trocar foto'),
            h('button', { type: 'button', class: 'btn sm ghost danger-text', onclick: () => set({ image: null }) }, icon('trash'), 'Remover'),
          ),
        )
      : h(
          'div',
          { class: 'pd-image' },
          h('p', { class: 'hint' }, 'Use uma foto, um planner ou uma folha escaneada como fundo. Seus traços ficam por cima.'),
          h('button', { type: 'button', class: 'btn', onclick: chooseImage }, icon('image'), 'Escolher imagem da galeria'),
        );

    controls.replaceChildren(
      ...nodes(
      section('Modelos prontos', presets),
      section('Padrão', patterns),
      section(
        'Cor do papel',
        h(
          'div',
          { class: 'opt-row wrap' },
          swatches(PAPER_COLORS.map((c) => c.color), bg.paperColor, (c) => {
            // papel escuro pede linhas claras (e vice-versa)
            const lines = isDark(c) !== dark ? (isDark(c) ? '#4f6a8a' : '#a9c4ee') : bg.lineColor;
            set({ paperColor: c, lineColor: lines });
          }),
          customColor(bg.paperColor, 'Cor do papel personalizada', (c) => set({ paperColor: c }, false)),
        ),
      ),
      bg.pattern !== 'blank'
        ? section(
            'Linhas',
            h('div', { class: 'opt-row wrap' }, swatches(LINE_COLORS, bg.lineColor, (c) => set({ lineColor: c })), customColor(bg.lineColor, 'Cor das linhas personalizada', (c) => set({ lineColor: c }, false))),
            slider('Espaçamento', { min: 10, max: 80, value: bg.spacing, format: (v) => v + ' px', onInput: (v) => set({ spacing: v }, false) }),
            slider('Espessura', { min: 0.5, max: 4, step: 0.25, value: bg.lineWidth, format: (v) => v.toFixed(2).replace(/0$/, ''), onInput: (v) => set({ lineWidth: v }, false) }),
          )
        : null,
      section(
        'Margem',
        toggle('Linha de margem', bg.margin, (v) => set({ margin: v }), 'A linha vermelha vertical do caderno'),
        bg.margin ? h('div', { class: 'opt-row wrap' }, swatches(MARGIN_COLORS, bg.marginColor, (c) => set({ marginColor: c })), customColor(bg.marginColor, 'Cor da margem', (c) => set({ marginColor: c }, false))) : null,
      ),
      h('section', { class: 'opt-section', id: 'pd-image' }, h('h3', null, 'Imagem de fundo'), imageBlock),
      section(
        'Aplicar em',
        seg(
          [
            { value: 'page', label: 'Esta página' },
            { value: 'section', label: 'Esta seção' },
            { value: 'all', label: 'Caderno todo' },
          ] as const,
          scope,
          (v) => {
            scope = v;
            renderControls();
          },
          { label: 'Aplicar em' },
        ),
        scope !== 'all' ? toggle('Usar também nas próximas páginas', alsoDefault, (v) => (alsoDefault = v), 'Novas páginas e seções nascem com este papel') : h('p', { class: 'hint' }, 'Todas as páginas e as próximas que você criar.'),
      ),
      ),
    );
  };

  renderControls();
  drawPreview();
  drawDetail();

  const apply = () => {
    let ids: ID[];
    if (scope === 'page') ids = [pageId];
    else if (scope === 'section') ids = [...(ed.notebook.sections[ed.sectionOfPage(pageId)]?.pageIds ?? [pageId])];
    else ids = ed.order;
    ed.setBackground(ids, bg, alsoDefault || scope === 'all');
    toast(scope === 'page' ? 'Papel aplicado à página' : `Papel aplicado a ${ids.length} página${ids.length > 1 ? 's' : ''}`, { action: { label: 'Desfazer', run: () => ed.undo() } });
  };

  const d = openDialog({
    title: 'Papel',
    wide: true,
    className: 'paper-dlg',
    body: h('div', { class: 'pd-layout' }, h('div', { class: 'pd-side' }, preview, detail, h('p', { class: 'hint center' }, 'Prévia · detalhe ampliado')), controls),
    actions: [
      { label: 'Cancelar', kind: 'ghost' },
      { label: 'Aplicar', kind: 'primary', run: apply },
    ],
  });
  if (opts.focusImage) {
    requestAnimationFrame(() => d.el.querySelector('#pd-image')?.scrollIntoView({ block: 'center' }));
    void chooseImage();
  }
}
