import type { Cover, CoverPattern, PageBackground, PageSize } from '../core/types';
import { COVER_COLORS, SECTION_COLORS } from '../core/color';
import { DEFAULT_COVER, PAGE_SIZES, PAPER_PRESETS } from '../core/presets';
import { prepareImage, storeAsset } from '../storage/assets';
import type { App, NewNotebookOptions } from './app';
import { h, icon, pickFiles } from './dom';
import { openDialog, popover, toast } from './overlay';
import { section, swatches } from './controls';
import { colorButton, colorPicker } from './color-picker';
import { coverElement, paperPreview } from './visuals';

const COVER_PATTERNS: { value: CoverPattern; label: string }[] = [
  { value: 'solid', label: 'Lisa' },
  { value: 'stripes', label: 'Listras' },
  { value: 'dots', label: 'Bolinhas' },
  { value: 'grid', label: 'Xadrez' },
  { value: 'diagonal', label: 'Diagonal' },
  { value: 'waves', label: 'Ondas' },
  { value: 'hearts', label: 'Corações' },
];

/** Editor de capa reutilizável (cor, padrão e foto) com prévia ao vivo. */
function coverEditor(app: App, initial: Cover, getTitle: () => string, onChange: (c: Cover) => void): { el: HTMLElement; refresh(): void } {
  let cover = { ...initial };
  const preview = h('div', { class: 'cover-preview' });
  const refresh = () => preview.replaceChildren(coverElement(app.repo, cover, getTitle()));
  const set = (p: Partial<Cover>) => {
    cover = { ...cover, ...p };
    onChange(cover);
    refresh();
    syncPatterns();
  };
  const custom = colorButton(cover.color, 'Outra cor', () =>
    popover(custom, colorPicker({ value: cover.color, onChange: (c) => set({ color: c }) }), { title: 'Cor da capa' }),
  );
  const patterns = h('div', { class: 'chips wrap' });
  const syncPatterns = () => {
    patterns.replaceChildren(
      ...COVER_PATTERNS.map((p) =>
        h('button', { type: 'button', class: 'chip' + (cover.pattern === p.value ? ' active' : ''), onclick: () => set({ pattern: p.value }) }, p.label),
      ),
    );
  };
  syncPatterns();
  const photoRow = h(
    'div',
    { class: 'opt-row' },
    h('button', {
      type: 'button',
      class: 'btn',
      onclick: async () => {
        const [file] = await pickFiles('image/*');
        if (!file) return;
        try {
          const img = await prepareImage(file, 1200, false);
          const asset = await storeAsset(app.repo, img.blob, img.w, img.h);
          set({ imageAssetId: asset.id });
        } catch (e) {
          toast((e as Error).message, { error: true });
        }
      },
    }, icon('image'), 'Foto da galeria'),
    h('button', { type: 'button', class: 'btn ghost', onclick: () => set({ imageAssetId: null }) }, icon('close'), 'Sem foto'),
  );
  refresh();
  const el = h(
    'div',
    { class: 'cover-editor' },
    preview,
    h(
      'div',
      { class: 'cover-fields' },
      section('Cor da capa', h('div', { class: 'opt-row wrap' }, swatches(COVER_COLORS, cover.color, (c) => set({ color: c })), custom)),
      section('Estampa', patterns),
      section('Foto', photoRow),
    ),
  );
  return { el, refresh };
}

/** Diálogo "Novo caderno": título, capa, papel, tamanho, matérias e pasta. */
export async function newNotebookDialog(app: App): Promise<NewNotebookOptions | null> {
  const folders = await app.repo.listFolders();
  let cover: Cover = { ...DEFAULT_COVER, color: COVER_COLORS[Math.floor(Math.random() * 6)] };
  let bg: PageBackground = PAPER_PRESETS[0].bg;
  let size: PageSize = { w: PAGE_SIZES[0].w, h: PAGE_SIZES[0].h };

  const title = h('input', { class: 'input', value: '', placeholder: 'Ex.: Anotações de Cálculo', maxLength: 80, 'aria-label': 'Título do caderno' });
  const ce = coverEditor(app, cover, () => title.value || 'Novo caderno', (c) => (cover = c));
  title.addEventListener('input', () => ce.refresh());

  const papers = h('div', { class: 'paper-grid' });
  const renderPapers = () => {
    papers.replaceChildren(
      ...PAPER_PRESETS.map((p) =>
        h(
          'button',
          {
            type: 'button',
            class: 'paper-opt' + (p.bg === bg ? ' active' : ''),
            'aria-pressed': String(p.bg === bg),
            onclick: () => {
              bg = p.bg;
              renderPapers();
            },
          },
          paperPreview(p.bg, size, 64),
          h('span', null, p.name),
        ),
      ),
    );
  };
  renderPapers();

  const sizeSel = h('select', {
    class: 'input',
    'aria-label': 'Tamanho da página',
    onchange: () => {
      const s = PAGE_SIZES[sizeSel.selectedIndex];
      size = { w: s.w, h: s.h };
      renderPapers();
    },
  });
  for (const s of PAGE_SIZES) sizeSel.append(h('option', null, s.label));

  const subjects = h('input', { class: 'input', placeholder: 'Ex.: Matemática, Português, História', 'aria-label': 'Matérias' });
  const folderSel = h('select', { class: 'input', 'aria-label': 'Pasta' }, h('option', { value: '' }, 'Sem pasta'));
  for (const f of folders) folderSel.append(h('option', { value: f.id }, f.name));

  const d = openDialog({
    title: 'Novo caderno',
    wide: true,
    body: h(
      'div',
      { class: 'form' },
      h('label', { class: 'field' }, h('span', null, 'Título'), title),
      ce.el,
      section('Papel', papers),
      h(
        'div',
        { class: 'grid-2' },
        h('label', { class: 'field' }, h('span', null, 'Tamanho da página'), sizeSel),
        folders.length ? h('label', { class: 'field' }, h('span', null, 'Pasta'), folderSel) : null,
      ),
      h('label', { class: 'field' }, h('span', null, 'Matérias / seções (opcional, separadas por vírgula)'), subjects, h('small', { class: 'hint' }, 'Cada matéria vira uma divisória colorida, como num caderno universitário.')),
    ),
    actions: [
      { label: 'Cancelar', kind: 'ghost', value: null },
      { label: 'Criar caderno', kind: 'primary', value: 'ok' },
    ],
  });
  setTimeout(() => title.focus(), 50);
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') d.close('ok');
  });
  if ((await d.closed) !== 'ok') return null;
  const sections = subjects.value
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 24)
    .map((t, i) => ({ title: t, color: SECTION_COLORS[i % SECTION_COLORS.length] }));
  return {
    title: title.value.trim() || 'Caderno sem título',
    cover,
    pageSize: size,
    background: bg,
    sections,
    folderId: folderSel.value || null,
  };
}

export async function editCoverDialog(app: App, initial: Cover, title: string): Promise<Cover | null> {
  let cover = initial;
  const ce = coverEditor(app, initial, () => title, (c) => (cover = c));
  const d = openDialog({
    title: 'Capa do caderno',
    body: ce.el,
    actions: [
      { label: 'Cancelar', kind: 'ghost', value: null },
      { label: 'Salvar capa', kind: 'primary', value: 'ok' },
    ],
  });
  return (await d.closed) === 'ok' ? cover : null;
}
