/**
 * Jest stand-in for pdfkit. pdfkit 0.21 depends on ESM-only packages (fontkit) that Jest's
 * CommonJS runtime cannot load; Node itself loads them fine. PDF layout is not under test in the
 * HTTP suites: this chainable stub ends the stream with a minimal PDF so download routes respond.
 */
import { PassThrough } from 'node:stream';

class PDFDocumentStub extends PassThrough {
  page = { width: 595.28, height: 841.89, margins: { top: 50, bottom: 50, left: 50, right: 50 } };
  x = 50;
  y = 50;

  constructor(_options?: unknown) {
    super();
    return new Proxy(this, {
      get(target, property, receiver) {
        if (property in target) return Reflect.get(target, property, receiver) as unknown;
        return () => receiver as unknown;
      },
    });
  }

  override end(...args: unknown[]): this {
    this.write('%PDF-1.4\n%%EOF\n');
    return super.end(...(args as []));
  }
}

export default PDFDocumentStub;
module.exports = PDFDocumentStub;
module.exports.default = PDFDocumentStub;
