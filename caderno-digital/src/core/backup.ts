import type { Notebook, Page, PageElement, Section } from './types';
import { DEFAULT_BACKGROUND, DEFAULT_COVER } from './presets';

/**
 * Formato de backup (.caderno.json): o caderno, suas páginas e as imagens em base64.
 * Serve para levar um caderno do celular para o notebook (ou guardar uma cópia).
 */

export const BACKUP_APP = 'caderno-digital';
export const BACKUP_VERSION = 1;

export interface BackupAsset {
  id: string;
  mime: string;
  w: number;
  h: number;
  /** conteúdo em base64 (sem prefixo data:) */
  data: string;
}

export interface BackupFile {
  app: typeof BACKUP_APP;
  version: number;
  exportedAt: number;
  notebook: Notebook;
  pages: Page[];
  assets: BackupAsset[];
}

export class BackupError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Valida a estrutura mínima (o arquivo vem de fora: nunca confiar). */
export function validateBackup(raw: unknown): BackupFile {
  if (!isObj(raw) || raw.app !== BACKUP_APP) throw new BackupError('Este arquivo não é um backup do Caderno Digital.');
  if (typeof raw.version !== 'number' || raw.version > BACKUP_VERSION) throw new BackupError('Versão de backup não suportada.');
  if (!isObj(raw.notebook) || !Array.isArray(raw.pages) || !Array.isArray(raw.assets)) throw new BackupError('Backup incompleto ou corrompido.');
  const nb = raw.notebook;
  if (typeof nb.title !== 'string' || !Array.isArray(nb.sections)) throw new BackupError('Dados do caderno inválidos.');
  for (const p of raw.pages) if (!isObj(p) || typeof p.id !== 'string' || !Array.isArray(p.elements)) throw new BackupError('Página inválida no backup.');
  for (const a of raw.assets) if (!isObj(a) || typeof a.id !== 'string' || typeof a.data !== 'string') throw new BackupError('Imagem inválida no backup.');
  return raw as unknown as BackupFile;
}

/**
 * Gera novos IDs para caderno, seções, páginas e elementos (importar o mesmo backup duas vezes
 * não pode colidir). Assets mantêm o ID (são endereçados por conteúdo e podem ser compartilhados).
 */
export function remapBackup(b: BackupFile, newId: () => string, now = Date.now()): { notebook: Notebook; pages: Page[] } {
  const nbId = newId();
  const pageMap = new Map<string, string>();
  for (const p of b.pages) pageMap.set(p.id, newId());

  const sections: Section[] = (b.notebook.sections ?? []).map((s) => ({
    id: newId(),
    title: String(s.title ?? 'Seção'),
    color: String(s.color ?? '#2456d6'),
    pageIds: (s.pageIds ?? []).filter((id) => pageMap.has(id)).map((id) => pageMap.get(id)!),
  }));
  if (sections.length === 0) sections.push({ id: newId(), title: 'Geral', color: '#2456d6', pageIds: [...pageMap.values()] });

  const pages: Page[] = b.pages.map((p) => ({
    id: pageMap.get(p.id)!,
    notebookId: nbId,
    background: { ...DEFAULT_BACKGROUND, ...(p.background ?? {}) },
    elements: (p.elements ?? []).map((el) => ({ ...el, id: newId() }) as PageElement),
    bookmarked: !!p.bookmarked,
    updatedAt: now,
  }));

  const notebook: Notebook = {
    ...b.notebook,
    id: nbId,
    title: b.notebook.title,
    cover: { ...DEFAULT_COVER, ...(b.notebook.cover ?? {}) },
    defaultBackground: { ...DEFAULT_BACKGROUND, ...(b.notebook.defaultBackground ?? {}) },
    sections,
    folderId: null,
    deletedAt: null,
    favorite: !!b.notebook.favorite,
    createdAt: now,
    updatedAt: now,
    lastPageId: undefined,
  };
  return { notebook, pages };
}

/** IDs de assets usados por um caderno (imagens, stickers, fundos e capa). */
export function collectAssetIds(notebook: Notebook, pages: readonly Page[]): Set<string> {
  const ids = new Set<string>();
  if (notebook.cover.imageAssetId) ids.add(notebook.cover.imageAssetId);
  if (notebook.defaultBackground.image) ids.add(notebook.defaultBackground.image.assetId);
  for (const p of pages) {
    if (p.background.image) ids.add(p.background.image.assetId);
    for (const el of p.elements) if (el.type === 'image') ids.add(el.assetId);
  }
  return ids;
}
