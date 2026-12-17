import type { ID, Page, Section } from '../core/types';
import { SECTION_COLORS, isValidHex } from '../core/color';
import type { NotebookView } from './notebook-view';
import { debounce, h, icon, iconButton, isNarrow } from './dom';
import { closeAllPopovers, confirmDialog, menu, openDialog, popover, promptDialog, toast, type DialogAction } from './overlay';
import { seg, swatches } from './controls';
import { pageThumb } from './visuals';
import { openPaperDialog } from './paper-dialog';

const OPEN_KEY = 'caderno-digital:pages-open';
const THUMB_W = 128;

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const safeColor = (c: string) => (isValidHex(c) ? c : '#8a8f99');

/**
 * Painel de páginas e seções ("matérias"): miniaturas com renderização preguiçosa
 * (IntersectionObserver), marcadores, busca por texto, reordenação por arrasto e menus
 * de página/seção. Em telas largas fica ao lado do palco; no celular vira gaveta.
 */
export class PagesPanel {
  readonly el: HTMLElement;
  open = false;
  private readonly list: HTMLElement;
  private readonly backdrop: HTMLElement;
  private readonly search: HTMLInputElement;
  private filter: 'all' | 'marked' = 'all';
  private query = '';
  private io: IntersectionObserver | null = null;
  /** página (objeto imutável) desenhada em cada miniatura: identidade diferente = redesenhar */
  private readonly rendered = new Map<ID, Page>();
  private readonly thumbs = new Map<ID, HTMLElement>();
  private readonly visible = new Set<ID>();
  private dragging = false;
  /** conteúdo das páginas mudou (desenho, texto…): atualiza só as miniaturas afetadas */
  readonly contentChanged = debounce(() => this.updateThumbs(), 500);

  constructor(private readonly view: NotebookView) {
    this.list = h('div', { class: 'pp-list', role: 'list' });
    this.search = h('input', {
      type: 'search',
      class: 'input sm pp-search',
      placeholder: 'Buscar texto nas páginas',
      'aria-label': 'Buscar texto nas páginas',
      oninput: debounce(() => {
        this.query = norm(this.search.value.trim());
        this.render();
      }, 180),
    });
    const filterSeg = seg(
      [
        { value: 'all', label: 'Todas' },
        { value: 'marked', label: 'Marcadas' },
      ] as const,
      'all',
      (v) => {
        this.filter = v;
        this.render();
      },
      { label: 'Filtrar páginas' },
    );
    this.el = h(
      'aside',
      { class: 'pages-panel', 'aria-label': 'Páginas e seções', hidden: true },
      h('div', { class: 'pp-head' }, h('strong', { class: 'pp-title' }, 'Páginas'), filterSeg, iconButton('close', 'Fechar painel', () => this.toggle(false), { class: 'icon-btn sm' })),
      h('div', { class: 'pp-search-row' }, icon('search', 'icon sm'), this.search),
      this.list,
      h(
        'div',
        { class: 'pp-foot' },
        h('button', { type: 'button', class: 'btn sm', onclick: () => this.view.addPage(true) }, icon('plus'), 'Página'),
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => this.newSection() }, icon('folderPlus'), 'Seção'),
      ),
    );
    this.backdrop = h('div', { class: 'pp-backdrop', onclick: () => this.toggle(false) });
  }

  /** Telas largas abrem o painel (a menos que o usuário o tenha fechado antes). */
  shouldStartOpen(): boolean {
    if (isNarrow()) return false;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(OPEN_KEY);
    } catch {
      /* armazenamento indisponível */
    }
    if (saved === '0') return false;
    if (saved === '1') return window.innerWidth >= 900;
    return window.innerWidth >= 1280;
  }

  toggle(force?: boolean): void {
    const next = force ?? !this.open;
    if (next === this.open) return;
    this.open = next;
    this.el.hidden = !next;
    if (!isNarrow()) {
      try {
        localStorage.setItem(OPEN_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
    }
    if (next) {
      this.el.before(this.backdrop);
      this.render();
      requestAnimationFrame(() => this.revealCurrent(true));
    } else {
      this.backdrop.remove();
      this.io?.disconnect();
      this.io = null;
      this.list.replaceChildren();
      this.thumbs.clear();
      this.rendered.clear();
      this.visible.clear();
    }
  }

  /** Estrutura mudou (páginas, seções, marcadores, papel): reconstrói a lista. */
  refresh(): void {
    if (this.open && !this.dragging) this.render();
  }

  markCurrent(): void {
    if (!this.open) return;
    const cur = this.view.editor.currentPageId;
    for (const el of this.list.querySelectorAll('.pp-item.current')) el.classList.remove('current');
    const item = this.itemOf(cur);
    if (item) {
      item.classList.add('current');
      if (!this.dragging) this.revealCurrent(false);
    }
  }

  /* ------------------------------------------------------------------ */

  private itemOf(id: ID): HTMLElement | null {
    return this.list.querySelector(`.pp-item[data-id="${CSS.escape(id)}"]`);
  }

  private revealCurrent(center: boolean): void {
    const item = this.itemOf(this.view.editor.currentPageId);
    if (!item) return;
    const top = item.offsetTop - this.list.offsetTop;
    const bottom = top + item.offsetHeight;
    const st = this.list.scrollTop;
    const vh = this.list.clientHeight;
    if (center) this.list.scrollTop = top - vh / 2 + item.offsetHeight / 2;
    else if (top < st) this.list.scrollTop = top - 8;
    else if (bottom > st + vh) this.list.scrollTop = bottom - vh + 8;
  }

  private matches(page: Page): boolean {
    if (this.filter === 'marked' && !page.bookmarked) return false;
    if (!this.query) return true;
    return page.elements.some((e) => e.type === 'text' && norm(e.text).includes(this.query));
  }

  private render(): void {
    if (!this.open) return;
    const ed = this.view.editor;
    this.io?.disconnect();
    this.io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.id!;
          if (e.isIntersecting) {
            this.visible.add(id);
            this.drawThumb(id);
          } else this.visible.delete(id);
        }
      },
      { root: this.list, rootMargin: '400px 0px' },
    );
    this.thumbs.clear();
    this.rendered.clear();
    this.visible.clear();
    const nb = ed.notebook;
    const multi = nb.sections.length > 1;
    const nodes: Node[] = [];
    let n = 0;
    let shown = 0;
    nb.sections.forEach((sec, si) => {
      if (multi) nodes.push(this.sectionHeader(sec, si));
      for (const id of sec.pageIds) {
        const page = ed.getPage(id);
        if (!page) continue;
        n++;
        if (!this.matches(page)) continue;
        shown++;
        nodes.push(this.pageItem(page, n, sec));
      }
    });
    if (!shown) {
      nodes.push(
        h('p', { class: 'pp-empty' }, this.query ? 'Nenhuma página com esse texto.' : this.filter === 'marked' ? 'Nenhuma página marcada. Use ⋮ → “Marcar página” para achar depressa depois.' : 'Sem páginas.'),
      );
    }
    this.list.replaceChildren(...nodes);
    for (const t of this.thumbs.values()) this.io.observe(t);
    this.markCurrent();
  }

  private sectionHeader(sec: Section, si: number): HTMLElement {
    const el = h(
      'div',
      { class: 'pp-section', 'data-sec': sec.id },
      h(
        'button',
        { type: 'button', class: 'pp-section-btn', title: 'Ir para a seção', onclick: () => sec.pageIds[0] && this.go(sec.pageIds[0]) },
        h('span', { class: 'pp-dot', 'aria-hidden': 'true' }),
        h('span', { class: 'pp-section-title' }, sec.title || 'Sem título'),
        h('span', { class: 'pp-count' }, String(sec.pageIds.length)),
      ),
      iconButton('moreV', 'Opções da seção ' + sec.title, (e) => this.sectionMenu(e.currentTarget as HTMLElement, sec, si), { class: 'icon-btn xs' }),
    );
    el.style.setProperty('--sec', safeColor(sec.color));
    return el;
  }

  private pageItem(page: Page, n: number, sec: Section): HTMLElement {
    const size = this.view.editor.pageSize;
    const thumb = h('div', { class: 'pp-thumb', 'data-id': page.id, style: { aspectRatio: `${size.w} / ${size.h}` } });
    this.thumbs.set(page.id, thumb);
    const item = h(
      'div',
      { class: 'pp-item', 'data-id': page.id, 'data-sec': sec.id, role: 'listitem' },
      h(
        'button',
        { type: 'button', class: 'pp-open', 'aria-label': `Ir para a página ${n}`, onclick: () => this.go(page.id) },
        thumb,
        page.bookmarked ? h('span', { class: 'pp-mark', title: 'Página marcada' }, icon('bookmarkFill')) : null,
      ),
      h(
        'div',
        { class: 'pp-meta' },
        h('span', { class: 'pp-grip', title: 'Arraste para reordenar', onpointerdown: (e: PointerEvent) => this.startDrag(e, page.id) }, icon('grip')),
        h('span', { class: 'pp-num' }, String(n)),
        iconButton('moreV', `Opções da página ${n}`, (e) => this.pageMenu(e.currentTarget as HTMLElement, page.id, n), { class: 'icon-btn xs' }),
      ),
    );
    item.style.setProperty('--sec', safeColor(sec.color));
    return item;
  }

  private drawThumb(id: ID): void {
    const ed = this.view.editor;
    const page = ed.getPage(id);
    const box = this.thumbs.get(id);
    if (!page || !box) return;
    if (this.rendered.get(id) === page) return;
    box.replaceChildren(pageThumb(ed.renderer, page, ed.pageSize, THUMB_W));
    this.rendered.set(id, page);
    // imagens ainda decodificando: redesenha quando chegarem
    const pending: ID[] = [];
    for (const el of page.elements) if (el.type === 'image' && !ed.images.get(el.assetId)) pending.push(el.assetId);
    if (page.background.image && !ed.images.get(page.background.image.assetId)) pending.push(page.background.image.assetId);
    if (pending.length) {
      void Promise.all(pending.map((a) => ed.images.load(a))).then(() => {
        if (this.rendered.get(id) !== page || !this.open) return;
        this.rendered.delete(id);
        if (this.visible.has(id)) this.drawThumb(id);
      });
    }
  }

  private updateThumbs(): void {
    if (!this.open) return;
    for (const id of this.visible) this.drawThumb(id);
  }

  private go(id: ID): void {
    this.view.editor.scrollToPage(id);
    if (isNarrow()) this.toggle(false);
  }

  /* ------------------------------------------------------------------ */
  /* Menus                                                               */
  /* ------------------------------------------------------------------ */

  private pageMenu(anchor: HTMLElement, id: ID, n: number): void {
    const ed = this.view.editor;
    const page = ed.getPage(id);
    if (!page) return;
    const total = ed.slots.length;
    menu(
      anchor,
      [
        { label: page.bookmarked ? 'Desmarcar página' : 'Marcar página', icon: page.bookmarked ? 'bookmarkFill' : 'bookmark', run: () => ed.toggleBookmark(id) },
        { label: 'Nova página depois desta', icon: 'plus', run: () => ed.addPage(id) },
        { label: 'Duplicar página', icon: 'duplicate', run: () => ed.duplicatePage(id) },
        { label: 'Papel desta página…', icon: 'paper', run: () => openPaperDialog(this.view, { pageId: id }) },
        'sep',
        { label: 'Mover para cima', icon: 'arrowUp', disabled: n === 1, run: () => ed.shiftPage(id, -1) },
        { label: 'Mover para baixo', icon: 'arrowDown', disabled: n === total, run: () => ed.shiftPage(id, 1) },
        ed.notebook.sections.length > 1 ? { label: 'Mover para a seção…', icon: 'folder', run: () => this.moveToSection(anchor, id) } : null,
        'sep',
        { label: 'Excluir página', icon: 'trash', danger: true, disabled: total <= 1, run: () => this.deletePage(id, n) },
      ],
      { title: `Página ${n}` },
    );
  }

  private moveToSection(anchor: HTMLElement, id: ID): void {
    const ed = this.view.editor;
    const cur = ed.sectionOfPage(id);
    menu(
      anchor,
      ed.notebook.sections.map((s, i) => ({
        label: s.title || 'Sem título',
        icon: 'folder' as const,
        checked: i === cur,
        run: () => {
          if (i !== cur) {
            ed.movePage(id, s.id, s.pageIds.length);
            toast(`Página movida para “${s.title}”`);
          }
        },
      })),
      { title: 'Mover para a seção' },
    );
  }

  private async deletePage(id: ID, n: number): Promise<void> {
    const ed = this.view.editor;
    const page = ed.getPage(id);
    if (page?.elements.length && !(await confirmDialog(`Excluir a página ${n}?`, 'O conteúdo dela será removido. Dá para desfazer com Ctrl+Z.', 'Excluir', true))) return;
    if (ed.deletePage(id)) toast('Página excluída', { action: { label: 'Desfazer', run: () => ed.undo() } });
  }

  private sectionMenu(anchor: HTMLElement, sec: Section, si: number): void {
    const ed = this.view.editor;
    const count = ed.notebook.sections.length;
    menu(
      anchor,
      [
        {
          label: 'Renomear',
          icon: 'edit',
          run: async () => {
            const t = await promptDialog('Renomear seção', { value: sec.title, ok: 'Salvar', maxLength: 40 });
            if (t) ed.updateSection(sec.id, { title: t });
          },
        },
        {
          label: 'Cor da seção',
          icon: 'palette',
          run: () =>
            popover(
              anchor,
              swatches(SECTION_COLORS, sec.color, (c) => {
                ed.updateSection(sec.id, { color: c });
                closeAllPopovers();
              }),
              { title: 'Cor da seção' },
            ),
        },
        { label: 'Nova página nesta seção', icon: 'plus', run: () => ed.addPage(sec.pageIds[sec.pageIds.length - 1] ?? null, sec.id) },
        'sep',
        { label: 'Mover seção para cima', icon: 'arrowUp', disabled: si === 0, run: () => ed.moveSection(sec.id, -1) },
        { label: 'Mover seção para baixo', icon: 'arrowDown', disabled: si === count - 1, run: () => ed.moveSection(sec.id, 1) },
        'sep',
        { label: 'Excluir seção…', icon: 'trash', danger: true, run: () => this.deleteSection(sec, si) },
      ],
      { title: sec.title || 'Seção' },
    );
  }

  private async deleteSection(sec: Section, si: number): Promise<void> {
    const ed = this.view.editor;
    const n = sec.pageIds.length;
    const canKeep = ed.notebook.sections.length > 1;
    const where = si > 0 ? 'na seção anterior' : 'na seção seguinte';
    const actions: DialogAction[] = [{ label: 'Cancelar', kind: 'ghost', value: null }];
    if (canKeep && n) actions.push({ label: 'Manter páginas', value: 'keep' });
    actions.push({ label: n ? 'Excluir com as páginas' : 'Excluir', kind: 'danger', value: 'all' });
    const d = openDialog({
      title: `Excluir “${sec.title}”?`,
      className: 'small',
      body: h('p', { class: 'dlg-text' }, n ? `A seção tem ${n} página${n > 1 ? 's' : ''}. ${canKeep ? `Você pode mantê-las (juntando ${where}) ou excluí-las junto.` : ''}` : 'A seção está vazia.'),
      actions,
    });
    const v = await d.closed;
    if (v !== 'keep' && v !== 'all') return;
    ed.deleteSection(sec.id, v === 'keep');
    toast('Seção excluída', { action: { label: 'Desfazer', run: () => ed.undo() } });
  }

  private async newSection(): Promise<void> {
    const ed = this.view.editor;
    const t = await promptDialog('Nova seção (matéria)', { placeholder: 'Ex.: Matemática', ok: 'Criar', maxLength: 40 });
    if (!t) return;
    ed.addSection(t, SECTION_COLORS[ed.notebook.sections.length % SECTION_COLORS.length]);
    toast(`Seção “${t}” criada`);
  }

  /* ------------------------------------------------------------------ */
  /* Reordenar arrastando (mouse, dedo ou caneta)                        */
  /* ------------------------------------------------------------------ */

  private startDrag(e: PointerEvent, id: ID): void {
    if (e.button > 0) return;
    if (this.filter !== 'all' || this.query) {
      toast('Limpe a busca/filtro para reordenar.');
      return;
    }
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement;
    const item = grip.closest('.pp-item') as HTMLElement;
    grip.setPointerCapture(e.pointerId);
    this.dragging = true;
    item.classList.add('dragging');
    const ed = this.view.editor;
    const marker = h('div', { class: 'pp-drop', 'aria-hidden': 'true' });
    let target: { sectionId: ID; index: number } | null = null;
    let scrollDir = 0;
    let raf = 0;

    const without = (sid: ID) => (ed.notebook.sections.find((s) => s.id === sid)?.pageIds ?? []).filter((p) => p !== id);

    const compute = (y: number) => {
      const els = [...this.list.querySelectorAll<HTMLElement>('.pp-item, .pp-section')].filter((el) => el !== item);
      let before: HTMLElement | null = null;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (y < r.top + r.height / 2) {
          before = el;
          break;
        }
      }
      const sections = ed.notebook.sections;
      if (!before) {
        const last = sections[sections.length - 1];
        target = { sectionId: last.id, index: without(last.id).length };
        this.list.append(marker);
      } else if (before.classList.contains('pp-section')) {
        const si = sections.findIndex((s) => s.id === before!.dataset.sec);
        const prev = sections[si - 1];
        target = prev ? { sectionId: prev.id, index: without(prev.id).length } : { sectionId: sections[0].id, index: 0 };
        if (prev) before.before(marker);
        else before.after(marker);
      } else {
        const sid = before.dataset.sec!;
        target = { sectionId: sid, index: Math.max(0, without(sid).indexOf(before.dataset.id!)) };
        before.before(marker);
      }
    };

    const tick = () => {
      if (scrollDir) {
        this.list.scrollTop += scrollDir * 10;
        raf = requestAnimationFrame(tick);
      } else raf = 0;
    };

    const move = (ev: PointerEvent) => {
      const lr = this.list.getBoundingClientRect();
      scrollDir = ev.clientY < lr.top + 36 ? -1 : ev.clientY > lr.bottom - 36 ? 1 : 0;
      if (scrollDir && !raf) raf = requestAnimationFrame(tick);
      compute(ev.clientY);
    };

    const end = (commit: boolean) => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', cancel);
      cancelAnimationFrame(raf);
      marker.remove();
      item.classList.remove('dragging');
      this.dragging = false;
      if (commit && target) {
        const si = ed.sectionOfPage(id);
        const sec = ed.notebook.sections[si];
        const same = sec && sec.id === target.sectionId && sec.pageIds.indexOf(id) === target.index;
        if (!same) {
          ed.movePage(id, target.sectionId, target.index);
          return;
        }
      }
      this.render();
    };
    const up = () => end(true);
    const cancel = () => end(false);
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', cancel);
  }
}
