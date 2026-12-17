/**
 * Gerador mínimo de PDF (sem dependências): cada página é uma imagem JPEG (DCTDecode).
 * Estrutura: Catálogo → Páginas → (Página, Conteúdo, Imagem) × N → Info → xref → trailer.
 * Os offsets de bytes de cada objeto são calculados durante a montagem para a tabela xref.
 */

export interface PdfImagePage {
  /** bytes JPEG */
  jpeg: Uint8Array;
  /** dimensões da imagem em pixels */
  pxW: number;
  pxH: number;
  /** dimensões da página em pontos (1/72 pol). px CSS → pt: × 0.75 */
  ptW: number;
  ptH: number;
}

const enc = new TextEncoder();

/** String de texto PDF em UTF-16BE (hex), aceita acentos: <FEFF....> */
function pdfTextString(s: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toString();

export function buildPdf(pages: readonly PdfImagePage[], title = 'Caderno'): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (b: Uint8Array | string) => {
    const bytes = typeof b === 'string' ? enc.encode(b) : b;
    chunks.push(bytes);
    size += bytes.length;
  };
  const beginObj = (id: number) => {
    offsets[id] = size;
    push(`${id} 0 obj\n`);
  };

  const n = pages.length;
  const pageObj = (i: number) => 3 + i * 3;
  const infoId = 3 + n * 3;

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // comentário binário (indica arquivo binário)

  beginObj(1);
  push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  beginObj(2);
  push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] /Count ${n} >>\nendobj\n`);

  pages.forEach((pg, i) => {
    const pid = pageObj(i);
    const cid = pid + 1;
    const iid = pid + 2;
    beginObj(pid);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pg.ptW)} ${fmt(pg.ptH)}] ` +
        `/Resources << /XObject << /Im0 ${iid} 0 R >> >> /Contents ${cid} 0 R >>\nendobj\n`,
    );
    const content = `q ${fmt(pg.ptW)} 0 0 ${fmt(pg.ptH)} 0 0 cm /Im0 Do Q`;
    beginObj(cid);
    push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
    beginObj(iid);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${pg.pxW} /Height ${pg.pxH} /ColorSpace /DeviceRGB ` +
        `/BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>\nstream\n`,
    );
    push(pg.jpeg);
    push('\nendstream\nendobj\n');
  });

  beginObj(infoId);
  push(`<< /Title ${pdfTextString(title)} /Producer ${pdfTextString('Caderno Digital')} >>\nendobj\n`);

  const xref = size;
  const count = infoId + 1;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let id = 1; id < count; id++) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
