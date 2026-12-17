import type { Vec } from '../core/types';

/**
 * Câmera 2D: converte coordenadas do documento (páginas empilhadas verticalmente)
 * para a tela. tela = doc × zoom + (x, y)
 */
export class Camera {
  zoom = 1;
  x = 0;
  y = 0;

  toScreen(p: Vec): Vec {
    return { x: p.x * this.zoom + this.x, y: p.y * this.zoom + this.y };
  }

  toDoc(s: Vec): Vec {
    return { x: (s.x - this.x) / this.zoom, y: (s.y - this.y) / this.zoom };
  }

  /** Zoom mantendo fixo o ponto da tela `s` (zoom "em direção ao cursor/dedos"). */
  zoomAt(s: Vec, zoom: number): void {
    const d = this.toDoc(s);
    this.zoom = zoom;
    this.x = s.x - d.x * zoom;
    this.y = s.y - d.y * zoom;
  }
}
