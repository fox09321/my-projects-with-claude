import type { Cover, Folder, ID, Notebook, Page, PageBackground, PageSize } from '../core/types';
import { uid } from '../core/geometry';
import { SECTION_COLORS } from '../core/color';
import { BACKUP_APP, BACKUP_VERSION, remapBackup, validateBackup, type BackupFile } from '../core/backup';
import { collectGarbage, type Repository } from '../storage/repository';
import { base64ToBlob } from '../storage/assets';
import { settings } from '../storage/settings';
import { bumpFontEpoch } from '../render/renderer';
import { takeSharedFiles, takeStartAction } from '../platform';
import { LibraryView } from './library';
import { NotebookView } from './notebook-view';
import { dismissActionToasts, toast } from './overlay';
import { createWelcomeNotebook } from './welcome';
import { newNotebookDialog } from './notebook-dialogs';
import { applyTheme, watchTheme } from './theme';

export interface NewNotebookOptions {
  title: string;
  cover: Cover;
  pageSize: PageSize;
  background: PageBackground;
  sections: { title: string; color: string }[];
  folderId: ID | null;
}

const TRASH_DAYS = 30;

/**
 * Controlador da aplicação: alterna entre a biblioteca e o caderno aberto
 * e concentra as operações sobre cadernos (criar, duplicar, lixeira, importar).
 */
export class App {
  private view: LibraryView | NotebookView | null = null;

  constructor(
    readonly root: HTMLElement,
    readonly repo: Repository,
  ) {}

  get notebookView(): NotebookView | null {
    return this.view instanceof NotebookView ? this.view : null;
  }

  async start(): Promise<void> {
    applyTheme();
    watchTheme(() => this.notebookView?.onThemeChange());
    this.loadFonts();
    this.installGlobalHandlers();
    if (this.repo.kind === 'memory') {
      setTimeout(() => toast('O armazenamento do navegador está bloqueado aqui: as notas ficam só nesta sessão.', { ms: 7000, error: true }), 800);
    }
    void this.purgeTrash();

    const shared = await takeSharedFiles();
    const action = takeStartAction();
    const s = settings.get();
    let notebooks = (await this.repo.listNotebooks()).filter((n) => !n.deletedAt);

    if (!s.welcomeDone && notebooks.length === 0) {
      const nb = await createWelcomeNotebook(this.repo);
      settings.update({ welcomeDone: true, lastNotebookId: nb.id });
      notebooks = [nb];
    } else if (!s.welcomeDone) settings.update({ welcomeDone: true });

    if (action === 'new') {
      await this.showLibrary();
      void this.newNotebook();
      return;
    }
    const last = settings.get().lastNotebookId;
    const target = notebooks.find((n) => n.id === last) ?? (shared.length ? notebooks[0] : null);
    if (target) await this.openNotebook(target.id);
    else await this.showLibrary();
    if (shared.length) {
      const v = this.notebookView;
      if (v) await v.insertImageFiles(shared);
      else toast('Abra um caderno para inserir as imagens compartilhadas.');
    }
  }

  /** Fontes manuscritas usadas no canvas: carrega e redesenha quando prontas. */
  private loadFonts(): void {
    const fonts = ['400 20px Caveat', '700 20px Caveat', '400 20px "Patrick Hand"', '400 20px Pacifico', '400 20px "Special Elite"'];
    if (!document.fonts?.load) return;
    Promise.all(fonts.map((f) => document.fonts.load(f).catch(() => null))).then(() => {
      bumpFontEpoch();
      this.notebookView?.editor.requestRender();
    });
  }

  private installGlobalHandlers(): void {
    // salva antes de sair/trocar de aba (celulares matam abas em segundo plano)
    const flush = () => void this.notebookView?.editor.flush();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    window.addEventListener('pagehide', flush);
    // evita o zoom da página inteira (o zoom é do caderno)
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === '+' || e.key === '-' || e.key === '=' || e.key === '0') && !this.notebookView) e.preventDefault();
    });
  }

  private async setView(v: LibraryView | NotebookView): Promise<void> {
    const old = this.view;
    this.view = v;
    if (old) await old.destroy();
    dismissActionToasts();
    this.root.replaceChildren(v.el);
  }

  async showLibrary(): Promise<void> {
    const lib = new LibraryView(this);
    await this.setView(lib);
    settings.update({ lastNotebookId: null });
    await lib.refresh();
  }

  async openNotebook(id: ID): Promise<void> {
    const nb = await this.repo.getNotebook(id);
    if (!nb || nb.deletedAt) {
      toast('Caderno não encontrado.');
      return this.showLibrary();
    }
    const pages = await this.repo.getPages(id);
    if (this.view) await this.view.destroy();
    this.view = null;
    dismissActionToasts();
    const v = new NotebookView(this, nb, pages);
    this.view = v;
    this.root.replaceChildren(v.el);
    v.mount();
    settings.update({ lastNotebookId: id });
  }

  async newNotebook(): Promise<void> {
    const opts = await newNotebookDialog(this);
    if (!opts) return;
    const nb = await this.createNotebook(opts);
    await this.openNotebook(nb.id);
  }

  async createNotebook(o: NewNotebookOptions): Promise<Notebook> {
    const now = Date.now();
    const nbId = uid();
    const pages: Page[] = [];
    const secs = o.sections.length ? o.sections : [{ title: 'Geral', color: SECTION_COLORS[4] }];
    const sections = secs.map((s) => {
      const page: Page = { id: uid(), notebookId: nbId, background: o.background, elements: [], updatedAt: now };
      pages.push(page);
      return { id: uid(), title: s.title, color: s.color, pageIds: [page.id] };
    });
    const nb: Notebook = {
      id: nbId,
      title: o.title || 'Caderno sem título',
      cover: o.cover,
      pageSize: o.pageSize,
      defaultBackground: o.background,
      sections,
      folderId: o.folderId,
      favorite: false,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.putPages(pages);
    await this.repo.putNotebook(nb);
    return nb;
  }

  async updateNotebook(id: ID, patch: Partial<Notebook>): Promise<void> {
    const v = this.notebookView;
    if (v && v.editor.notebook.id === id) {
      v.editor.updateNotebookMeta(patch);
      return;
    }
    const nb = await this.repo.getNotebook(id);
    if (nb) await this.repo.putNotebook({ ...nb, ...patch });
  }

  async duplicateNotebook(id: ID): Promise<void> {
    const nb = await this.repo.getNotebook(id);
    if (!nb) return;
    const pages = await this.repo.getPages(id);
    const b: BackupFile = { app: BACKUP_APP, version: BACKUP_VERSION, exportedAt: Date.now(), notebook: nb, pages, assets: [] };
    const copy = remapBackup(b, () => uid());
    await this.repo.putPages(copy.pages);
    await this.repo.putNotebook({ ...copy.notebook, title: 'Cópia de ' + nb.title, folderId: nb.folderId, favorite: false });
    toast('Caderno duplicado');
  }

  async trashNotebook(id: ID): Promise<void> {
    const nb = await this.repo.getNotebook(id);
    if (!nb) return;
    await this.repo.putNotebook({ ...nb, deletedAt: Date.now() });
    if (settings.get().lastNotebookId === id) settings.update({ lastNotebookId: null });
  }

  async restoreNotebook(id: ID): Promise<void> {
    const nb = await this.repo.getNotebook(id);
    if (nb) await this.repo.putNotebook({ ...nb, deletedAt: null });
  }

  async deleteNotebookForever(id: ID): Promise<void> {
    const pages = await this.repo.getPages(id);
    await this.repo.deletePages(pages.map((p) => p.id));
    await this.repo.deleteNotebook(id);
    await collectGarbage(this.repo).catch(() => 0);
  }

  private async purgeTrash(): Promise<void> {
    try {
      const limit = Date.now() - TRASH_DAYS * 86_400_000;
      const old = (await this.repo.listNotebooks()).filter((n) => n.deletedAt && n.deletedAt < limit);
      for (const nb of old) await this.deleteNotebookForever(nb.id);
    } catch (e) {
      console.warn(e);
    }
  }

  async createFolder(name: string): Promise<Folder> {
    const folders = await this.repo.listFolders();
    const f: Folder = { id: uid(), name, color: SECTION_COLORS[folders.length % SECTION_COLORS.length], createdAt: Date.now() };
    await this.repo.putFolder(f);
    return f;
  }

  /** Importa um backup (.json) como um NOVO caderno (IDs novos; imagens deduplicadas). */
  async importBackup(file: File): Promise<Notebook | null> {
    try {
      const raw = JSON.parse(await file.text());
      const b = validateBackup(raw);
      for (const a of b.assets) {
        if (await this.repo.getAsset(a.id)) continue;
        await this.repo.putAsset({ id: a.id, blob: base64ToBlob(a.data, a.mime), mime: a.mime, w: a.w, h: a.h, createdAt: Date.now() });
      }
      const { notebook, pages } = remapBackup(b, () => uid());
      await this.repo.putPages(pages);
      await this.repo.putNotebook(notebook);
      toast(`“${notebook.title}” importado`);
      return notebook;
    } catch (e) {
      console.error(e);
      toast(e instanceof SyntaxError ? 'Arquivo inválido (não é JSON).' : (e as Error).message || 'Falha ao importar.', { error: true });
      return null;
    }
  }
}
