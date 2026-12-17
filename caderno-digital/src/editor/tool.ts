import type { ID, Vec } from '../core/types';
import type { Editor } from './editor';

export type ToolId = 'pen' | 'highlighter' | 'eraser' | 'select' | 'text' | 'shape' | 'hand' | 'laser' | 'eyedropper';

export interface ToolSample {
  /** coordenadas na página do gesto (unidades de página) */
  local: Vec;
  /** coordenadas na tela (px CSS relativos ao palco) */
  screen: Vec;
  pressure: number;
  time: number;
}

export interface ToolEvent extends ToolSample {
  pointerId: number;
  pointerType: string;
  /** página onde o gesto começou (fixa durante o gesto); em hover, a página sob o ponteiro */
  pageId: ID | null;
  hasPressure: boolean;
  shift: boolean;
  alt: boolean;
  mod: boolean;
  /** amostras intermediárias (getCoalescedEvents) — traços mais suaves com caneta */
  samples: ToolSample[];
  /** amostras previstas (getPredictedEvents) — só para pré-visualização com menor latência */
  predicted: ToolSample[];
}

/** Classe base das ferramentas (padrão Strategy: o editor delega o gesto à ferramenta ativa). */
export abstract class Tool {
  abstract readonly id: ToolId;
  readonly cursor: string = 'crosshair';

  constructor(protected readonly ed: Editor) {}

  down(_e: ToolEvent): void {}
  move(_e: ToolEvent): void {}
  up(_e: ToolEvent): void {}
  hover(_e: ToolEvent | null): void {}
  cancel(): void {}
  activate(): void {}
  deactivate(): void {}
  /** Desenha feedback na camada de overlay (ctx com transformação identidade, px de dispositivo). */
  drawOverlay(_ctx: CanvasRenderingContext2D): void {}
}
