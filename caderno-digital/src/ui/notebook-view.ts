import type { ID, Notebook, Page, PageElement, Vec } from '../core/types';
import { clamp } from '../core/geometry';
import { isRecolorable } from '../core/elements';
import { Editor, type EditorCallbacks } from '../editor/editor';
import { isTyping } from '../editor/input';
import type { ToolId } from '../editor/tool';
import { prepareImage, storeAsset } from '../storage/assets';
import { settings } from '../storage/settings';
import { canSaveFiles, whenSaveReady } from '../platform';
import type { App } from './app';
import { h, icon, iconButton, isCoarse, isNarrow } from './dom';
import { closeAllPopovers, confirmDialog, menu, openDialog, popover, promptDialog, toast, type MenuItem } from './overlay';
import { colorPicker } from './color-picker';
import { Toolbar } from './toolbar';
import { PagesPanel } from './pages-panel';
import { openPaperDialog } from './paper-dialog';
import { openSettingsDialog } from './settings-dialog';
import { editCoverDialog } from './notebook-dialogs';
import { exportNotebookBackup, exportNotebookPdf, exportPagePng } from './export';
import { stickerFromSelection } from './stickers';
import { deskColor } from './theme';

const CLIP_MARK = 'application/x-caderno-digital';

/** Tela do caderno aberto: barra superior, barra de ferramentas, palco (editor) e painel de páginas. */
export class NotebookView {
  readonly el: HTMLElement;
  editor!: Editor;
  readonly toolbar: Toolbar;
  readonly pagesPanel: PagesPanel;
  readonly stageWrap: HTMLElement;
  private readonly selbar: HTMLElement;
  private readonly titleBtn: HTMLButtonElement;
  private readonly saveEl: HTMLElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly pageBtn: HTMLButtonElement;
  private readonly zoomLabel: HTMLButtonElement;
  private readonly addPageBtn: HTMLButtonElement;
  private ready = false;
  private selKey = '';
  private cleanups: (() => void)[] = [];

  constructor(
    readonly app: App,
    private readonly initialNotebook: Notebook,
    private readonly initialPages: Page[],
  ) {
    this.titleBtn = h('button', { type: 'button', class: 'nb-title-btn', title: 'Renomear caderno', onclick: () => this.rename() });
    this.saveEl = h('span', { class: 'save-state', role: 'status', title: 'Salvo' }, icon('saved'));
    this.undoBtn = iconButton('undo', 'Desfazer (Ctrl+Z)', () => this.editor.undo());
    this.redoBtn = iconButton('redo', 'Refazer (Ctrl+Shift+Z)', () => this.editor.redo());
    this.pageBtn = h('button', { type: 'button', class: 'page-ind', title: 'Páginas e seções', onclick: () => this.pagesPanel.toggle() }, icon('pages'), h('span', null, '1/1'));
    const moreBtn = iconButton('more', 'Mais opções', () => this.moreMenu(moreBtn));

    const topbar = h(
      'header',
      { class: 'topbar' },
      iconButton('back', 'Voltar à biblioteca', () => this.back()),
      h('div', { class: 'title-wrap' }, this.titleBtn, this.saveEl),
      this.undoBtn,
      this.redoBtn,
      h('span', { class: 'tb-sep hide-sm' }),
      iconButton('paper', 'Papel da página', () => openPaperDialog(this), { class: 'icon-btn hide-sm' }),
      iconButton('plus', 'Nova página', () => this.addPage(), { class: 'icon-btn hide-sm' }),
      this.pageBtn,
      moreBtn,
    );

    this.stageWrap = h('div', { class: 'stage-wrap' });
    this.selbar = h('div', { class: 'selbar', role: 'toolbar', 'aria-label': 'Ações da seleção', hidden: true, 'data-keep-text': '' });
    this.zoomLabel = h('button', { type: 'button', class: 'zoom-label', title: 'Zoom', onclick: () => this.zoomMenu() }, '100%');
    const zoomCtl = h(
      'div',
      { class: 'zoom-ctl' },
      iconButton('minus', 'Diminuir zoom', () => this.editor.zoomBy(1 / 1.25), { class: 'icon-btn sm hide-coarse' }),
      this.zoomLabel,
      iconButton('plus', 'Aumentar zoom', () => this.editor.zoomBy(1.25), { class: 'icon-btn sm hide-coarse' }),
    );
    this.addPageBtn = h('button', { type: 'button', class: 'add-page', hidden: true, onclick: () => this.addPage(true) }, icon('plus'), 'Adicionar página');
    this.stageWrap.append(this.selbar, zoomCtl, this.addPageBtn);

    this.toolbar = new Toolbar(this);
    this.pagesPanel = new PagesPanel(this);
    this.el = h(
      'div',
      { class: 'nb-view' },
      topbar,
      this.toolbar.el,
      h('div', { class: 'nb-main' }, this.stageWrap, this.pagesPanel.el),
    );
    this.applyToolbarPosition();
  }

  /** Cria o editor (precisa estar no DOM para medir o palco). */
  mount(): void {
    this.editor = new Editor(this.stageWrap, this.app.repo, this.initialNotebook, this.initialPages, this.callbacks());
    // o palco vem antes dos controles flutuantes
    this.stageWrap.prepend(this.editor.stage);
    this.editor.accent = settings.get().accent;
    this.editor.deskColor = deskColor();
    this.ready = true;
    this.toolbar.sync();
    this.syncTitle();
    this.syncHistory();
    this.syncPage();
    this.syncZoom();
    this.editor.requestRender();
    this.installListeners();
    if (this.pagesPanel.shouldStartOpen()) this.pagesPanel.toggle(true);
  }

  async destroy(): Promise<void> {
    closeAllPopovers();
    for (const c of this.cleanups) c();
    this.cleanups = [];
    this.ready = false;
    if (this.editor) await this.editor.destroy();
  }

  onThemeChange(): void {
    if (!this.ready) return;
    this.editor.deskColor = deskColor();
    this.editor.accent = settings.get().accent;
    this.editor.requestRender();
  }

  private callbacks(): EditorCallbacks {
    return {
      onHistory: () => {
        if (!this.ready) return;
        this.syncHistory();
        this.pagesPanel.contentChanged();
      },
      onPage: () => this.ready && this.syncPage(),
      onSelection: () => this.ready && this.syncSelection(),
      onTool: () => {
        if (!this.ready) return;
        this.toolbar.sync();
        this.syncSelection();
      },
      onStructure: () => {
        if (!this.ready) return;
        this.syncTitle();
        this.syncPage();
        this.pagesPanel.refresh();
      },
      onCamera: () => {
        if (!this.ready) return;
        this.positionSelbar();
        this.syncZoom();
        this.positionAddPage();
      },
      onSave: (s) => this.syncSave(s),
      onPenDetected: () => toast('Caneta detectada: agora o dedo só rola e dá zoom (mude em Configurações).', { ms: 6500 }),
      onTextEdit: () => this.ready && this.toolbar.sync(),
      toast: (m) => toast(m),
    };
  }

  /* ------------------------------------------------------------------ */
  /* Sincronização da interface                                          */
  /* ------------------------------------------------------------------ */

  applyToolbarPosition(): void {
    const pos = settings.get().toolbar;
    const bottom = pos === 'bottom' || (pos === 'auto' && isNarrow());
    this.el.classList.toggle('tb-bottom', bottom);
  }

  private syncTitle(): void {
    this.titleBtn.textContent = this.editor.notebook.title;
    document.title = this.editor.notebook.title + ' · Caderno Digital';
  }

  private syncHistory(): void {
    this.undoBtn.disabled = !this.editor.history.canUndo;
    this.redoBtn.disabled = !this.editor.history.canRedo;
  }

  private syncPage(): void {
    const ed = this.editor;
    const label = this.pageBtn.querySelector('span')!;
    label.textContent = `${ed.currentIndex + 1}/${ed.slots.length}`;
    this.pagesPanel.markCurrent();
  }

  private syncZoom(): void {
    this.zoomLabel.textContent = Math.round(this.editor.camera.zoom * 100) + '%';
  }

  private syncSave(state: 'saving' | 'saved' | 'error'): void {
    const map = { saving: ['saving', 'Salvando…'], saved: ['saved', 'Salvo neste dispositivo'], error: ['warn', 'Erro ao salvar — tentaremos de novo'] } as const;
    const [ic, text] = map[state];
    this.saveEl.replaceChildren(icon(ic));
    this.saveEl.title = text;
    this.saveEl.className = 'save-state ' + state;
    if (state === 'error') toast('Não foi possível salvar. Verifique o espaço de armazenamento.', { error: true });
  }

  /** Botão "Adicionar página" logo abaixo da última página. */
  private positionAddPage(): void {
    const ed = this.editor;
    const last = ed.slots[ed.slots.length - 1];
    if (!last) return;
    const p = ed.camera.toScreen({ x: ed.pageSize.w / 2, y: last.y + ed.pageSize.h });
    const visible = p.y + 24 < ed.viewH && p.y > -40;
    this.addPageBtn.hidden = !visible;
    if (visible) this.addPageBtn.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y + 22)}px) translateX(-50%)`;
  }

  /* ------------------------------------------------------------------ */
  /* Barra flutuante da seleção                                          */
  /* ------------------------------------------------------------------ */

  syncSelection(): void {
    const ed = this.editor;
    const sel = ed.selection;
    if (!sel || ed.selectionBusy || ed.toolId !== 'select' || ed.textEditor.active) {
      this.selbar.hidden = true;
      this.selKey = '';
      return;
    }
    const els = ed.selectedElements();
    const key = sel.pageId + ':' + els.map((e) => e.id).join(',');
    if (key !== this.selKey) {
      this.selKey = key;
      this.buildSelbar(els);
    }
    this.selbar.hidden = false;
    this.positionSelbar();
  }

  private buildSelbar(els: PageElement[]): void {
    const ed = this.editor;
    const single = els.length === 1 ? els[0] : null;
    const b = (ic: Parameters<typeof iconButton>[0], label: string, fn: (e: MouseEvent) => void) => iconButton(ic, label, fn);
    const items: (HTMLElement | null)[] = [
      els.some(isRecolorable)
        ? b('palette', 'Cor', (e) => {
            const first = els.find(isRecolorable)!;
            const current = first.type === 'shape' ? first.stroke : first.type === 'image' ? '#000000' : first.color;
            popover(e.currentTarget as HTMLElement, colorPicker({ value: current, onChange: (c) => ed.recolorSelection(c), favorites: settings.get().penColors }), { title: 'Cor da seleção' });
          })
        : null,
      single?.type === 'text' ? b('edit', 'Editar texto', () => ed.editText(ed.selection!.pageId, single)) : null,
      b('copy', 'Copiar', () => {
        ed.copySelection();
        toast('Copiado — cole em qualquer página');
      }),
      b('cut', 'Recortar', () => ed.cutSelection()),
      b('duplicate', 'Duplicar', () => ed.duplicateSelection()),
      b('front', 'Trazer para frente', () => ed.reorderSelection('front')),
      b('back2', 'Enviar para trás', () => ed.reorderSelection('back')),
      els.length > 1 ? b('alignLeft', 'Alinhar e distribuir', (e) => this.alignMenu(e.currentTarget as HTMLElement)) : null,
      b('rotate', 'Girar 90°', () => ed.rotateSelection(Math.PI / 2)),
      single?.type === 'image' ? b('flip', 'Espelhar', () => ed.flipSelectedImage()) : null,
      b('sticker', 'Transformar em sticker', () => void stickerFromSelection(this)),
      b('trash', 'Excluir', () => ed.deleteSelection()),
    ];
    this.selbar.replaceChildren(...items.filter((x): x is HTMLElement => !!x));
    this.selbar.lastElementChild?.classList.add('danger');
  }

  private positionSelbar(): void {
    if (this.selbar.hidden) return;
    const r = this.editor.selectionScreenRect();
    if (!r) {
      this.selbar.hidden = true;
      return;
    }
    const bw = this.selbar.offsetWidth;
    const bh = this.selbar.offsetHeight;
    const W = this.editor.viewW;
    const H = this.editor.viewH;
    let top = r.y - bh - 52;
    if (top < 8) top = r.y + r.h + 18;
    if (top + bh > H - 8) top = clamp(r.y + 8, 8, H - bh - 8);
    const left = clamp(r.x + r.w / 2 - bw / 2, 8, Math.max(8, W - bw - 8));
    this.selbar.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  private alignMenu(anchor: HTMLElement): void {
    const ed = this.editor;
    menu(anchor, [
      { label: 'Alinhar à esquerda', icon: 'alignLeft', run: () => ed.alignSelection('left') },
      { label: 'Centralizar (horizontal)', icon: 'alignCenterX', run: () => ed.alignSelection('centerX') },
      { label: 'Alinhar à direita', icon: 'alignRight', run: () => ed.alignSelection('right') },
      'sep',
      { label: 'Alinhar ao topo', icon: 'alignTop', run: () => ed.alignSelection('top') },
      { label: 'Centralizar (vertical)', icon: 'alignCenterY', run: () => ed.alignSelection('centerY') },
      { label: 'Alinhar à base', icon: 'alignBottom', run: () => ed.alignSelection('bottom') },
      'sep',
      { label: 'Distribuir na horizontal', icon: 'distH', run: () => ed.alignSelection('distH') },
      { label: 'Distribuir na vertical', icon: 'distV', run: () => ed.alignSelection('distV') },
    ], { title: 'Alinhar' });
  }

  /* ------------------------------------------------------------------ */
  /* Ações                                                               */
  /* ------------------------------------------------------------------ */

  private async back(): Promise<void> {
    await this.app.showLibrary();
  }

  private async rename(): Promise<void> {
    const title = await promptDialog('Renomear caderno', { value: this.editor.notebook.title, ok: 'Salvar', maxLength: 80 });
    if (title) this.editor.updateNotebookMeta({ title });
  }

  addPage(atEnd = false): void {
    const ed = this.editor;
    const id = atEnd ? ed.slots[ed.slots.length - 1]?.id ?? null : ed.currentPageId;
    ed.addPage(id);
    toast('Página adicionada');
  }

  private zoomMenu(): void {
    const ed = this.editor;
    const z = ed.camera.zoom;
    menu(this.zoomLabel, [
      { label: 'Ajustar à largura', icon: 'fit', run: () => ed.fitWidth() },
      ...[0.5, 0.75, 1, 1.5, 2, 3].map((v): MenuItem => ({ label: Math.round(v * 100) + '%', checked: Math.abs(z - v) < 0.01, run: () => ed.setZoom(v) })),
    ], { title: 'Zoom' });
  }

  private moreMenu(anchor: HTMLElement): void {
    const ed = this.editor;
    const save = canSaveFiles();
    menu(anchor, [
      { label: 'Papel da página…', icon: 'paper', run: () => openPaperDialog(this) },
      { label: 'Nova página', icon: 'plus', run: () => this.addPage() },
      { label: 'Páginas e seções', icon: 'pages', run: () => this.pagesPanel.toggle(true) },
      { label: 'Ajustar à largura', icon: 'fit', run: () => ed.fitWidth() },
      document.fullscreenEnabled ? { label: document.fullscreenElement ? 'Sair da tela cheia' : 'Tela cheia', icon: 'fullscreen', run: () => this.toggleFullscreen() } : null,
      'sep',
      save ? { label: 'Exportar PDF', icon: 'file', run: () => exportNotebookPdf(this.app, ed.notebook.id) } : null,
      save ? { label: 'Exportar página (PNG)', icon: 'image', run: () => exportPagePng(this, ed.currentPageId) } : null,
      save ? { label: 'Backup do caderno (.json)', icon: 'download', run: () => exportNotebookBackup(this.app, ed.notebook.id) } : null,
      save ? 'sep' : null,
      {
        label: 'Capa do caderno…',
        icon: 'palette',
        run: async () => {
          const cover = await editCoverDialog(this.app, ed.notebook.cover, ed.notebook.title);
          if (cover) ed.updateNotebookMeta({ cover });
        },
      },
      { label: 'Configurações', icon: 'settings', run: () => openSettingsDialog(this.app) },
      isCoarse() && isNarrow() ? null : { label: 'Atalhos do teclado', icon: 'keyboard', run: () => shortcutsDialog() },
      'sep',
      { label: 'Limpar esta página', icon: 'eraser', danger: true, run: () => this.clearPage() },
    ], { title: ed.notebook.title });
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast('Tela cheia indisponível aqui.');
    }
  }

  private async clearPage(): Promise<void> {
    const ed = this.editor;
    const id = ed.currentPageId;
    const page = ed.getPage(id);
    if (!page?.elements.length) return toast('A página já está vazia.');
    if (!(await confirmDialog('Limpar a página?', 'Tudo o que está nesta página será apagado. Você pode desfazer depois.', 'Limpar', true))) return;
    ed.commitPage(id, { ...page, elements: [] }, 'Limpar página');
  }

  /** Insere imagens (galeria, colar, arrastar, compartilhar) na página atual ou no ponto indicado. */
  async insertImageFiles(files: File[], at?: { pageId: ID; center: Vec }, asSticker = false): Promise<void> {
    const imgs = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i.test(f.name));
    if (!imgs.length) {
      toast('Nenhuma imagem encontrada.');
      return;
    }
    const ed = this.editor;
    const t = at ?? ed.insertionTarget();
    if (imgs.length > 1 || imgs[0].size > 1_500_000) toast(imgs.length > 1 ? `Inserindo ${imgs.length} imagens…` : 'Inserindo imagem…');
    let off = 0;
    for (const f of imgs) {
      try {
        const prepared = await prepareImage(f, settings.get().imageMax, true);
        const asset = await storeAsset(this.app.repo, prepared.blob, prepared.w, prepared.h);
        ed.insertImageAsset(asset, { at: { pageId: t.pageId, center: { x: t.center.x + off, y: t.center.y + off } }, sticker: asSticker, maxSide: asSticker ? 260 : undefined });
        off += 28;
      } catch (e) {
        toast((e as Error).message || 'Não foi possível abrir a imagem.', { error: true });
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Teclado, área de transferência e arrastar-e-soltar                  */
  /* ------------------------------------------------------------------ */

  private installListeners(): void {
    const on = <K extends keyof WindowEventMap>(target: Window | Document, type: K, fn: (e: WindowEventMap[K]) => void) => {
      target.addEventListener(type, fn as EventListener);
      this.cleanups.push(() => target.removeEventListener(type, fn as EventListener));
    };
    on(window, 'keydown', (e) => this.onKey(e));
    on(document, 'copy', (e) => this.onCopy(e as ClipboardEvent, false));
    on(document, 'cut', (e) => this.onCopy(e as ClipboardEvent, true));
    on(document, 'paste', (e) => void this.onPaste(e as ClipboardEvent));
    on(window, 'resize', () => {
      this.applyToolbarPosition();
      this.toolbar.sync();
    });
    const unsub = settings.subscribe((s, prev) => {
      if (s.toolbar !== prev.toolbar) this.applyToolbarPosition();
      if (s.accent !== prev.accent) {
        this.editor.accent = s.accent;
        this.editor.requestOverlay();
      }
      if (s.symmetry !== prev.symmetry) this.editor.requestOverlay();
      this.toolbar.onSettings(s, prev);
    });
    this.cleanups.push(unsub);

    const wrap = this.stageWrap;
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        wrap.classList.add('drop');
      }
    };
    const leave = () => wrap.classList.remove('drop');
    const drop = (e: DragEvent) => {
      wrap.classList.remove('drop');
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      const r = wrap.getBoundingClientRect();
      const doc = this.editor.camera.toDoc({ x: e.clientX - r.left, y: e.clientY - r.top });
      const hit = this.editor.pageAtDoc(doc);
      void this.insertImageFiles(files, hit ? { pageId: hit.pageId, center: hit.local } : undefined);
    };
    wrap.addEventListener('dragover', over);
    wrap.addEventListener('dragleave', leave);
    wrap.addEventListener('drop', drop);
    void whenSaveReady();
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.ready || isTyping(e.target) || document.querySelector('dialog[open]')) return;
    const ed = this.editor;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') {
      e.preventDefault();
      if (e.shiftKey) ed.redo();
      else ed.undo();
      return;
    }
    if (mod && k === 'y') {
      e.preventDefault();
      ed.redo();
      return;
    }
    if (mod && k === 'a') {
      e.preventDefault();
      ed.selectAll();
      return;
    }
    if (mod && k === 'd') {
      e.preventDefault();
      ed.duplicateSelection();
      return;
    }
    if (mod && (k === '=' || k === '+')) {
      e.preventDefault();
      ed.zoomBy(1.25);
      return;
    }
    if (mod && k === '-') {
      e.preventDefault();
      ed.zoomBy(1 / 1.25);
      return;
    }
    if (mod && k === '0') {
      e.preventDefault();
      ed.fitWidth();
      return;
    }
    if (mod) return;
    if ((k === 'delete' || k === 'backspace') && ed.selection) {
      e.preventDefault();
      ed.deleteSelection();
      return;
    }
    if (k === 'escape') {
      if (ed.selection) ed.clearSelection();
      else if (this.pagesPanel.open && isNarrow()) this.pagesPanel.toggle(false);
      return;
    }
    if (k.startsWith('arrow') && ed.selection) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const d = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] }[k];
      if (d) ed.nudgeSelection(d[0], d[1]);
      return;
    }
    if (k === 'pagedown' || k === 'pageup') {
      e.preventDefault();
      const i = clamp(ed.currentIndex + (k === 'pagedown' ? 1 : -1), 0, ed.slots.length - 1);
      ed.scrollToPage(ed.slots[i].id);
      return;
    }
    if (e.altKey) return;
    const tools: Record<string, ToolId> = { p: 'pen', m: 'highlighter', e: 'eraser', s: 'select', t: 'text', f: 'shape', h: 'hand', l: 'laser', d: 'eyedropper' };
    if (tools[k]) {
      ed.setTool(tools[k]);
      return;
    }
    if (k === '[' || k === ']') this.toolbar.bumpSize(k === ']' ? 1 : -1);
  }

  private onCopy(e: ClipboardEvent, cut: boolean): void {
    if (!this.ready || isTyping(e.target) || !this.editor.selection) return;
    const ed = this.editor;
    const els = ed.selectedElements();
    if (!ed.copySelection()) return;
    e.preventDefault();
    const text = els.filter((x) => x.type === 'text').map((x) => (x as { text: string }).text).join('\n');
    try {
      e.clipboardData?.setData('text/plain', text || 'Caderno Digital');
      e.clipboardData?.setData(CLIP_MARK, '1');
    } catch {
      /* navegador sem tipos personalizados */
    }
    if (cut) ed.deleteSelection();
    else toast('Copiado');
  }

  private async onPaste(e: ClipboardEvent): Promise<void> {
    if (!this.ready || isTyping(e.target) || document.querySelector('dialog[open]')) return;
    const dt = e.clipboardData;
    const ed = this.editor;
    if (!dt) return;
    const files: File[] = [];
    for (const item of dt.items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    e.preventDefault();
    if (files.length) return this.insertImageFiles(files);
    const internal = dt.types.includes(CLIP_MARK);
    const text = dt.getData('text/plain');
    if ((internal || !text.trim()) && Editor.clipboard) {
      ed.paste();
      return;
    }
    if (text.trim()) ed.insertText(text.slice(0, 20_000));
  }
}

function shortcutsDialog(): void {
  const rows: [string, string][] = [
    ['P / M / E', 'Caneta / marca-texto / borracha'],
    ['S / T / F', 'Seleção / texto / formas'],
    ['H / L / D', 'Mão / laser / conta-gotas'],
    ['[  ]', 'Diminuir / aumentar a espessura'],
    ['Ctrl + Z', 'Desfazer'],
    ['Ctrl + Shift + Z, Ctrl + Y', 'Refazer'],
    ['Ctrl + C / X / V', 'Copiar / recortar / colar (também imagens)'],
    ['Ctrl + D', 'Duplicar seleção'],
    ['Ctrl + A', 'Selecionar tudo na página'],
    ['Delete', 'Excluir seleção'],
    ['Setas (+ Shift)', 'Mover a seleção'],
    ['Ctrl + roda / pinça', 'Zoom'],
    ['Ctrl + 0', 'Ajustar à largura'],
    ['Espaço + arrastar', 'Mover a folha'],
    ['Shift ao desenhar', 'Linha reta / proporção travada'],
    ['Page Up / Down', 'Página anterior / próxima'],
  ];
  openDialog({
    title: 'Atalhos do teclado',
    body: h('table', { class: 'shortcuts' }, h('tbody', null, ...rows.map(([a, b]) => h('tr', null, h('td', null, h('kbd', null, a)), h('td', null, b))))),
  });
}
