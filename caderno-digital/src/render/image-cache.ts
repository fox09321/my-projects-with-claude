import type { ID } from '../core/types';
import type { Repository } from '../storage/repository';
import { loadImageElement } from '../storage/assets';

export interface CachedImage {
  source: CanvasImageSource;
  w: number;
  h: number;
}

interface Entry {
  state: 'loading' | 'ready' | 'error';
  img: CachedImage | null;
  bytes: number;
  lastUsed: number;
  promise: Promise<CachedImage | null>;
}

/**
 * Cache LRU de imagens decodificadas (ImageBitmap). Decodificar uma foto é caro, e manter
 * todas decodificadas estoura a memória do celular: limitamos por orçamento de bytes (w·h·4)
 * e liberamos as menos usadas recentemente que não estão visíveis.
 */
export class ImageCache {
  private entries = new Map<ID, Entry>();
  private frame = 0;
  private total = 0;
  private readonly budget: number;

  constructor(
    private readonly repo: Repository,
    private readonly onReady: (id: ID) => void,
  ) {
    const mobile = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
    this.budget = (mobile ? 140 : 320) * 1024 * 1024;
  }

  /** Retorna a imagem se pronta; caso contrário dispara o carregamento e retorna null. */
  get(id: ID): CachedImage | null {
    const e = this.entries.get(id);
    if (!e) {
      void this.load(id);
      return null;
    }
    e.lastUsed = this.frame;
    return e.img;
  }

  load(id: ID): Promise<CachedImage | null> {
    const existing = this.entries.get(id);
    if (existing) {
      existing.lastUsed = this.frame;
      return existing.promise;
    }
    const entry: Entry = { state: 'loading', img: null, bytes: 0, lastUsed: this.frame, promise: Promise.resolve(null) };
    entry.promise = (async () => {
      try {
        const rec = await this.repo.getAsset(id);
        if (!rec) throw new Error('asset ausente');
        const img = await decode(rec.blob);
        entry.img = img;
        entry.state = 'ready';
        entry.bytes = img.w * img.h * 4;
        this.total += entry.bytes;
        this.onReady(id);
        this.evict();
        return img;
      } catch {
        entry.state = 'error';
        return null;
      }
    })();
    this.entries.set(id, entry);
    return entry.promise;
  }

  /** Pré-popula com uma imagem já decodificada (ex.: logo após inserir). */
  put(id: ID, source: CanvasImageSource, w: number, h: number): void {
    if (this.entries.has(id)) return;
    const img = { source, w, h };
    this.entries.set(id, { state: 'ready', img, bytes: w * h * 4, lastUsed: this.frame, promise: Promise.resolve(img) });
    this.total += w * h * 4;
  }

  nextFrame(): void {
    this.frame++;
  }

  private evict(): void {
    if (this.total <= this.budget) return;
    const ready = [...this.entries.entries()].filter(([, e]) => e.state === 'ready' && e.lastUsed < this.frame - 1);
    ready.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [id, e] of ready) {
      if (this.total <= this.budget * 0.8) break;
      const src = e.img?.source;
      if (src && 'close' in src && typeof (src as ImageBitmap).close === 'function') (src as ImageBitmap).close();
      this.total -= e.bytes;
      this.entries.delete(id);
    }
  }
}

async function decode(blob: Blob): Promise<CachedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      return { source: bmp, w: bmp.width, h: bmp.height };
    } catch {
      /* fallback abaixo (ex.: SVG) */
    }
  }
  const img = await loadImageElement(blob);
  return { source: img, w: img.naturalWidth, h: img.naturalHeight };
}
