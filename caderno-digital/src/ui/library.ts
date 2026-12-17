import type { Folder, ID, Notebook } from '../core/types';
import { SECTION_COLORS } from '../core/color';
import { settings } from '../storage/settings';
import { canSaveFiles, whenSaveReady } from '../platform';
import type { App } from './app';
import { h, icon, iconButton, nodes, pickFiles, plural, relativeTime } from './dom';
import { closeAllPopovers, confirmDialog, menu, popover, promptDialog, toast, type MenuItem } from './overlay';
import { coverElement } from './visuals';
import { editCoverDialog } from './notebook-dialogs';
import { openSettingsDialog } from './settings-dialog';
import { exportNotebookBackup, exportNotebookPdf } from './export';
import { swatches } from './controls';

type Filter = 'all' | 'fav' | 'trash' | ID;

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Biblioteca: cadernos organizados em pastas, com favoritos, busca, ordenação e lixeira. */
export class LibraryView {
  readonly el: HTMLElement;
  private chips: HTMLElement;
  private grid: HTMLElement;
  private info: HTMLElement;
  private search: HTMLInputElement;
  private filter: Filter = 'all';
  private query = '';
  private notebooks: Notebook[] = [];
  private folders: Folder[] = [];

  constructor(private readonly app: App) {
    this.search = h('input', {
      type: 'search',
      class: 'input search',
      placeholder: 'Buscar cadernos',
      'aria-label': 'Buscar cadernos',
      oninput: () => {
        this.query = this.search.value;
        this.renderGrid();
      },
    });
    const sort = h(
      'select',
      {
        class: 'input sort',
        'aria-label': 'Ordenar',
        onchange: () => {
          settings.update({ libSort: sort.value as 'recent' | 'name' | 'created' });
          this.renderGrid();
        },
      },
      h('option', { value: 'recent' }, 'Editados recentemente'),
      h('option', { value: 'name' }, 'Nome (A–Z)'),
      h('option', { value: 'created' }, 'Criados recentemente'),
    );
    sort.value = settings.get().libSort;

    this.chips = h('nav', { class: 'chips lib-chips', 'aria-label': 'Pastas' });
    this.grid = h('div', { class: 'lib-grid' });
    this.info = h('p', { class: 'lib-info' });

    const importBtn = h('button', { type: 'button', class: 'btn ghost hide-sm', onclick: () => this.importBackup() }, icon('upload'), 'Importar');
    this.el = h(
      'div',
      { class: 'library' },
      h(
        'header',
        { class: 'lib-header' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('book')), h('h1', null, 'Caderno Digital')),
        h('div', { class: 'lib-search' }, icon('search', 'icon search-icon'), this.search),
        importBtn,
        iconButton('upload', 'Importar backup', () => this.importBackup(), { class: 'icon-btn show-sm' }),
        iconButton('settings', 'Configurações', () => openSettingsDialog(this.app)),
      ),
      h('div', { class: 'lib-bar' }, this.chips, h('label', { class: 'sort-wrap' }, icon('sort'), sort)),
      h('main', { class: 'lib-body' }, this.info, this.grid),
    );
    void whenSaveReady().then(() => this.renderGrid());
  }

  async refresh(): Promise<void> {
    [this.notebooks, this.folders] = await Promise.all([this.app.repo.listNotebooks(), this.app.repo.listFolders()]);
    this.folders.sort((a, b) => a.createdAt - b.createdAt);
    if (this.filter !== 'all' && this.filter !== 'fav' && this.filter !== 'trash' && !this.folders.some((f) => f.id === this.filter)) this.filter = 'all';
    this.renderChips();
    this.renderGrid();
  }

  destroy(): void {}

  /* ------------------------------------------------------------------ */

  private renderChips(): void {
    const live = this.notebooks.filter((n) => !n.deletedAt);
    const trash = this.notebooks.length - live.length;
    const chip = (f: Filter, label: string, count: number | null, ico?: Node, color?: string) => {
      const b = h(
        'button',
        {
          type: 'button',
          class: 'chip' + (this.filter === f ? ' active' : ''),
          'aria-pressed': String(this.filter === f),
          onclick: () => {
            this.filter = f;
            this.renderChips();
            this.renderGrid();
          },
        },
        color ? h('span', { class: 'dot', style: { background: color } }) : ico ?? null,
        h('span', null, label),
        count !== null ? h('span', { class: 'count' }, String(count)) : null,
      );
      if (color) {
        const folder = this.folders.find((x) => x.id === f)!;
        b.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          this.folderMenu(b, folder);
        });
        let timer = 0;
        b.addEventListener('pointerdown', () => (timer = window.setTimeout(() => this.folderMenu(b, folder), 550)));
        for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => clearTimeout(timer));
      }
      return b;
    };
    this.chips.replaceChildren(
      chip('all', 'Todos', live.length, icon('grid')),
      chip('fav', 'Favoritos', live.filter((n) => n.favorite).length, icon('star')),
      ...this.folders.map((f) => chip(f.id, f.name, live.filter((n) => n.folderId === f.id).length, undefined, f.color)),
      h('button', { type: 'button', class: 'chip ghost', onclick: () => this.newFolder() }, icon('folderPlus'), h('span', null, 'Pasta')),
      chip('trash', 'Lixeira', trash, icon('trash')),
    );
    const folder = this.folders.find((x) => x.id === this.filter);
    if (folder) {
      this.chips.append(iconButton('more', 'Opções da pasta', (e) => this.folderMenu(e.currentTarget as HTMLElement, folder)));
    }
  }

  private visible(): Notebook[] {
    const q = fold(this.query.trim());
    let list = this.notebooks.filter((n) => (this.filter === 'trash' ? !!n.deletedAt : !n.deletedAt));
    if (this.filter === 'fav') list = list.filter((n) => n.favorite);
    else if (this.filter !== 'all' && this.filter !== 'trash') list = list.filter((n) => n.folderId === this.filter);
    if (q) list = list.filter((n) => fold(n.title).includes(q));
    const sort = settings.get().libSort;
    if (sort === 'name') list.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR', { sensitivity: 'base', numeric: true }));
    else if (sort === 'created') list.sort((a, b) => b.createdAt - a.createdAt);
    else list.sort((a, b) => b.updatedAt - a.updatedAt);
    return list;
  }

  private renderGrid(): void {
    const list = this.visible();
    const trash = this.filter === 'trash';
    this.grid.replaceChildren();
    this.info.replaceChildren();
    if (trash) {
      this.info.append(
        ...nodes(
          h('span', null, 'Cadernos na lixeira são excluídos definitivamente após 30 dias.'),
          list.length ? h('button', { type: 'button', class: 'btn danger sm', onclick: () => this.emptyTrash() }, icon('trash'), 'Esvaziar lixeira') : null,
        ),
      );
    } else {
      this.grid.append(
        h(
          'button',
          { type: 'button', class: 'nb-card new', onclick: () => this.app.newNotebook() },
          h('div', { class: 'cover new-cover' }, icon('plus', 'icon big')),
          h('div', { class: 'nb-meta' }, h('div', { class: 'nb-title' }, 'Novo caderno'), h('div', { class: 'nb-sub' }, 'Capa, papel e matérias')),
        ),
      );
    }
    for (const nb of list) this.grid.append(this.card(nb, trash));
    if (!list.length && (trash || this.query)) {
      this.grid.append(h('div', { class: 'empty' }, icon(trash ? 'trash' : 'search', 'icon big'), h('p', null, trash ? 'A lixeira está vazia.' : 'Nenhum caderno encontrado.')));
    }
  }

  private card(nb: Notebook, trash: boolean): HTMLElement {
    const pages = nb.sections.reduce((n, s) => n + s.pageIds.length, 0);
    const folder = this.folders.find((f) => f.id === nb.folderId);
    const open = () => (trash ? this.trashMenu(moreBtn, nb) : this.app.openNotebook(nb.id));
    const moreBtn = iconButton('moreV', 'Opções do caderno', (e) => {
      e.stopPropagation();
      if (trash) this.trashMenu(moreBtn, nb);
      else this.notebookMenu(moreBtn, nb);
    });
    moreBtn.classList.add('nb-more');
    const coverBtn = h('button', { type: 'button', class: 'cover-btn', 'aria-label': (trash ? 'Opções de ' : 'Abrir ') + nb.title, onclick: open }, coverElement(this.app.repo, nb.cover, nb.title, { favorite: nb.favorite }));
    coverBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (trash) this.trashMenu(moreBtn, nb);
      else this.notebookMenu(moreBtn, nb);
    });
    return h(
      'article',
      { class: 'nb-card' + (trash ? ' trashed' : '') },
      coverBtn,
      h(
        'div',
        { class: 'nb-meta' },
        h('div', { class: 'nb-title', title: nb.title }, nb.title),
        h(
          'div',
          { class: 'nb-sub' },
          plural(pages, 'página', 'páginas') + ' · ' + relativeTime(trash && nb.deletedAt ? nb.deletedAt : nb.updatedAt),
          folder && this.filter !== folder.id ? h('span', { class: 'folder-tag', style: { color: folder.color } }, ' · ' + folder.name) : null,
        ),
      ),
      moreBtn,
    );
  }

  private notebookMenu(anchor: HTMLElement, nb: Notebook): void {
    const items: (MenuItem | 'sep' | null)[] = [
      { label: 'Abrir', icon: 'book', run: () => this.app.openNotebook(nb.id) },
      { label: 'Renomear', icon: 'edit', run: () => this.rename(nb) },
      { label: 'Editar capa', icon: 'palette', run: () => this.editCover(nb) },
      { label: nb.favorite ? 'Tirar dos favoritos' : 'Favoritar', icon: nb.favorite ? 'starFill' : 'star', run: () => this.patch(nb, { favorite: !nb.favorite }) },
      { label: 'Mover para pasta…', icon: 'folder', run: () => this.moveMenu(anchor, nb) },
      { label: 'Duplicar', icon: 'duplicate', run: async () => (await this.app.duplicateNotebook(nb.id), this.refresh()) },
      'sep',
      canSaveFiles() ? { label: 'Exportar PDF', icon: 'file', run: () => exportNotebookPdf(this.app, nb.id) } : null,
      canSaveFiles() ? { label: 'Backup (.json)', icon: 'download', run: () => exportNotebookBackup(this.app, nb.id) } : null,
      canSaveFiles() ? 'sep' : null,
      { label: 'Mover para a lixeira', icon: 'trash', danger: true, run: () => this.trash(nb) },
    ];
    menu(anchor, items, { title: nb.title });
  }

  private trashMenu(anchor: HTMLElement, nb: Notebook): void {
    menu(anchor, [
      {
        label: 'Restaurar',
        icon: 'restore',
        run: async () => {
          await this.app.restoreNotebook(nb.id);
          toast('Caderno restaurado');
          await this.refresh();
        },
      },
      {
        label: 'Excluir para sempre',
        icon: 'trash',
        danger: true,
        run: async () => {
          if (!(await confirmDialog('Excluir para sempre?', `“${nb.title}” e todas as suas páginas serão apagados. Isso não pode ser desfeito.`, 'Excluir', true))) return;
          await this.app.deleteNotebookForever(nb.id);
          await this.refresh();
        },
      },
    ], { title: nb.title });
  }

  private moveMenu(anchor: HTMLElement, nb: Notebook): void {
    menu(anchor, [
      { label: 'Sem pasta', icon: 'inbox', checked: !nb.folderId, run: () => this.patch(nb, { folderId: null }) },
      ...this.folders.map((f): MenuItem => ({ label: f.name, icon: 'folder', checked: nb.folderId === f.id, run: () => this.patch(nb, { folderId: f.id }) })),
      'sep',
      {
        label: 'Nova pasta…',
        icon: 'folderPlus',
        run: async () => {
          const name = await promptDialog('Nova pasta', { label: 'Nome da pasta', placeholder: 'Ex.: Faculdade', ok: 'Criar' });
          if (!name) return;
          const f = await this.app.createFolder(name);
          await this.patch(nb, { folderId: f.id });
        },
      },
    ], { title: 'Mover para' });
  }

  private folderMenu(anchor: HTMLElement, f: Folder): void {
    menu(anchor, [
      {
        label: 'Renomear pasta',
        icon: 'edit',
        run: async () => {
          const name = await promptDialog('Renomear pasta', { value: f.name, ok: 'Salvar' });
          if (!name) return;
          await this.app.repo.putFolder({ ...f, name });
          await this.refresh();
        },
      },
      {
        label: 'Cor da pasta',
        icon: 'palette',
        run: () =>
          popover(
            anchor,
            swatches(SECTION_COLORS, f.color, async (c) => {
              closeAllPopovers();
              await this.app.repo.putFolder({ ...f, color: c });
              await this.refresh();
            }),
            { title: 'Cor da pasta' },
          ),
      },
      {
        label: 'Excluir pasta',
        icon: 'trash',
        danger: true,
        run: async () => {
          if (!(await confirmDialog('Excluir pasta?', 'Os cadernos desta pasta não serão apagados: eles voltam para “Todos”.', 'Excluir pasta', true))) return;
          for (const nb of this.notebooks.filter((n) => n.folderId === f.id)) await this.app.repo.putNotebook({ ...nb, folderId: null });
          await this.app.repo.deleteFolder(f.id);
          if (this.filter === f.id) this.filter = 'all';
          await this.refresh();
        },
      },
    ], { title: f.name });
  }

  private async patch(nb: Notebook, p: Partial<Notebook>): Promise<void> {
    await this.app.repo.putNotebook({ ...nb, ...p });
    await this.refresh();
  }

  private async rename(nb: Notebook): Promise<void> {
    const title = await promptDialog('Renomear caderno', { value: nb.title, ok: 'Salvar', maxLength: 80 });
    if (title) await this.patch(nb, { title });
  }

  private async editCover(nb: Notebook): Promise<void> {
    const cover = await editCoverDialog(this.app, nb.cover, nb.title);
    if (cover) await this.patch(nb, { cover });
  }

  private async trash(nb: Notebook): Promise<void> {
    await this.app.trashNotebook(nb.id);
    await this.refresh();
    toast(`“${nb.title}” foi para a lixeira`, {
      action: {
        label: 'Desfazer',
        run: async () => {
          await this.app.restoreNotebook(nb.id);
          await this.refresh();
        },
      },
    });
  }

  private async emptyTrash(): Promise<void> {
    const list = this.notebooks.filter((n) => n.deletedAt);
    if (!list.length) return;
    if (!(await confirmDialog('Esvaziar lixeira?', `${plural(list.length, 'caderno será apagado', 'cadernos serão apagados')} para sempre.`, 'Esvaziar', true))) return;
    for (const nb of list) await this.app.deleteNotebookForever(nb.id);
    await this.refresh();
  }

  private async newFolder(): Promise<void> {
    const name = await promptDialog('Nova pasta', { label: 'Nome da pasta', placeholder: 'Ex.: Faculdade, Trabalho, Diário', ok: 'Criar' });
    if (!name) return;
    const f = await this.app.createFolder(name);
    this.filter = f.id;
    await this.refresh();
  }

  private async importBackup(): Promise<void> {
    const [file] = await pickFiles('.json,application/json');
    if (!file) return;
    const nb = await this.app.importBackup(file);
    if (nb) await this.refresh();
  }
}
