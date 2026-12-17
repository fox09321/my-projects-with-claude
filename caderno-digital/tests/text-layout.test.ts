import { describe, expect, it } from 'vitest';
import { layoutText, wrapText } from '../src/core/text-layout';
import { DEFAULT_TEXT_STYLE } from '../src/core/presets';

const mono = (t: string) => t.length * 10; // 10px por caractere

describe('quebra de texto', () => {
  it('quebra entre palavras', () => {
    expect(wrapText('ola mundo bonito', 100, mono)).toEqual(['ola mundo', 'bonito']);
  });
  it('respeita quebras manuais e linhas vazias', () => {
    expect(wrapText('a\n\nb', 100, mono)).toEqual(['a', '', 'b']);
  });
  it('quebra palavras maiores que a largura', () => {
    expect(wrapText('abcdefghijkl', 50, mono)).toEqual(['abcde', 'fghij', 'kl']);
  });
  it('palavra longa no meio da frase', () => {
    expect(wrapText('oi abcdefghijkl fim', 50, mono)).toEqual(['oi', 'abcde', 'fghij', 'kl', 'fim']);
  });
  it('acentos e cedilha contam como 1 caractere', () => {
    expect(wrapText('ação é útil', 40, mono)).toEqual(['ação', 'é', 'útil']);
  });
  it('layout calcula altura com padding', () => {
    const l = layoutText('linha 1\nlinha 2', { ...DEFAULT_TEXT_STYLE, fontSize: 20 }, 300, mono);
    expect(l.lines).toHaveLength(2);
    expect(l.height).toBeCloseTo(2 * 20 * 1.35 + l.padding * 2);
  });
});
