import PDFDocument from 'pdfkit';

const BRAND = '#F2994A';
const MUTED = '#6B7280';
const TEXT = '#111827';

/**
 * Small layout helper over pdfkit for Pawly documents (pet passport, prescriptions, receipts).
 * Built-in Helvetica only covers Latin text, so documents are rendered in English.
 */
export class PawlyPdf {
  readonly doc: PDFKit.PDFDocument;

  constructor(title: string, subtitle?: string) {
    this.doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: title, Author: 'Pawly' } });
    this.doc
      .fillColor(BRAND)
      .font('Helvetica-Bold')
      .fontSize(22)
      .text('Pawly', { continued: true });
    this.doc
      .fillColor(MUTED)
      .font('Helvetica')
      .fontSize(10)
      .text(`   ${subtitle ?? ''}`, { baseline: 'alphabetic' });
    this.doc.moveDown(0.6).fillColor(TEXT).font('Helvetica-Bold').fontSize(16).text(title);
    this.rule();
  }

  section(heading: string): this {
    this.ensureSpace(60);
    this.doc
      .moveDown(0.8)
      .fillColor(BRAND)
      .font('Helvetica-Bold')
      .fontSize(12)
      .text(heading.toUpperCase());
    this.doc.moveDown(0.3).fillColor(TEXT).font('Helvetica').fontSize(10);
    return this;
  }

  field(label: string, value: string | number | null | undefined): this {
    if (value === null || value === undefined || value === '') return this;
    this.ensureSpace(16);
    this.doc.font('Helvetica-Bold').fillColor(MUTED).text(`${label}: `, { continued: true });
    this.doc
      .font('Helvetica')
      .fillColor(TEXT)
      .text(clean(String(value)));
    return this;
  }

  paragraph(text: string | null | undefined): this {
    if (!text) return this;
    this.ensureSpace(20);
    this.doc.font('Helvetica').fillColor(TEXT).fontSize(10).text(clean(text));
    return this;
  }

  /** Simple table; widths are fractions of the usable width. */
  table(headers: string[], rows: Array<Array<string | null | undefined>>, widths?: number[]): this {
    const { doc } = this;
    const left = doc.page.margins.left;
    const usable = doc.page.width - left - doc.page.margins.right;
    const fractions = widths ?? headers.map(() => 1 / headers.length);
    const columnX = fractions.reduce<number[]>((acc, _, index) => {
      acc.push(index === 0 ? left : acc[index - 1] + fractions[index - 1] * usable);
      return acc;
    }, []);

    const drawRow = (cells: Array<string | null | undefined>, bold: boolean) => {
      const heights = cells.map((cell, index) =>
        doc
          .font(bold ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(9)
          .heightOfString(clean(cell ?? '—'), { width: fractions[index] * usable - 6 }),
      );
      const height = Math.max(...heights) + 6;
      this.ensureSpace(height + 4);
      const y = doc.y;
      cells.forEach((cell, index) => {
        doc
          .font(bold ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(9)
          .fillColor(bold ? MUTED : TEXT)
          .text(clean(cell ?? '—'), columnX[index] + 3, y + 3, {
            width: fractions[index] * usable - 6,
          });
      });
      doc
        .moveTo(left, y + height)
        .lineTo(left + usable, y + height)
        .strokeColor('#E5E7EB')
        .lineWidth(0.5)
        .stroke();
      doc.x = left;
      doc.y = y + height;
    };

    drawRow(headers, true);
    if (rows.length === 0) {
      drawRow(['None recorded', ...headers.slice(1).map(() => '')], false);
    }
    for (const row of rows) drawRow(row, false);
    doc.moveDown(0.5);
    return this;
  }

  rule(): this {
    const { doc } = this;
    doc.moveDown(0.4);
    doc
      .moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.width - doc.page.margins.right, doc.y)
      .strokeColor(BRAND)
      .lineWidth(1)
      .stroke();
    doc.moveDown(0.4);
    return this;
  }

  footer(text: string): this {
    this.doc.moveDown(1.5).fillColor(MUTED).font('Helvetica-Oblique').fontSize(8).text(clean(text));
    return this;
  }

  /** Finishes the document and returns its bytes. */
  toBuffer(): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      this.doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      this.doc.on('end', () => resolve(Buffer.concat(chunks)));
      this.doc.on('error', reject);
      this.doc.end();
    });
  }

  private ensureSpace(height: number): void {
    const bottom = this.doc.page.height - this.doc.page.margins.bottom;
    if (this.doc.y + height > bottom) this.doc.addPage();
  }
}

/** Helvetica cannot draw emoji or Bengali; replace them so the PDF never shows garbage glyphs. */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[^\x00-\xFF–—‘’“”•…]/g, '').trim() || '-';
}
