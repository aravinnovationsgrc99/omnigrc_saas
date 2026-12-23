/**
 * Minimal dependency-free PDF 1.4 generator for Consent Compliance Reports.
 * Renders clean ASCII/Latin-1 multi-page text reports using standard Helvetica Type1 font.
 */
function escapePdfText(raw: string): string {
  return String(raw || '')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

export function buildSimplePdf(title: string, lines: string[]): Buffer {
  const maxLinesPerPage = 48;
  const pages: string[][] = [];
  const allLines = [title, '='.repeat(Math.min(72, Math.max(20, title.length))), '', ...lines];
  for (let i = 0; i < allLines.length; i += maxLinesPerPage) {
    pages.push(allLines.slice(i, i + maxLinesPerPage));
  }
  if (pages.length === 0) pages.push([title]);

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font
  const fontObjNum = 3;
  const pageObjNums: number[] = [];
  const contentObjNums: number[] = [];

  for (let i = 0; i < pages.length; i++) {
    pageObjNums.push(4 + i * 2);
    contentObjNums.push(5 + i * 2);
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`,
  );
  objects.push(
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  );

  for (let i = 0; i < pages.length; i++) {
    const pageNum = pageObjNums[i];
    const contentNum = contentObjNums[i];
    const pageLines = pages[i];
    const commands: string[] = [
      'BT',
      '/F1 10 Tf',
      '14 TL',
      '42 756 Td',
    ];
    for (let j = 0; j < pageLines.length; j++) {
      const txt = escapePdfText(pageLines[j]);
      if (j === 0) {
        commands.push(`(${txt}) Tj`);
      } else {
        commands.push(`T* (${txt}) Tj`);
      }
    }
    commands.push('ET');
    const stream = commands.join('\n') + '\n';

    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream\nendobj\n`,
    );
  }

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += obj;
  }

  const xrefOffset = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${offsets.length}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(body, 'latin1');
}
