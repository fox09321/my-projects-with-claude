/**
 * Adaptador de plataforma: o mesmo código roda como PWA instalado, numa aba comum
 * ou embutido num frame restrito (ex.: link de teste publicado). Aqui ficam as diferenças.
 */

interface DownloadsNs {
  save(req: { filename: string; data: Blob | string | ArrayBuffer | ArrayBufferView }): Promise<{ status: 'saved' | 'delivered' }>;
}
interface ClaudeRuntime {
  use(name: string): Promise<unknown>;
}

const runtime = (window as unknown as { claude?: ClaudeRuntime }).claude;

/** Rodando dentro de um frame (iframe) — service worker e downloads diretos podem estar bloqueados. */
export const embedded = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

/** Página hospedada no claude.ai (frame com capacidades declaradas). */
export const hosted = typeof runtime?.use === 'function';

let downloads: DownloadsNs | null | undefined = hosted ? undefined : null;
const downloadsReady: Promise<DownloadsNs | null> = hosted
  ? runtime!
      .use('downloads')
      .then((ns) => (downloads = (ns as DownloadsNs | null) ?? null))
      .catch(() => (downloads = null))
  : Promise.resolve(null);

/** Exportar arquivos é possível aqui? (no frame hospedado depende da capacidade "downloads") */
export function canSaveFiles(): boolean {
  if (!hosted) return true;
  return downloads !== null;
}

export function whenSaveReady(): Promise<boolean> {
  return downloadsReady.then(() => canSaveFiles());
}

export class SaveError extends Error {
  constructor(
    message: string,
    readonly declined = false,
  ) {
    super(message);
  }
}

/**
 * Salva um arquivo gerado pelo app. Ordem de preferência:
 *  1. capacidade "downloads" (frame hospedado);
 *  2. folha de compartilhamento com arquivo (iPad/iPhone/Android: "Salvar em Arquivos");
 *  3. <a download> (computador).
 */
export async function saveFile(filename: string, blob: Blob, opts: { preferShare?: boolean } = {}): Promise<void> {
  if (hosted) {
    const ns = await downloadsReady;
    if (!ns) throw new SaveError('Exportar arquivos não está disponível nesta visualização.');
    try {
      await ns.save({ filename, data: blob });
      return;
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'declined') throw new SaveError('Download cancelado.', true);
      if (code === 'rate_limited') throw new SaveError('Aguarde um instante e tente de novo.');
      if (code === 'host_unavailable') throw new SaveError('Este app não consegue salvar arquivos. Abra no navegador ou no computador.');
      throw new SaveError('Não foi possível salvar o arquivo aqui.');
    }
  }
  const file = new File([blob], filename, { type: blob.type });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (opts.preferShare && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename });
      return;
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') throw new SaveError('Compartilhamento cancelado.', true);
      /* sem ativação do usuário (geração demorada): cai para o download comum */
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Registra o service worker (offline + instalação). Não se aplica dentro de frames. */
export function registerServiceWorker(): void {
  if (embedded || hosted || !('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW não registrado', e));
  });
}

/** Lê imagens recebidas pelo "Compartilhar" do sistema (Web Share Target, Android). */
export async function takeSharedFiles(): Promise<File[]> {
  const params = new URLSearchParams(location.search);
  if (!params.has('share-target') || !('caches' in window)) return [];
  const files: File[] = [];
  try {
    const cache = await caches.open('caderno-share');
    for (const req of await cache.keys()) {
      const res = await cache.match(req);
      if (!res || req.url.endsWith('/text')) continue;
      const blob = await res.blob();
      files.push(new File([blob], 'compartilhado', { type: blob.type || 'image/png' }));
      await cache.delete(req);
    }
  } catch {
    /* sem cache */
  }
  history.replaceState(null, '', location.pathname);
  return files;
}

/** Ação de atalho do ícone (manifest "shortcuts"): ?action=new */
export function takeStartAction(): string | null {
  const params = new URLSearchParams(location.search);
  const a = params.get('action');
  if (a) history.replaceState(null, '', location.pathname);
  return a;
}

export const isStandalone = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Solicita armazenamento persistente (o navegador não apaga os cadernos sob pressão de espaço). */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean } | null> {
  try {
    const e = await navigator.storage.estimate();
    const persisted = (await navigator.storage.persisted?.()) ?? false;
    return { usage: e.usage ?? 0, quota: e.quota ?? 0, persisted };
  } catch {
    return null;
  }
}
