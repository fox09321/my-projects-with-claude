import type { AssetRecord, ID } from '../core/types';
import { uid } from '../core/geometry';
import type { Repository } from './repository';

/**
 * Imagens são guardadas como Blobs no IndexedDB, com ID = hash do conteúdo (SHA-256).
 * Vantagem: a mesma imagem/sticker usada várias vezes ocupa espaço uma única vez (deduplicação).
 */
export async function hashBlob(blob: Blob): Promise<ID> {
  try {
    if (globalThis.crypto?.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      return 'a' + [...new Uint8Array(digest)].slice(0, 14).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    /* contexto não seguro: cai no ID aleatório */
  }
  return 'a' + uid(24);
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((b) => {
        if (b) resolve(b);
        else {
          // alguns navegadores retornam null para tipos não suportados
          fetch(canvas.toDataURL(type, quality)).then((r) => r.blob()).then(resolve, reject);
        }
      }, type, quality);
    } catch (e) {
      reject(e);
    }
  });
}

/** Decodifica um Blob em <img> (respeita a orientação EXIF das fotos de celular). */
export async function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = 'async';
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Não foi possível abrir esta imagem (formato não suportado?).'));
      img.src = url;
    });
    return img;
  } finally {
    // a imagem já está decodificada; o URL pode ser liberado
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function detectAlpha(source: CanvasImageSource): boolean {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 96;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return true;
  ctx.drawImage(source, 0, 0, 96, 96);
  const d = ctx.getImageData(0, 0, 96, 96).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
  return false;
}

let webpSupport: boolean | null = null;
function supportsWebp(): boolean {
  if (webpSupport === null) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      webpSupport = c.toDataURL('image/webp').startsWith('data:image/webp');
    } catch {
      webpSupport = false;
    }
  }
  return webpSupport;
}

export interface PreparedImage {
  blob: Blob;
  w: number;
  h: number;
}

/**
 * Normaliza uma imagem externa (galeria, câmera, colar): reduz para `maxSize` no maior lado,
 * aplica a orientação EXIF e recomprime (JPEG para fotos; WebP/PNG quando há transparência).
 */
export async function prepareImage(input: Blob, maxSize: number, keepAlpha = true): Promise<PreparedImage> {
  const img = await loadImageElement(input);
  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new Error('Imagem vazia.');
  const s = Math.min(1, maxSize / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * s));
  const h = Math.max(1, Math.round(h0 * s));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const alpha = keepAlpha && !/jpe?g/i.test(input.type) && detectAlpha(canvas);
  const type = alpha ? (supportsWebp() ? 'image/webp' : 'image/png') : 'image/jpeg';
  const blob = await canvasToBlob(canvas, type, alpha ? 0.92 : 0.88);
  return { blob, w, h };
}

/** Salva um Blob já preparado como asset e devolve o registro. */
export async function storeAsset(repo: Repository, blob: Blob, w: number, h: number): Promise<AssetRecord> {
  const id = await hashBlob(blob);
  const existing = await repo.getAsset(id);
  if (existing) return existing;
  const rec: AssetRecord = { id, blob, mime: blob.type || 'image/png', w, h, createdAt: Date.now() };
  await repo.putAsset(rec);
  return rec;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH));
  return btoa(bin);
}

export function base64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
