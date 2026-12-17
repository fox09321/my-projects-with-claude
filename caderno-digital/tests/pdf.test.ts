import { describe, expect, it } from 'vitest';
import { buildPdf } from '../src/core/pdf';

describe('PDF', () => {
  it('gera estrutura válida com xref apontando para os objetos', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const bytes = buildPdf([
      { jpeg, pxW: 10, pxH: 20, ptW: 595.5, ptH: 842.25 },
      { jpeg, pxW: 10, pxH: 20, ptW: 595.5, ptH: 842.25 },
    ], 'Matemática');
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    const startxref = Number(text.match(/startxref\n(\d+)/)![1]);
    expect(text.slice(startxref, startxref + 4)).toBe('xref');
    const entries = [...text.slice(startxref).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(entries.length).toBe(1 + 1 + 2 * 3 + 1); // catálogo, páginas, 2×(pág, conteúdo, img), info
    entries.forEach((off, i) => expect(text.slice(off).startsWith(`${i + 1} 0 obj`)).toBe(true));
    expect(text).toContain('/Count 2');
  });
});
