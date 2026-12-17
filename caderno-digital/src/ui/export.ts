import type { ID, Notebook, Page, PageSize } from '../core/types';
import { buildPdf, type PdfImagePage } from '../core/pdf';
import { BACKUP_APP, BACKUP_VERSION, collectAssetIds, type BackupFile } from '../core/backup';
import { ImageCache } from '../render/image-cache';
import { Renderer } from '../render/renderer';
import { blobToBase64, canvasToBlob } from '../storage/assets';
import { SaveError, saveFile } from '../platform';
import type { App } from './app';
import type { NotebookView } from './notebook-view';
import { toast } from './overlay';

/** Nome de arquivo seguro em qualquer sistema. */
export function safeFileName(title: string, fallback = 'caderno'): string {
  const clean = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return clean || fallback;
}

/** Carrega caderno + páginas em ordem (salvando antes o que estiver aberto). */
async function loadNotebook(app: App, id: ID): Promise<{ notebook: Notebook; pages: Page[] } | null> {
  const open = app.notebookView;
  if (open?.editor && open.editor.notebook.id === id) await open.editor.flush();
  const notebook = await app.repo.getNotebook(id);
  if (!notebook) return null;
  const byId = new Map((await app.repo.getPages(id)).map((p) => [p.id, p]));
  const pages: Page[] = [];
  for (const s of notebook.sections) for (const pid of s.pageIds) {
    const p = byId.get(pid);
    if (p) pages.push(p);
  }
  return { notebook, pages };
}

function assetIdsOfPage(page: Page): ID[] {
  const ids: ID[] = [];
  for (const el of page.elements) if (el.type === 'image') ids.push(el.assetId);
  if (page.background.image) ids.push(page.background.image.assetId);
  return ids;
}

/** Rasteriza uma página inteira (papel + conteúdo) num canvas na escala pedida. */
export async function renderPageCanvas(renderer: Renderer, page: Page, size: PageSize, scale: number): Promise<HTMLCanvasElement> {
  await Promise.all(assetIdsOfPage(page).map((id) => renderer.images.load(id)));
  const c = document.createElement('canvas');
  c.width = Math.round(size.w * scale);
  c.height = Math.round(size.h * scale);
  const ctx = c.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  renderer.drawPage(ctx, page, size, { scale });
  return c;
}

async function deliver(filename: string, blob: Blob, done: string): Promise<void> {
  try {
    await saveFile(filename, blob, { preferShare: true });
    toast(done);
  } catch (e) {
    if (e instanceof SaveError && e.declined) return;
    toast((e as Error).message || 'Não foi possível salvar o arquivo.', { error: true });
  }
}

/** PDF com uma imagem JPEG por página (fiel ao que se vê na tela, inclusive papéis e fotos). */
export async function exportNotebookPdf(app: App, id: ID): Promise<void> {
  const data = await loadNotebook(app, id);
  if (!data) return toast('Caderno não encontrado.', { error: true });
  const { notebook, pages } = data;
  toast(`Gerando PDF (${pages.length} página${pages.length > 1 ? 's' : ''})…`, { ms: 4000 });
  const renderer = new Renderer(new ImageCache(app.repo, () => {}));
  const scale = pages.length > 60 ? 1.5 : 2;
  const out: PdfImagePage[] = [];
  try {
    for (const page of pages) {
      const canvas = await renderPageCanvas(renderer, page, notebook.pageSize, scale);
      const jpeg = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', 0.88)).arrayBuffer());
      out.push({ jpeg, pxW: canvas.width, pxH: canvas.height, ptW: notebook.pageSize.w * 0.75, ptH: notebook.pageSize.h * 0.75 });
      canvas.width = canvas.height = 0; // libera a memória do canvas já
      await new Promise((r) => setTimeout(r, 0)); // não travar a interface em cadernos grandes
    }
    const bytes = buildPdf(out, notebook.title);
    const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
    await deliver(safeFileName(notebook.title) + '.pdf', blob, 'PDF pronto');
  } catch (e) {
    toast('Falha ao gerar o PDF: ' + ((e as Error).message || 'erro desconhecido'), { error: true });
  }
}

/** Página atual como PNG (2×, nítido para compartilhar). */
export async function exportPagePng(view: NotebookView, pageId: ID): Promise<void> {
  const ed = view.editor;
  const page = ed.getPage(pageId);
  if (!page) return;
  try {
    const canvas = await renderPageCanvas(ed.renderer, page, ed.pageSize, 2);
    const blob = await canvasToBlob(canvas, 'image/png');
    const n = ed.order.indexOf(pageId) + 1;
    await deliver(`${safeFileName(ed.notebook.title)} - página ${n}.png`, blob, 'Imagem da página pronta');
  } catch (e) {
    toast('Falha ao gerar a imagem: ' + ((e as Error).message || 'erro desconhecido'), { error: true });
  }
}

/** Backup completo (.caderno.json): caderno, páginas e imagens em base64. Importável em outro aparelho. */
export async function exportNotebookBackup(app: App, id: ID): Promise<void> {
  const data = await loadNotebook(app, id);
  if (!data) return toast('Caderno não encontrado.', { error: true });
  const { notebook, pages } = data;
  try {
    const assets: BackupFile['assets'] = [];
    for (const aid of collectAssetIds(notebook, pages)) {
      const a = await app.repo.getAsset(aid);
      if (a) assets.push({ id: a.id, mime: a.mime, w: a.w, h: a.h, data: await blobToBase64(a.blob) });
    }
    const file: BackupFile = { app: BACKUP_APP, version: BACKUP_VERSION, exportedAt: Date.now(), notebook, pages, assets };
    const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
    await deliver(safeFileName(notebook.title) + '.caderno.json', blob, 'Backup pronto — importe-o em qualquer aparelho');
  } catch (e) {
    toast('Falha ao gerar o backup: ' + ((e as Error).message || 'erro desconhecido'), { error: true });
  }
}
