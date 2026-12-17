import type { AssetRecord, Folder, ID, Notebook, Page, StickerRecord } from '../core/types';
import { collectAssetIds } from '../core/backup';

/**
 * Padrão Repository: o resto do app só conhece esta interface.
 * Implementações: IndexedDB (padrão, persistente) e Memória (fallback quando o
 * navegador bloqueia o armazenamento, ex.: modo privado ou iframe restrito).
 * Uma sincronização na nuvem poderia ser adicionada como um terceiro adaptador.
 */
export interface Repository {
  readonly kind: 'indexeddb' | 'memory';
  listNotebooks(): Promise<Notebook[]>;
  getNotebook(id: ID): Promise<Notebook | null>;
  putNotebook(nb: Notebook): Promise<void>;
  deleteNotebook(id: ID): Promise<void>;

  getPages(notebookId: ID): Promise<Page[]>;
  putPages(pages: readonly Page[]): Promise<void>;
  deletePages(ids: readonly ID[]): Promise<void>;

  listFolders(): Promise<Folder[]>;
  putFolder(folder: Folder): Promise<void>;
  deleteFolder(id: ID): Promise<void>;

  getAsset(id: ID): Promise<AssetRecord | null>;
  putAsset(asset: AssetRecord): Promise<void>;
  listAssetIds(): Promise<ID[]>;
  deleteAssets(ids: readonly ID[]): Promise<void>;

  listStickers(): Promise<StickerRecord[]>;
  putSticker(s: StickerRecord): Promise<void>;
  deleteSticker(id: ID): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* IndexedDB                                                            */
/* ------------------------------------------------------------------ */

const DB_NAME = 'caderno-digital';
const DB_VERSION = 1;
const STORES = ['notebooks', 'pages', 'folders', 'assets', 'stickers'] as const;
type StoreName = (typeof STORES)[number];

const promisify = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transação abortada'));
  });

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('IndexedDB não respondeu'));
      }
    }, 4000);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('notebooks')) db.createObjectStore('notebooks', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('pages')) db.createObjectStore('pages', { keyPath: 'id' }).createIndex('notebookId', 'notebookId');
        if (!db.objectStoreNames.contains('folders')) db.createObjectStore('folders', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('stickers')) db.createObjectStore('stickers', { keyPath: 'id' });
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        resolve(req.result);
      };
      req.onerror = () => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        reject(req.error);
      };
    } catch (e) {
      clearTimeout(timer);
      settled = true;
      reject(e);
    }
  });
}

class IdbRepository implements Repository {
  readonly kind = 'indexeddb' as const;
  constructor(private readonly db: IDBDatabase) {}

  private async all<T>(store: StoreName): Promise<T[]> {
    const tx = this.db.transaction(store, 'readonly');
    return promisify(tx.objectStore(store).getAll() as IDBRequest<T[]>);
  }

  private async get<T>(store: StoreName, id: ID): Promise<T | null> {
    const tx = this.db.transaction(store, 'readonly');
    return ((await promisify(tx.objectStore(store).get(id))) as T | undefined) ?? null;
  }

  private async putMany(store: StoreName, values: readonly unknown[]): Promise<void> {
    if (!values.length) return;
    const tx = this.db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const v of values) os.put(v);
    await done(tx);
  }

  private async deleteMany(store: StoreName, ids: readonly ID[]): Promise<void> {
    if (!ids.length) return;
    const tx = this.db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const id of ids) os.delete(id);
    await done(tx);
  }

  listNotebooks() {
    return this.all<Notebook>('notebooks');
  }
  getNotebook(id: ID) {
    return this.get<Notebook>('notebooks', id);
  }
  putNotebook(nb: Notebook) {
    return this.putMany('notebooks', [nb]);
  }
  async deleteNotebook(id: ID) {
    const pages = await this.getPages(id);
    const tx = this.db.transaction(['notebooks', 'pages'], 'readwrite');
    tx.objectStore('notebooks').delete(id);
    for (const p of pages) tx.objectStore('pages').delete(p.id);
    await done(tx);
  }

  async getPages(notebookId: ID) {
    const tx = this.db.transaction('pages', 'readonly');
    return promisify(tx.objectStore('pages').index('notebookId').getAll(notebookId) as IDBRequest<Page[]>);
  }
  putPages(pages: readonly Page[]) {
    return this.putMany('pages', pages);
  }
  deletePages(ids: readonly ID[]) {
    return this.deleteMany('pages', ids);
  }

  listFolders() {
    return this.all<Folder>('folders');
  }
  putFolder(folder: Folder) {
    return this.putMany('folders', [folder]);
  }
  deleteFolder(id: ID) {
    return this.deleteMany('folders', [id]);
  }

  getAsset(id: ID) {
    return this.get<AssetRecord>('assets', id);
  }
  putAsset(asset: AssetRecord) {
    return this.putMany('assets', [asset]);
  }
  async listAssetIds() {
    const tx = this.db.transaction('assets', 'readonly');
    return (await promisify(tx.objectStore('assets').getAllKeys())) as ID[];
  }
  deleteAssets(ids: readonly ID[]) {
    return this.deleteMany('assets', ids);
  }

  listStickers() {
    return this.all<StickerRecord>('stickers');
  }
  putSticker(s: StickerRecord) {
    return this.putMany('stickers', [s]);
  }
  deleteSticker(id: ID) {
    return this.deleteMany('stickers', [id]);
  }
}

/* ------------------------------------------------------------------ */
/* Memória (fallback)                                                   */
/* ------------------------------------------------------------------ */

export class MemoryRepository implements Repository {
  readonly kind = 'memory' as const;
  private notebooks = new Map<ID, Notebook>();
  private pages = new Map<ID, Page>();
  private folders = new Map<ID, Folder>();
  private assets = new Map<ID, AssetRecord>();
  private stickers = new Map<ID, StickerRecord>();

  async listNotebooks() {
    return [...this.notebooks.values()];
  }
  async getNotebook(id: ID) {
    return this.notebooks.get(id) ?? null;
  }
  async putNotebook(nb: Notebook) {
    this.notebooks.set(nb.id, nb);
  }
  async deleteNotebook(id: ID) {
    this.notebooks.delete(id);
    for (const [pid, p] of this.pages) if (p.notebookId === id) this.pages.delete(pid);
  }
  async getPages(notebookId: ID) {
    return [...this.pages.values()].filter((p) => p.notebookId === notebookId);
  }
  async putPages(pages: readonly Page[]) {
    for (const p of pages) this.pages.set(p.id, p);
  }
  async deletePages(ids: readonly ID[]) {
    for (const id of ids) this.pages.delete(id);
  }
  async listFolders() {
    return [...this.folders.values()];
  }
  async putFolder(f: Folder) {
    this.folders.set(f.id, f);
  }
  async deleteFolder(id: ID) {
    this.folders.delete(id);
  }
  async getAsset(id: ID) {
    return this.assets.get(id) ?? null;
  }
  async putAsset(a: AssetRecord) {
    this.assets.set(a.id, a);
  }
  async listAssetIds() {
    return [...this.assets.keys()];
  }
  async deleteAssets(ids: readonly ID[]) {
    for (const id of ids) this.assets.delete(id);
  }
  async listStickers() {
    return [...this.stickers.values()];
  }
  async putSticker(s: StickerRecord) {
    this.stickers.set(s.id, s);
  }
  async deleteSticker(id: ID) {
    this.stickers.delete(id);
  }
}

/** Abre o IndexedDB; se falhar, usa memória (o app avisa que nada será salvo). */
export async function openRepository(): Promise<Repository> {
  try {
    if (typeof indexedDB === 'undefined') throw new Error('sem IndexedDB');
    const db = await openDb();
    // teste rápido de escrita/leitura (alguns navegadores abrem mas falham ao gravar)
    const repo = new IdbRepository(db);
    await repo.listFolders();
    return repo;
  } catch (e) {
    console.warn('Armazenamento persistente indisponível, usando memória.', e);
    return new MemoryRepository();
  }
}

/**
 * Coleta de lixo de imagens: apaga assets que nenhum caderno (inclusive na lixeira)
 * nem a biblioteca de stickers referenciam mais.
 */
export async function collectGarbage(repo: Repository): Promise<number> {
  const used = new Set<ID>();
  for (const nb of await repo.listNotebooks()) {
    const pages = await repo.getPages(nb.id);
    for (const id of collectAssetIds(nb, pages)) used.add(id);
  }
  for (const s of await repo.listStickers()) used.add(s.assetId);
  const orphans = (await repo.listAssetIds()).filter((id) => !used.has(id));
  if (orphans.length) await repo.deleteAssets(orphans);
  return orphans.length;
}
