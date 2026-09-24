// The printer as it prints: two canvases over one printer cable.
//
//   var view = new AGAT.PaperView(headCanvas, sheetCanvas);
//   view.draw(cable);        // once an animation frame, while it is shown
//
// `cable` is src/sm6337.js's: `paper` for the ink, `printer` for where the
// head is, and `drain()` for what it struck since the last call.
//
// The sheet view is the paper at the width of its canvas. The head keeps its
// height and moves left and right, and the paper moves up past it as it
// feeds, so what has just been printed is above the head and the rest of the
// sheet below. The head view is the same paper magnified around the needles:
// the head stays in the middle and the paper moves under it both ways.
//
// ---- what is drawn from what ----------------------------------------------
//
// Both views draw from one canvas a page, at the sheet's own resolution, made
// from the page's ink the first time it comes into view and then kept up to
// date a band of rows at a time — the rows the strikes since the last frame
// can have reached. Only the pages in view are kept. A page that has gone to
// the PDF has no ink left to draw, and shows as clean paper; with the paper
// keeping two pages behind the head, that is further up than the view goes.
//
// Everything is placed in one continuous coordinate down the paper, in pixels
// at the paper's dpi: page i starts at i × the form length, which is where
// src/paper.js puts it.
(function (AGAT) {
  'use strict';

  var STEPS_X = 120, STEPS_Y = 240, NEEDLE = 72;
  var PAPER = 250, INK = 220;             // as src/pdf.js has them
  var PLATEN = '#34373d', SHEET = 'rgb(250,250,250)';
  var HEAD_AT = 0.62;                     // the head line, down the head view
  var SHEET_HEAD_AT = 0.82;               // ...and down the sheet view, where
                                          // what matters is what is above it
  var HEAD_SPAN = 0.9;                    // inches of paper across the head view
  var HEAD_BODY = 'rgba(79,140,255,0.22)', HEAD_EDGE = 'rgba(79,140,255,0.8)';
  var NEEDLE_HIT = '#e0483c', NEEDLE_REST = 'rgba(60,64,72,0.55)';

  function PaperView(head, sheet) {
    this.head = head;
    this.sheet = sheet;
    this.paper = null;          // the paper the cached pages were drawn from
    this.pages = {};            // page index -> its canvas
    this.hit = 0;               // needles struck since the last frame
    this.last = '';             // what the last frame was drawn from
  }

  // A canvas's backing store at its size on the screen, device pixels and all.
  function fit(c) {
    var r = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    var w = Math.max(1, Math.round(c.clientWidth * r));
    var h = Math.max(1, Math.round(c.clientHeight * r));
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
  }

  function stride(paper) {
    return paper.roll ? Infinity : paper.form * paper.dpi / STEPS_Y;
  }

  function pageAt(paper, py) {
    return paper.roll ? 0 : Math.floor(py / stride(paper));
  }

  // Rows r0 to r1 of a page's ink, into its canvas.
  function paint(c, page, r0, r1) {
    var w = page.width, n, img, d, i, o, g;
    r0 = Math.max(0, Math.floor(r0));
    r1 = Math.min(page.height, Math.ceil(r1));
    if (r1 <= r0) return;
    n = (r1 - r0) * w;
    img = c.getContext('2d').createImageData(w, r1 - r0);
    d = img.data;
    for (i = 0, o = r0 * w; i < n; i++, o++) {
      g = PAPER - Math.round(page.ink[o] * INK / 255);
      d[i * 4] = g; d[i * 4 + 1] = g; d[i * 4 + 2] = g; d[i * 4 + 3] = 255;
    }
    c.getContext('2d').putImageData(img, 0, r0);
  }

  PaperView.prototype.canvas = function (i, page) {
    var c = this.pages[i];
    if (c && c.height === page.height) return c;
    c = document.createElement('canvas');
    c.width = page.width;
    c.height = page.height;
    paint(c, page, 0, page.height);
    this.pages[i] = c;
    return c;
  };

  PaperView.prototype.draw = function (cable) {
    var paper = cable.paper, p = cable.printer, got = cable.drain();
    var s = got.strikes, dpi = paper.dpi, i, k, py, lo = Infinity, hi = -Infinity;
    var reach = 8 * dpi / NEEDLE + paper.radius + 2;
    var headY = (p.y - paper.top) * dpi / STEPS_Y;       // needle 1's row
    var headX = p.x * dpi / STEPS_X;
    var mid = headY + 4 * dpi / NEEDLE;
    var key, first, last, keep = {}, page, c, band;

    fit(this.head);
    fit(this.sheet);
    if (paper !== this.paper || got.all) { this.pages = {}; this.paper = paper; }

    this.hit = 0;
    for (i = 0; i < s.length; i += 3) {
      this.hit |= s[i];
      py = (s[i + 2] - paper.top) * dpi / STEPS_Y;
      if (py - paper.radius - 2 < lo) lo = py - paper.radius - 2;
      if (py + reach > hi) hi = py + reach;
    }

    key = [paper.strikes, p.x, p.y, this.sheet.width, this.sheet.height,
           this.head.width, this.head.height, this.hit].join();
    if (key === this.last && !got.all) return;
    this.last = key;

    // The pages the sheet view shows, which covers the head view's too.
    var scale = this.sheet.width / paper.width;
    var top = mid - SHEET_HEAD_AT * this.sheet.height / scale;
    var bottom = top + this.sheet.height / scale;
    first = Math.max(0, pageAt(paper, top));
    last = pageAt(paper, bottom);
    for (i = first; i <= last; i++) {
      page = paper.sheets[i];
      if (!page) continue;
      c = this.pages[i];
      if (c && c.height === page.height && lo < hi) {
        band = paper.roll ? 0 : i * stride(paper);
        paint(c, page, lo - band, hi - band);
      }
      keep[i] = this.canvas(i, page);
    }
    this.pages = keep;

    this.view(this.sheet, scale, 0, top, first, last, true);
    k = this.head.width / (HEAD_SPAN * dpi);
    this.view(this.head, k, headX - this.head.width / 2 / k,
              mid - HEAD_AT * this.head.height / k, first, last, false);
    this.needles(this.head, k, headX, headY, headX - this.head.width / 2 / k,
                 mid - HEAD_AT * this.head.height / k);
    this.carriage(this.sheet, scale, headX, headY, top);
  };

  // The paper in view: `k` device pixels to a paper pixel, the view's corner
  // at paper pixel (x0, y0).
  PaperView.prototype.view = function (c, k, x0, y0, first, last, smooth) {
    var g = c.getContext('2d'), paper = this.paper, i, at, h;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = PLATEN;
    g.fillRect(0, 0, c.width, c.height);
    g.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
    g.imageSmoothingEnabled = smooth;
    for (i = first; i <= last; i++) {
      at = paper.roll ? 0 : i * stride(paper);
      h = paper.roll ? (this.pages[i] ? this.pages[i].height : 0) : paper.height;
      if (paper.roll && y0 + c.height / k > h) h = y0 + c.height / k;
      g.fillStyle = SHEET;
      g.fillRect(0, at, paper.width, h);
      if (this.pages[i]) g.drawImage(this.pages[i], 0, at);
      // Where one sheet ends and the next begins.
      if (!paper.roll && i > 0) {
        g.fillStyle = PLATEN;
        g.fillRect(0, at - 0.5 / k, paper.width, 1 / k);
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
  };

  // The head in the sheet view: a box over the nine needles, where they are.
  PaperView.prototype.carriage = function (c, k, hx, hy, top) {
    var g = c.getContext('2d'), dpi = this.paper.dpi;
    var w = Math.max(6, 0.12 * dpi * k), h = (8 / NEEDLE + 0.06) * dpi * k;
    var x = hx * k - w / 2, y = (hy - 0.03 * dpi - top) * k;
    g.fillStyle = HEAD_BODY;
    g.fillRect(x, y, w, h);
    g.strokeStyle = HEAD_EDGE;
    g.lineWidth = Math.max(1, k);
    g.strokeRect(x, y, w, h);
  };

  // The head in the magnified view: nine needles in a column, red for the
  // ones that struck since the last frame.
  PaperView.prototype.needles = function (c, k, hx, hy, x0, y0) {
    var g = c.getContext('2d'), dpi = this.paper.dpi, n, cx, cy;
    var r = this.paper.radius * k, pitch = dpi / NEEDLE * k;
    cx = (hx - x0) * k;
    cy = (hy - y0) * k;
    g.fillStyle = HEAD_BODY;
    g.strokeStyle = HEAD_EDGE;
    g.lineWidth = 1;
    g.fillRect(cx - pitch * 0.9, cy - pitch * 0.9, pitch * 1.8, pitch * 9.8);
    g.strokeRect(cx - pitch * 0.9, cy - pitch * 0.9, pitch * 1.8, pitch * 9.8);
    for (n = 0; n < 9; n++) {
      g.beginPath();
      g.arc(cx, cy + n * pitch, Math.max(2, r), 0, 2 * Math.PI);
      if (this.hit & (1 << n)) {
        g.fillStyle = NEEDLE_HIT;
        g.fill();
      } else {
        g.strokeStyle = NEEDLE_REST;
        g.stroke();
      }
    }
  };

  AGAT.PaperView = PaperView;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
