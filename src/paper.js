// The paper, and the ink on it.
//
// `src/sm6337.js` says where each needle came down and stops there. This turns
// that stream into sheets: it owns where the paper's edges are, where one page
// ends and the next begins, and how big a dot is.
//
//   var paper = new AGAT.Paper({ size: 'A4', dpi: 180 });
//   printer.onStrike = function (needles, x, y) { paper.strike(needles, x, y); };
//   paper.page(0).ink        // a Uint8Array, 0 clean and 255 solid
//
// ---- why a buffer and not a list of dots -----------------------------------
//
// Ink accumulates. Two needles landing in the same place make a darker mark
// than one, which is how a real overstrike — АР2 G, or a backspace and retype —
// shows up at all, and how the double pass of quality print thickens a letter
// rather than drawing it twice. A list of dot coordinates handed to a renderer
// loses that unless the renderer adds them up, so they are added up here, once.
// It is also where a later pass can push a dot off its nominal spot or vary how
// hard it hits, which is what makes forty-year-old output look like itself.
//
// ---- the geometry ----------------------------------------------------------
//
// Everything is in inches underneath, because the mechanism is (see SM6337.md):
// a carriage step is 1/120", a paper step 1/240", and the nine needles are
// 1/72" apart. `dpi` scales all three at once, so a preview and an export
// differ in one number and in nothing else.
//
// A strike's `x` and `y` are absolute: x counts carriage steps from the left
// sensor, y counts paper steps from power-on and never goes back. That is
// already a continuous roll, which is why `size: 'roll'` is the simple case and
// sheets are the one that needs work.
//
// ---- where a page ends -----------------------------------------------------
//
// The printer keeps the form length at $746D as a flat count of paper steps, and
// a form feed advances to the next multiple of it. АР2 C n multiplies n by the
// line spacing *in force when the command arrives* and stores that, which is
// why changing the spacing afterwards does not move the form — РЭ §7.9.40 says
// so in as many words, and 66 lines at the default spacing measures 2640 steps,
// exactly 11".
//
// The power-on value is the ROM constant $0B64 at $024E: **2916 steps**, which
// in the firmware's own arithmetic of 240 steps to the inch is 12.15".
//
// `form` here defaults to the height of the sheet rather than to the printer's
// 2916, so that asking for A4 gives pages of A4 and not of something 0.46"
// taller. That is the same assumption as loading A4 into a real machine: it is
// right once the printer has been told, with АР2 C, what is in it. Pass `form`
// to say otherwise.
//
// Ink that falls past the bottom of the sheet is dropped rather than wrapped —
// on paper it would be on the platen.
//
// ---- handing pages over as they finish -------------------------------------
//
// A hundred-page manual is a hundred page buffers, and at A3 and 360 dpi that is
// 25 MB each. So when `onPage` is given, a page is handed to it and dropped as
// soon as the paper has gone far enough past that nothing can come back to it,
// and only `retain` of them are alive at once. Whoever takes the page owns it:
// compress it, draw it, throw it away.
//
// "Far enough" has to be a policy rather than a fact, because АР2 j n feeds the
// paper *backwards* — up to 255 × 0,118 mm at a time, which is 283 paper steps,
// and nothing stops a program sending it twice. Two pages of slack is far more
// than any real use of it (superscripts, a second pass over a line) and the
// alternative is keeping everything. A strike that does arrive for a page
// already handed over is counted in `jammed` and dropped, which is what a real
// machine would do to you for winding the platen back that far.
//
// With no `onPage`, nothing is released and every page stays for `pages()`.
(function (AGAT) {
  'use strict';

  // Sheets, in inches. A roll is as wide as A3 and has no end. Fanfold is the
  // wide continuous stationery, 14 7/8" by 11" between perforations, 66 lines
  // deep at the default spacing — the form АР2 C 66 asks for.
  var SHEETS = {
    A4: { w: 8.27, h: 11.69 },
    A3: { w: 11.69, h: 16.54 },
    fanfold: { w: 14.875, h: 11 },
    roll: { w: 11.69, h: 0 }
  };

  var STEPS_X = 120;        // carriage steps to the inch
  var STEPS_Y = 240;        // paper steps to the inch
  var NEEDLE = 72;          // the needles are this many to the inch
  var DOT = 0.0126;         // a dot across, in inches — 0,32 mm

  // A roll grows by this much at a time rather than a row at a time, so a long
  // job does not reallocate on every line.
  var GROW = 2000;

  // opts: size 'A4' | 'A3' | 'roll', dpi, form (paper steps to a page),
  //       left (the carriage step at the sheet's left edge),
  //       top (the paper step at the first sheet's top edge),
  //       dot (a dot across, in inches),
  //       onPage(i, page) to take finished pages, retain how many to keep.
  function Paper(opts) {
    opts = opts || {};
    var name = opts.size || 'A4';
    var sheet = SHEETS[name];
    if (!sheet) throw new Error('paper: no such size: ' + name);

    this.size = name;
    this.dpi = opts.dpi || 180;
    this.left = opts.left === undefined ? 0 : opts.left;
    this.top = opts.top === undefined ? 0 : opts.top;
    this.roll = !sheet.h;

    this.width = Math.round(sheet.w * this.dpi);
    this.height = this.roll ? 0 : Math.round(sheet.h * this.dpi);
    this.form = opts.form || (this.roll ? 0 : Math.round(sheet.h * STEPS_Y));

    this.radius = (opts.dot || DOT) * this.dpi / 2;
    this.sheets = [];         // index -> { ink, height }, only where ink landed
    this.onPage = opts.onPage || null;
    this.retain = opts.retain === undefined ? 2 : opts.retain;
    this.gone = -1;           // the last page handed over and let go of
    this.high = -1;           // the furthest page anything has landed on
    this.strikes = 0;
    this.dots = 0;
    this.lost = 0;            // needles that came down off the paper, on
                              // any side of it
    this.jammed = 0;          // ...and came down on a page already handed over
  }

  Paper.SHEETS = SHEETS;

  // The page a sheet index stands for, made on demand: a job that form-feeds
  // past ten pages and prints on the eleventh should not cost eleven buffers.
  Paper.prototype.page = function (i) {
    var p = this.sheets[i];
    if (p) return p;
    if (i <= this.gone) return null;
    p = { width: this.width, height: this.roll ? 0 : this.height, reach: 0,
          ink: this.roll ? new Uint8Array(0) : new Uint8Array(this.width * this.height) };
    this.sheets[i] = p;
    return p;
  };

  // How many pages have anything on them, counting from the first.
  Paper.prototype.count = function () { return this.sheets.length; };

  Paper.prototype.pages = function () {
    var out = [], i;
    for (i = 0; i < this.sheets.length; i++) out.push(this.page(i));
    return out;
  };

  // Hand over every page up to and including `upTo` that has not gone yet, in
  // order and blanks included — a form fed past is a blank sheet in the stack
  // and leaving a hole in the numbering would be worse than the buffer it costs.
  Paper.prototype.release = function (upTo) {
    var i, p;
    if (!this.onPage) return;
    for (i = this.gone + 1; i <= upTo; i++) {
      p = this.page(i);
      this.gone = i;
      this.sheets[i] = null;
      this.onPage(i, p);
    }
  };

  // No more ink is coming: hand over what is left. A roll is one page and only
  // reaches here.
  Paper.prototype.finish = function () {
    this.release(this.roll ? 0 : this.high);
  };

  // A roll has no height until the ink says so.
  Paper.prototype.growTo = function (p, rows) {
    var want, ink;
    if (rows <= p.height) return;
    want = Math.ceil((rows + GROW) / GROW) * GROW;
    ink = new Uint8Array(this.width * want);
    ink.set(p.ink, 0);
    p.ink = ink;
    p.height = want;
  };

  // One write to the needle register: `needles` is the nine-bit mask
  // src/sm6337.js hands over, bit 0 the top needle. `x` is in carriage steps
  // and may be fractional; `y` is in paper steps.
  //
  // Each needle is placed on its own, because at the foot of a page the lower
  // ones can be over the next sheet while the upper ones are still on this one.
  Paper.prototype.strike = function (needles, x, y) {
    var px = (x - this.left) * this.dpi / STEPS_X;
    var base = (y - this.top) * this.dpi / STEPS_Y;
    var formPx = this.roll ? 0 : this.form * this.dpi / STEPS_Y;
    var k, py, i, p, row;

    this.strikes++;
    for (k = 0; k < 9; k++) {
      if (!(needles & (1 << k))) continue;
      if (px < -this.radius || px >= this.width + this.radius) { this.lost++; continue; }
      py = base + k * this.dpi / NEEDLE;
      if (this.roll) {
        i = 0; row = py;
      } else {
        i = Math.floor(py / formPx);
        row = py - i * formPx;
        if (i < 0 || row >= this.height) { this.lost++; continue; }
      }
      if (i < 0) { this.lost++; continue; }
      if (i <= this.gone) { this.jammed++; continue; }
      if (i > this.high) this.high = i;
      p = this.page(i);
      if (this.roll) this.growTo(p, Math.ceil(row + this.radius + 2));
      this.dot(p, px, row);
    }
    if (!this.roll) this.release(this.high - this.retain);
  };

  // One dot, as a disc of radius `radius` with a soft edge: a pixel the disc
  // covers entirely takes the full weight, one it clips takes a share. Weights
  // add, so a second needle on the same spot darkens it, up to solid.
  Paper.prototype.dot = function (p, cx, cy, weight) {
    var r = this.radius, w = weight === undefined ? 217 : weight;
    var x0 = Math.floor(cx - r - 1), x1 = Math.ceil(cx + r + 1);
    var y0 = Math.floor(cy - r - 1), y1 = Math.ceil(cy + r + 1);
    var xx, yy, dx, dy, d, a, at, v;
    if (x1 < 0 || y1 < 0 || x0 >= p.width || y0 >= p.height) return;
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > p.width) x1 = p.width;
    if (y1 > p.height) y1 = p.height;
    for (yy = y0; yy < y1; yy++) {
      dy = yy - cy;
      for (xx = x0; xx < x1; xx++) {
        dx = xx - cx;
        d = Math.sqrt(dx * dx + dy * dy);
        a = d <= r - 0.5 ? 1 : (d >= r + 0.5 ? 0 : r + 0.5 - d);
        if (a <= 0) continue;
        at = yy * p.width + xx;
        v = p.ink[at] + a * w;
        p.ink[at] = v > 255 ? 255 : v;
      }
    }
    if (y1 > p.reach) p.reach = y1;
    this.dots++;
  };

  // How far down a page the ink reaches. A sheet is as tall as it is however
  // little is on it; a roll is only as long as what was printed, so this is the
  // height to draw it at.
  Paper.prototype.depth = function (i) {
    var p = this.sheets[i];
    if (!p) return 0;
    return this.roll ? p.reach : p.height;
  };

  // The ink's own extent on a page, in pixels, or null where nothing landed.
  // What a crop wants, and what says whether a margin guess was right.
  Paper.prototype.bounds = function (i) {
    var p = this.sheets[i], x, y, at;
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    if (!p) return null;
    for (y = 0; y < p.height; y++) {
      for (x = 0; x < p.width; x++) {
        at = y * p.width + x;
        if (!p.ink[at]) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    return x1 < x0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  };

  AGAT.Paper = Paper;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
