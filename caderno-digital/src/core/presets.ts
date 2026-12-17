import type { Cover, PageBackground, PatternKind, TextStyle } from './types';

export const PAGE_SIZES = [
  { id: 'a4p', label: 'A4 retrato', w: 794, h: 1123 },
  { id: 'a4l', label: 'A4 paisagem', w: 1123, h: 794 },
  { id: 'a5', label: 'A5 (pequeno)', w: 559, h: 794 },
  { id: 'letter', label: 'Carta', w: 816, h: 1056 },
  { id: 'square', label: 'Quadrado', w: 900, h: 900 },
  { id: 'wide', label: 'Tela 16:9', w: 1280, h: 720 },
] as const;

export const PATTERNS: readonly { kind: PatternKind; label: string }[] = [
  { kind: 'blank', label: 'Liso' },
  { kind: 'lined', label: 'Pautado' },
  { kind: 'grid', label: 'Quadriculado' },
  { kind: 'dots', label: 'Pontilhado' },
  { kind: 'millimeter', label: 'Milimetrado' },
  { kind: 'isometric', label: 'Isométrico' },
  { kind: 'hex', label: 'Hexagonal' },
  { kind: 'music', label: 'Pauta musical' },
  { kind: 'cornell', label: 'Cornell' },
  { kind: 'calligraphy', label: 'Caligrafia' },
  { kind: 'todo', label: 'Lista de tarefas' },
  { kind: 'weekly', label: 'Planner semanal' },
  { kind: 'monthly', label: 'Calendário' },
];

export const DEFAULT_BACKGROUND: PageBackground = {
  pattern: 'lined',
  paperColor: '#ffffff',
  lineColor: '#a9c4ee',
  spacing: 30,
  lineWidth: 1,
  margin: true,
  marginColor: '#ef8a8a',
  image: null,
};

/** Combinações prontas de papel (para criação rápida de cadernos). */
export const PAPER_PRESETS: readonly { name: string; bg: PageBackground }[] = [
  { name: 'Clássico', bg: DEFAULT_BACKGROUND },
  { name: 'Quadriculado', bg: { ...DEFAULT_BACKGROUND, pattern: 'grid', lineColor: '#c3d3ea', spacing: 24, margin: false } },
  { name: 'Bullet journal', bg: { ...DEFAULT_BACKGROUND, pattern: 'dots', paperColor: '#fbf7ea', lineColor: '#9a9a9a', spacing: 22, margin: false } },
  { name: 'Liso', bg: { ...DEFAULT_BACKGROUND, pattern: 'blank', margin: false } },
  { name: 'Lousa', bg: { ...DEFAULT_BACKGROUND, pattern: 'grid', paperColor: '#1f3b2d', lineColor: '#4f7a62', spacing: 30, margin: false } },
  { name: 'Noite', bg: { ...DEFAULT_BACKGROUND, pattern: 'dots', paperColor: '#141a2e', lineColor: '#4a5a7a', spacing: 24, margin: false } },
  { name: 'Kraft', bg: { ...DEFAULT_BACKGROUND, pattern: 'lined', paperColor: '#e2c9a0', lineColor: '#b0895a', marginColor: '#c0563f' } },
  { name: 'Planner', bg: { ...DEFAULT_BACKGROUND, pattern: 'weekly', lineColor: '#c9ced6', spacing: 26, margin: false } },
];

export const DEFAULT_COVER: Cover = { color: '#2456d6', pattern: 'solid', imageAssetId: null };

export const DEFAULT_TEXT_STYLE: TextStyle = {
  font: 'sans',
  fontSize: 22,
  color: '#1b1f2a',
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  align: 'left',
  background: null,
};

export const TEXT_SIZES = [12, 14, 16, 18, 22, 26, 32, 40, 48, 64, 80];
