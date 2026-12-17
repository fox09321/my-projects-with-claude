/**
 * Modelo de domínio do Caderno Digital.
 *
 * Convenções:
 *  - Todas as coordenadas de elementos estão em "unidades de página" (≈ px CSS a 96 dpi
 *    com zoom 100%). Uma folha A4 retrato tem 794 × 1123 unidades.
 *  - Os elementos são IMUTÁVEIS (readonly). Toda alteração cria um novo objeto.
 *    Isso permite: undo/redo por snapshot barato (só referências), caches em WeakMap
 *    (Path2D, bounding boxes) e detecção de mudança por identidade (===).
 */

export type ID = string;

export interface Vec {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Ponto de traço: posição + pressão normalizada (0..1). */
export interface StrokePoint {
  readonly x: number;
  readonly y: number;
  readonly p: number;
}

export type PenKind =
  | 'fountain'
  | 'ballpoint'
  | 'brush'
  | 'pencil'
  | 'crayon'
  | 'marker'
  | 'calligraphy'
  | 'neon'
  | 'highlighter';

export interface StrokeEl {
  readonly id: ID;
  readonly type: 'stroke';
  readonly kind: PenKind;
  readonly points: readonly StrokePoint[];
  readonly color: string;
  readonly size: number;
  readonly opacity: number;
  /** Pontas afinadas (início/fim). */
  readonly taper?: boolean;
  /** Indicam que a ponta foi criada por um corte da borracha (sem afinar). */
  readonly cutStart?: boolean;
  readonly cutEnd?: boolean;
}

/** Caixa com rotação em torno do centro. w/h podem ser negativos em linhas/setas (direção). */
export interface BoxProps {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** radianos, em torno do centro da caixa */
  readonly rotation: number;
}

export interface ImageEl extends BoxProps {
  readonly id: ID;
  readonly type: 'image';
  readonly assetId: ID;
  readonly sticker?: boolean;
  readonly opacity?: number;
  readonly flipX?: boolean;
}

export type FontKey = 'sans' | 'serif' | 'mono' | 'caveat' | 'patrick' | 'pacifico' | 'typewriter';
export type TextAlign = 'left' | 'center' | 'right';

export interface TextStyle {
  readonly font: FontKey;
  readonly fontSize: number;
  readonly color: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly align: TextAlign;
  /** cor de fundo da caixa (efeito post-it / destaque) */
  readonly background: string | null;
}

export interface TextEl extends BoxProps, TextStyle {
  readonly id: ID;
  readonly type: 'text';
  readonly text: string;
}

export type ShapeKind =
  | 'line'
  | 'arrow'
  | 'doubleArrow'
  | 'rect'
  | 'roundRect'
  | 'ellipse'
  | 'triangle'
  | 'diamond'
  | 'star'
  | 'hexagon'
  | 'heart'
  | 'speech';

export type DashKind = 'solid' | 'dashed' | 'dotted';

export interface ShapeEl extends BoxProps {
  readonly id: ID;
  readonly type: 'shape';
  readonly shape: ShapeKind;
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly fill: string | null;
  readonly fillOpacity: number;
  readonly dash: DashKind;
}

export type PageElement = StrokeEl | ImageEl | TextEl | ShapeEl;
export type BoxElement = ImageEl | TextEl | ShapeEl;

export type PatternKind =
  | 'blank'
  | 'lined'
  | 'grid'
  | 'dots'
  | 'millimeter'
  | 'isometric'
  | 'hex'
  | 'music'
  | 'cornell'
  | 'calligraphy'
  | 'todo'
  | 'weekly'
  | 'monthly';

export type ImageFit = 'cover' | 'contain' | 'stretch' | 'tile';

export interface BackgroundImage {
  readonly assetId: ID;
  readonly fit: ImageFit;
  readonly opacity: number;
}

export interface PageBackground {
  readonly pattern: PatternKind;
  readonly paperColor: string;
  readonly lineColor: string;
  /** espaçamento entre linhas/quadrados em unidades de página */
  readonly spacing: number;
  readonly lineWidth: number;
  /** linha de margem vertical (estilo caderno brasileiro) */
  readonly margin: boolean;
  readonly marginColor: string;
  readonly image: BackgroundImage | null;
}

export interface Page {
  readonly id: ID;
  readonly notebookId: ID;
  readonly background: PageBackground;
  readonly elements: readonly PageElement[];
  readonly bookmarked?: boolean;
  readonly updatedAt: number;
}

/** Seção = "matéria" de um caderno de matérias (divisória colorida). */
export interface Section {
  readonly id: ID;
  readonly title: string;
  readonly color: string;
  readonly pageIds: readonly ID[];
}

export type CoverPattern = 'solid' | 'stripes' | 'dots' | 'grid' | 'diagonal' | 'waves' | 'hearts';

export interface Cover {
  readonly color: string;
  readonly pattern: CoverPattern;
  readonly imageAssetId: ID | null;
}

export interface PageSize {
  readonly w: number;
  readonly h: number;
}

export interface Notebook {
  readonly id: ID;
  readonly title: string;
  readonly cover: Cover;
  readonly pageSize: PageSize;
  readonly defaultBackground: PageBackground;
  readonly sections: readonly Section[];
  readonly folderId: ID | null;
  readonly favorite: boolean;
  readonly deletedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastPageId?: ID;
}

export interface Folder {
  readonly id: ID;
  readonly name: string;
  readonly color: string;
  readonly createdAt: number;
}

export interface AssetRecord {
  readonly id: ID;
  readonly blob: Blob;
  readonly mime: string;
  readonly w: number;
  readonly h: number;
  readonly createdAt: number;
}

export interface StickerRecord {
  readonly id: ID;
  readonly assetId: ID;
  readonly w: number;
  readonly h: number;
  readonly createdAt: number;
}

export const isBoxElement = (el: PageElement): el is BoxElement => el.type !== 'stroke';
