import type { DashKind, PenKind, ShapeKind, TextStyle } from '../core/types';
import { DEFAULT_HIGHLIGHTER_COLORS, DEFAULT_PEN_COLORS } from '../core/color';
import { DEFAULT_TEXT_STYLE } from '../core/presets';
import { PEN_PRESETS } from '../core/stroke';

export type ThemeMode = 'system' | 'light' | 'dark';
export type PenMode = 'auto' | 'on' | 'off';
export type Symmetry = 'none' | 'vertical' | 'horizontal' | 'both';
export type EraserMode = 'stroke' | 'partial';

export interface Settings {
  theme: ThemeMode;
  accent: string;
  /** cor da "mesa" atrás das páginas (null = padrão do tema) */
  desk: string | null;
  toolbar: 'auto' | 'top' | 'bottom';
  penMode: PenMode;
  pressure: boolean;
  pressureGamma: number;
  smoothing: number;
  holdToStraighten: boolean;
  symmetry: Symmetry;
  twoFingerUndo: boolean;
  imageMax: number;
  penColors: string[];
  highlighterColors: string[];
  recentColors: string[];
  pen: { kind: PenKind; color: string; opacity: number; taper: boolean; sizes: Record<PenKind, number> };
  highlighter: { color: string; size: number; opacity: number; straight: boolean };
  eraser: { mode: EraserMode; size: number; highlighterOnly: boolean };
  select: { mode: 'lasso' | 'rect' };
  text: TextStyle;
  shape: { shape: ShapeKind; stroke: string; strokeWidth: number; fill: string | null; fillOpacity: number; dash: DashKind };
  laserColor: string;
  libSort: 'recent' | 'name' | 'created';
  lastNotebookId: string | null;
  welcomeDone: boolean;
}

const defaultSizes = Object.fromEntries(Object.entries(PEN_PRESETS).map(([k, v]) => [k, v.sizes[1]])) as Record<PenKind, number>;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  accent: '#2456d6',
  desk: null,
  toolbar: 'auto',
  penMode: 'auto',
  pressure: true,
  pressureGamma: 1,
  smoothing: 0.5,
  holdToStraighten: true,
  symmetry: 'none',
  twoFingerUndo: true,
  imageMax: 2048,
  penColors: DEFAULT_PEN_COLORS,
  highlighterColors: DEFAULT_HIGHLIGHTER_COLORS,
  recentColors: [],
  pen: { kind: 'ballpoint', color: '#1f4fd1', opacity: 1, taper: false, sizes: defaultSizes },
  highlighter: { color: '#ffe14d', size: 18, opacity: 0.45, straight: false },
  eraser: { mode: 'partial', size: 14, highlighterOnly: false },
  select: { mode: 'lasso' },
  text: DEFAULT_TEXT_STYLE,
  shape: { shape: 'rect', stroke: '#1b1f2a', strokeWidth: 3, fill: null, fillOpacity: 0.35, dash: 'solid' },
  laserColor: '#ff2d55',
  libSort: 'recent',
  lastNotebookId: null,
  welcomeDone: false,
};

const KEY = 'caderno-digital:settings';

function safeLoad(): Partial<Settings> {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Partial<Settings>) : {};
  } catch {
    return {};
  }
}

/** Mescla preservando chaves novas adicionadas em versões futuras (migração implícita). */
function merge(saved: Partial<Settings>): Settings {
  const s = { ...DEFAULT_SETTINGS, ...saved } as Settings;
  s.pen = { ...DEFAULT_SETTINGS.pen, ...(saved.pen ?? {}), sizes: { ...defaultSizes, ...(saved.pen?.sizes ?? {}) } };
  s.highlighter = { ...DEFAULT_SETTINGS.highlighter, ...(saved.highlighter ?? {}) };
  s.eraser = { ...DEFAULT_SETTINGS.eraser, ...(saved.eraser ?? {}) };
  s.select = { ...DEFAULT_SETTINGS.select, ...(saved.select ?? {}) };
  s.text = { ...DEFAULT_SETTINGS.text, ...(saved.text ?? {}) };
  s.shape = { ...DEFAULT_SETTINGS.shape, ...(saved.shape ?? {}) };
  return s;
}

type Listener = (s: Settings, prev: Settings) => void;

export class SettingsStore {
  private value: Settings = merge(safeLoad());
  private listeners = new Set<Listener>();
  private timer = 0;

  get(): Settings {
    return this.value;
  }

  update(patch: Partial<Settings> | ((s: Settings) => Partial<Settings>)): void {
    const prev = this.value;
    const p = typeof patch === 'function' ? patch(prev) : patch;
    this.value = { ...prev, ...p };
    for (const l of this.listeners) l(this.value, prev);
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.persist(), 250);
  }

  /** Registra uma cor como "recente" (aparece no seletor de cores). */
  pushRecentColor(color: string): void {
    const c = color.toLowerCase();
    const recent = [c, ...this.value.recentColors.filter((x) => x !== c)].slice(0, 12);
    this.update({ recentColors: recent });
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  persist(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.value));
    } catch {
      /* armazenamento indisponível: segue só em memória */
    }
  }
}

export const settings = new SettingsStore();
