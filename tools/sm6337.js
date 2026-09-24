// A СМ6337 on the bench: the factory firmware on src/sm6337.js, fed over its
// ИРПР-М port, with what the head struck drawn into a PNG.
//
//   node tools/sm6337.js [options] [file]
//
//   file               bytes to send; with none, --text or --key is what happens
//   --text 'A\r\n'     bytes to send, with \r \n \e \xHH understood
//   --key ТЕСТ         hold a key through power-on (ПС ПФ ТЕСТ КР), which is how
//                      the self-tests are started
//   --idle N           how long the head, carriage and paper must stand still
//                      after the last byte before the job is over, or
//                      with BUSY up before the host gives up           (3)
//   --seconds N        the most it may run after the last byte, idle or not
//                                                                      (3600)
//   --out page.png     where to draw; one file a page, -1 -2 … when
//                      there is more than one                         (tmp/sm6337.png)
//   --paper A4|A3|roll what is in the machine                         (A4)
//   --dpi N            how finely to draw it                          (180)
//   --form N           paper steps to a page; the printer's own is 2916
//   --crop             trim each page to its ink, for a look at output
//                      rather than at a sheet
//   --pdf out.pdf      every page into one PDF instead of a PNG apiece; pages
//                      are compressed and let go of as they finish, so a long
//                      job costs its output and not its length
//   --wide             the A3 machine
//   --s5 HH --s6 HH    the DIP switches, as the firmware reads them
//   --flight N         microseconds from firing a needle to the paper, which
//                      displaces every dot in the direction of travel   (0)
//   --trace            every change of carriage direction, and the lamps
//   --ports            every port access but the timers' and the ВН59's
//
// The drawing is 360 dpi: a carriage step is 1/120", a paper step 1/240" — the
// firmware feeds 40 of them for the 4,23 mm line — and the needles are 1/72"
// apart with needle 1 at the top.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const H = require('./harness');

const ROOT = H.ROOT;
const args = process.argv.slice(2);
const opt = { idle: 3, seconds: 3600, out: path.join(ROOT, 'tmp', 'sm6337.png') };
let file = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--text') opt.text = args[++i];
  else if (a === '--key') opt.key = args[++i];
  else if (a === '--idle') opt.idle = +args[++i];
  else if (a === '--seconds') opt.seconds = +args[++i];
  else if (a === '--out') opt.out = args[++i];
  else if (a === '--wide') opt.wide = true;
  else if (a === '--s5') opt.s5 = parseInt(args[++i], 16);
  else if (a === '--s6') opt.s6 = parseInt(args[++i], 16);
  else if (a === '--flight') opt.flight = +args[++i];
  else if (a === '--paper') opt.paper = args[++i];
  else if (a === '--dpi') opt.dpi = +args[++i];
  else if (a === '--form') opt.form = +args[++i];
  else if (a === '--crop') opt.crop = true;
  else if (a === '--pdf') opt.pdf = args[++i];
  else if (a === '--trace') opt.trace = true;
  else if (a === '--ports') opt.ports = true;
  else file = a;
}

const ctx = H.loadModules();
H.loadRoms(ctx).then(main).catch((e) => { console.error(e); process.exit(1); });

function main(roms) {
const p = new ctx.AGAT.SM6337(roms, { wide: opt.wide, s5: opt.s5, s6: opt.s6, flight: opt.flight });
const HZ = ctx.AGAT.SM6337.HZ;
const ms = (t) => (t / HZ * 1000).toFixed(1).padStart(9) + ' ms';

let bytes = Buffer.alloc(0);
if (file) bytes = fs.readFileSync(file);
else if (opt.text) {
  bytes = Buffer.from(opt.text.replace(/\\x([0-9a-fA-F]{2})|\\([rne\\])/g, (m, h, c) =>
    h ? String.fromCharCode(parseInt(h, 16)) : { r: '\r', n: '\n', e: '\x1b', '\\': '\\' }[c]), 'latin1');
}

const dpi = opt.dpi || 180;
const pdf = opt.pdf ? new ctx.AGAT.Pdf({ dpi }) : null;
let chain = Promise.resolve(), peak = 0;
const paper = new ctx.AGAT.Paper({
  size: opt.paper || 'A4', dpi, form: opt.form,
  onPage: pdf ? (i, page) => { chain = chain.then(() => pdf.add(page)); } : null,
});
p.onStrike = (n, x, y) => {
  paper.strike(n, x, y);
  moved = p.cpu.cycles;
  const live = paper.sheets.filter(Boolean).length;
  if (live > peak) peak = live;
};
// When the mechanism last moved: a job is over when it has been still a while,
// which is not when the last byte went in — the buffer can hold up to 4K of
// work, minutes of it.
let moved = 0;
let dir = 0, lastX = p.x, moves = 0, feeds = 0;
p.onCarriage = (x, t) => {
  moved = t;
  const d = Math.sign(x - lastX);
  if (opt.trace && d !== dir) console.log(ms(t), ' carriage turns', d > 0 ? 'right' : 'left', 'at', lastX);
  dir = d; lastX = x; moves++;
};
p.onPaper = () => { feeds++; moved = p.cpu.cycles; };
p.onLamp = (name, lit) => { if (opt.trace) console.log(ms(p.cpu.cycles), ' lamp', name, lit ? 'on' : 'off'); };
if (opt.ports) {
  p.onPort = (rw, port, v, t) => {
    if ((port >= 0x50 && port < 0x60) || (port & 0xfe) === 0x78) return;
    console.log(ms(t), rw, '$' + port.toString(16), '$' + v.toString(16).padStart(2, '0'));
  };
}

// ---- run ------------------------------------------------------------------

if (opt.key) p.key(opt.key, true);
p.cpu.reset();
p.run(1.5);
if (opt.key) p.key(opt.key, false);

// The host: a byte whenever BUSY is low, looked at every 100 µs. BUSY stays up
// for as long as a full buffer takes to print, which for a long job is most of
// it, so the host only gives up on a printer that holds BUSY and does nothing.
let sent = 0, taken = p.cpu.cycles;
while (sent < bytes.length) {
  if (p.send(bytes[sent])) { sent++; taken = p.cpu.cycles; }
  else if (p.cpu.cycles - Math.max(taken, moved) > opt.idle * HZ) break;
  p.run(0.0001);
}
if (sent < bytes.length) {
  console.log('gave up with %d of %d bytes sent: BUSY stayed up with nothing moving for %d s',
              sent, bytes.length, opt.idle);
}
const until = p.cpu.cycles + opt.seconds * HZ;
while (p.cpu.cycles < until && (p.cpu.cycles - moved < opt.idle * HZ)) p.run(0.1);
if (p.cpu.cycles >= until) console.log('stopped after %d s still moving', opt.seconds);

console.log('%d bytes sent, %d strikes, %d carriage steps, %d paper steps, carriage at %d, paper at %d, %s s',
            sent, paper.strikes, moves, feeds, p.x, p.y, (p.cpu.cycles / HZ).toFixed(1));
if (p.pic.unsupported || p.d17.unsupported || p.d24.unsupported) {
  console.log('unsupported chip features touched: ВН59 %d, D17 %d, D24 %d',
              p.pic.unsupported, p.d17.unsupported, p.d24.unsupported);
}
if (!paper.strikes) process.exit(0);
if (paper.lost) console.log('%d needles came down off the paper', paper.lost);

// ---- draw -----------------------------------------------------------------

let TAB = null;
function crc32(buf) {
  if (!TAB) {
    TAB = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      TAB[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = TAB[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};

// Grey, one byte a pixel, straight out of the page: the buffer holds ink, the
// PNG wants light, so the one is the other subtracted from paper white.
function png(page, box) {
  const W = box.width, Hh = box.height;
  const raw = Buffer.alloc((W + 1) * Hh);
  for (let y = 0, o = 0; y < Hh; y++) {
    raw[o++] = 0;
    for (let x = 0; x < W; x++) {
      raw[o++] = 250 - Math.round(page.ink[(y + box.y) * page.width + x + box.x] * 220 / 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(Hh, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

if (pdf) {
  paper.finish();
  chain.then(() => {
    const bytes = pdf.finish();
    fs.mkdirSync(path.dirname(path.resolve(opt.pdf)), { recursive: true });
    fs.writeFileSync(opt.pdf, bytes);
    console.log('%s  %d pages at %d dpi, %d KB, never more than %d page%s in memory',
                opt.pdf, pdf.pages, dpi, Math.round(bytes.length / 1024),
                peak, peak === 1 ? '' : 's');
    if (paper.jammed) console.log('%d strikes came back to a page already written', paper.jammed);
  }).catch((e) => { console.error(e); process.exit(1); });
} else {

const pages = paper.pages();
const MARGIN = Math.round(paper.dpi / 9);
fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
pages.forEach((page, i) => {
  let box = { x: 0, y: 0, width: page.width, height: paper.depth(i) };
  if (opt.crop) {
    const b = paper.bounds(i);
    if (!b) return;
    box = { x: Math.max(0, b.x - MARGIN), y: Math.max(0, b.y - MARGIN),
            width: 0, height: 0 };
    box.width = Math.min(page.width - box.x, b.width + 2 * MARGIN);
    box.height = Math.min(paper.depth(i) - box.y, b.height + 2 * MARGIN);
  }
  const out = pages.length > 1
    ? opt.out.replace(/(\.[^.]+)?$/, '-' + (i + 1) + '$1') : opt.out;
  fs.writeFileSync(out, png(page, box));
  console.log('%s  %dx%d px at %d dpi%s', out, box.width, box.height, paper.dpi,
              opt.crop ? '  (cropped to the ink)' : '');
});
}
}
