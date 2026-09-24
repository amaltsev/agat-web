// Printed pages, as a PDF.
//
// `src/paper.js` hands over one page at a time and lets go of it; this takes
// each one, turns it into a compressed image, and keeps only that. A page of
// A4 at 360 dpi is 12.5 MB of ink and a few tens of KB once deflated, which is
// the difference between a hundred-page manual fitting in memory and not.
//
//   var pdf = new AGAT.Pdf({ dpi: 360 });
//   paper.onPage = function (i, page) { chain = chain.then(function () { return pdf.add(page); }); };
//   ...
//   chain.then(function () { var bytes = pdf.finish(); ... });
//
// `add` is a promise because the platform's deflate is a stream; pages must be
// added in order, one at a time. It takes the page's buffer over and writes
// grey into it, unless told to `keep` it — a page still being printed on,
// going into a document saved partway through a job.
//
// `finish` writes the file from the images and can be called again; `fork` is
// a second document holding the same pages so far, for the page still being
// printed to be added to without adding it to this one.
//
// ---- what it writes --------------------------------------------------------
//
// The smallest PDF that holds a picture per page. The catalog and the page
// list come first, the pages after them, and the cross-reference table at the
// end is what lets a reader find any of it.
//
//   1        the catalog
//   2        the page list
//   3+3k     page k, 4+3k its content stream, 5+3k its image
//
// The image is `/DeviceGray` at eight bits, drawn to fill the page: a dot
// matrix has no color, and eight bits carries the softened edge of a dot and
// the way two strikes in one place go darker. PDF takes image rows from the top
// down, which is the order the ink buffer is already in.
(function (AGAT) {
  'use strict';

  var PAPER = 250, INK = 220;   // what clean paper reads, and how far a dot darkens it

  // opts: dpi, and `title` for the document information.
  function Pdf(opts) {
    opts = opts || {};
    this.dpi = opts.dpi || 180;
    this.title = opts.title || '';
    this.images = [];           // a page apiece: { w, h, z }, z deflated grey
    this.pages = 0;
  }

  Pdf.prototype.fork = function () {
    var out = new Pdf({ dpi: this.dpi, title: this.title });
    out.images = this.images.slice();
    out.pages = this.pages;
    return out;
  };

  // A page, taken over from src/paper.js. Its ink becomes one deflated image.
  //
  // The ink is turned into grey where it lies rather than into a second buffer
  // beside it: the page belongs to this object once it has been handed over,
  // and at 360 dpi the copy that is not made is 12 MB. With `keep` the page is
  // somebody else's still, and the copy is made.
  Pdf.prototype.add = function (page, keep) {
    var self = this;
    var w = page.width, h = page.height, n = w * h, i;
    var ink = keep ? new Uint8Array(n) : page.ink, from = page.ink;
    for (i = 0; i < n; i++) ink[i] = PAPER - Math.round(from[i] * INK / 255);
    return AGAT.deflate(ink.subarray(0, n)).then(function (z) { self.image(w, h, z); });
  };

  // A page as its image already deflated: `w` by `h` of grey, `z` the stream.
  Pdf.prototype.image = function (w, h, z) {
    this.images.push({ w: w, h: h, z: z });
    this.pages = this.images.length;
  };

  // ---- the file -------------------------------------------------------------

  function Out() {
    this.parts = [];
    this.length = 0;
    this.offsets = [];          // object number -> where it starts
  }

  // Latin-1 out: a PDF is bytes, and everything written here is ASCII but for
  // the binary comment that marks the file as not text.
  Out.prototype.put = function (s) {
    var b, i;
    if (typeof s === 'string') {
      b = new Uint8Array(s.length);
      for (i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
    } else b = s;
    this.parts.push(b);
    this.length += b.length;
    return this;
  };

  Out.prototype.begin = function (n) {
    this.offsets[n] = this.length;
    return this.put(n + ' 0 obj\n');
  };

  Out.prototype.end = function () { return this.put('endobj\n'); };

  Out.prototype.bytes = function () {
    var out = new Uint8Array(this.length), at = 0, i;
    for (i = 0; i < this.parts.length; i++) {
      out.set(this.parts[i], at);
      at += this.parts[i].length;
    }
    return out;
  };

  // The whole file, from the pages added so far.
  Pdf.prototype.finish = function () {
    var o = new Out(), kids = [], k, n, start, i, off;
    var count = this.images.length;
    o.put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
    for (k = 0; k < count; k++) kids.push((3 + 3 * k) + ' 0 R');
    o.begin(1).put('<< /Type /Catalog /Pages 2 0 R >>\n').end();
    o.begin(2).put('<< /Type /Pages /Count ' + count +
                   ' /Kids [' + kids.join(' ') + '] >>\n').end();
    for (k = 0; k < count; k++) this.page(o, k);

    n = 3 + 3 * count;
    start = o.length;
    o.put('xref\n0 ' + n + '\n0000000000 65535 f \n');
    for (i = 1; i < n; i++) {
      off = o.offsets[i] || 0;
      o.put(('0000000000' + off).slice(-10) + ' 00000 n \n');
    }
    o.put('trailer\n<< /Size ' + n + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
    return o.bytes();
  };

  Pdf.prototype.page = function (o, k) {
    var im = this.images[k], w = im.w, h = im.h, z = im.z;
    var obj = 3 + 3 * k, content = obj + 1, image = obj + 2;
    // The sheet in points, a point being 1/72 inch.
    var pw = (w * 72 / this.dpi).toFixed(2), ph = (h * 72 / this.dpi).toFixed(2);
    var draw = 'q\n' + pw + ' 0 0 ' + ph + ' 0 0 cm\n/Im0 Do\nQ\n';

    o.begin(obj)
      .put('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pw + ' ' + ph + ']\n' +
           '   /Resources << /XObject << /Im0 ' + image + ' 0 R >> >>\n' +
           '   /Contents ' + content + ' 0 R >>\n')
      .end();
    o.begin(content)
      .put('<< /Length ' + draw.length + ' >>\nstream\n' + draw + 'endstream\n')
      .end();
    o.begin(image)
      .put('<< /Type /XObject /Subtype /Image /Width ' + w + ' /Height ' + h + '\n' +
           '   /ColorSpace /DeviceGray /BitsPerComponent 8\n' +
           '   /Filter /FlateDecode /Length ' + z.length + ' >>\nstream\n')
      .put(z)
      .put('\nendstream\n')
      .end();
  };

  AGAT.Pdf = Pdf;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
