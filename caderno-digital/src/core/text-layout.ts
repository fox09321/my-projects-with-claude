import type { FontKey, TextStyle } from './types';

/** Fontes disponíveis para texto digitado. As manuscritas são empacotadas no app (funcionam offline). */
export const FONTS: Readonly<Record<FontKey, { label: string; stack: string }>> = {
  sans: { label: 'Sem serifa', stack: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif' },
  serif: { label: 'Serifada', stack: 'Georgia, "Times New Roman", Times, serif' },
  mono: { label: 'Monoespaçada', stack: 'ui-monospace, Menlo, Consolas, "Courier New", monospace' },
  caveat: { label: 'Manuscrita', stack: 'Caveat, "Segoe Print", cursive' },
  patrick: { label: 'Letra de forma', stack: '"Patrick Hand", "Comic Sans MS", cursive' },
  pacifico: { label: 'Cursiva (títulos)', stack: 'Pacifico, "Brush Script MT", cursive' },
  typewriter: { label: 'Máquina de escrever', stack: '"Special Elite", "Courier New", monospace' },
};

export const LINE_HEIGHT = 1.35;

export function fontString(style: Pick<TextStyle, 'font' | 'bold' | 'italic'>, size: number): string {
  const f = FONTS[style.font] ?? FONTS.sans;
  return `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${size}px ${f.stack}`;
}

/** Espaçamento interno da caixa de texto (maior quando há cor de fundo, estilo post-it). */
export const textPadding = (style: Pick<TextStyle, 'fontSize' | 'background'>): number =>
  style.background ? Math.round(style.fontSize * 0.45) : Math.max(2, Math.round(style.fontSize * 0.15));

export type Measure = (text: string) => number;

/**
 * Quebra de linhas gulosa, imitando o CSS `white-space: pre-wrap; overflow-wrap: anywhere`:
 *  - respeita \n do usuário;
 *  - quebra entre palavras;
 *  - palavras maiores que a largura são quebradas por caractere.
 */
export function wrapText(text: string, maxWidth: number, measure: Measure): string[] {
  const lines: string[] = [];
  const width = Math.max(1, maxWidth);

  const breakWord = (word: string): string[] => {
    const parts: string[] = [];
    let chunk = '';
    for (const ch of word) {
      if (chunk && measure(chunk + ch) > width) {
        parts.push(chunk);
        chunk = ch;
      } else chunk += ch;
    }
    if (chunk) parts.push(chunk);
    return parts;
  };

  for (const para of text.split('\n')) {
    if (para.length === 0) {
      lines.push('');
      continue;
    }
    const tokens = para.match(/\S+\s*|\s+/g) ?? [para];
    let line = '';
    for (const tok of tokens) {
      const candidate = line + tok;
      if (measure(candidate.trimEnd()) <= width) {
        line = candidate;
        continue;
      }
      if (line.trim().length) {
        lines.push(line.trimEnd());
        line = '';
      }
      if (measure(tok.trimEnd()) <= width) {
        line = tok;
      } else {
        const word = tok.trimEnd();
        const trailing = tok.slice(word.length); // preserva o espaço após a palavra
        const parts = breakWord(word);
        for (let i = 0; i < parts.length - 1; i++) lines.push(parts[i]);
        line = (parts[parts.length - 1] ?? '') + trailing;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export interface TextLayout {
  lines: string[];
  lineHeight: number;
  padding: number;
  height: number;
}

export function layoutText(text: string, style: TextStyle, width: number, measure: Measure): TextLayout {
  const padding = textPadding(style);
  const lineHeight = style.fontSize * LINE_HEIGHT;
  const lines = wrapText(text, Math.abs(width) - padding * 2, measure);
  return { lines, lineHeight, padding, height: lines.length * lineHeight + padding * 2 };
}
