// A СМ6337 on the bench: the factory firmware on src/sm6337.js, fed over its
// ИРПР-М port, with what the head struck drawn into a PNG.
//
//   node tools/sm6337.js [options] [file]
//
//   file               bytes to send; with none, --text or --key is what happens
//   --text 'A\r\n'     bytes to send, with \r \n \e \xHH understood
//   --key ТЕСТ         hold a key through power-on (ПС ПФ ТЕСТ КР), which is how
//                      the self-tests are started
//   --seconds N        how long to let it run after the last byte     (10)
//   --out page.png     where to draw                                  (tmp/sm6337.png)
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
const opt = { seconds: 10, out: path.join(ROOT, 'tmp', 'sm6337.png') };
let file = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--text') opt.text = args[++i];
  else if (a === '--key') opt.key = args[++i];
  else if (a === '--seconds') opt.seconds = +args[++i];
  else if (a === '--out') opt.out = args[++i];
  else if (a === '--wide') opt.wide = true;
  else if (a === '--s5') opt.s5 = parseInt(args[++i], 16);
  else if (a === '--s6') opt.s6 = parseInt(args[++i], 16);
  else if (a === '--flight') opt.flight = +args[++i];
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

const strikes = [];
p.onStrike = (n, x, y, t) => strikes.push([n, x, y, t]);
let dir = 0, lastX = p.x, moves = 0, feeds = 0;
p.onCarriage = (x, t) => {
  const d = Math.sign(x - lastX);
  if (opt.trace && d !== dir) console.log(ms(t), ' carriage turns', d > 0 ? 'right' : 'left', 'at', lastX);
  dir = d; lastX = x; moves++;
};
p.onPaper = () => { feeds++; };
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

// The host: a byte whenever BUSY is low, looked at every 100 µs.
let sent = 0;
const limit = p.cpu.cycles + 600 * HZ;
while (sent < bytes.length && p.cpu.cycles < limit) {
  if (p.send(bytes[sent])) sent++;
  p.run(0.0001);
}
if (sent < bytes.length) console.log('gave up with %d of %d bytes sent: BUSY never fell', sent, bytes.length);
p.run(opt.seconds);

console.log('%d bytes sent, %d strikes, %d carriage steps, %d paper steps, carriage at %d, paper at %d, %s s',
            sent, strikes.length, moves, feeds, p.x, p.y, (p.cpu.cycles / HZ).toFixed(1));
if (p.pic.unsupported || p.d17.unsupported || p.d24.unsupported) {
  console.log('unsupported chip features touched: ВН59 %d, D17 %d, D24 %d',
              p.pic.unsupported, p.d17.unsupported, p.d24.unsupported);
}
if (!strikes.length) process.exit(0);

// ---- draw -----------------------------------------------------------------

const PX = 3, PY = 360 / 240, PITCH = 5, R = 2.3, MARGIN = 40;
let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
for (const [, x, y] of strikes) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
const W = Math.ceil((x1 - x0) * PX) + 2 * MARGIN, Hh = Math.ceil((y1 - y0) * PY + 8 * PITCH) + 2 * MARGIN;
const ink = new Float32Array(W * Hh);
for (const [n, x, y] of strikes) {
  for (let k = 0; k < 9; k++) {
    if (!(n & (1 << k))) continue;
    const cx = MARGIN + (x - x0) * PX, cy = MARGIN + (y - y0) * PY + k * PITCH;
    for (let yy = Math.floor(cy - R - 1); yy <= cy + R + 1; yy++) {
      for (let xx = Math.floor(cx - R - 1); xx <= cx + R + 1; xx++) {
        const d = Math.hypot(xx - cx, yy - cy);
        const a = d <= R - 0.5 ? 1 : d >= R + 0.5 ? 0 : R + 0.5 - d;
        if (a > 0) ink[yy * W + xx] = Math.min(1, ink[yy * W + xx] + a * 0.85);
      }
    }
  }
}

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
const raw = Buffer.alloc((W + 1) * Hh);
for (let y = 0, o = 0; y < Hh; y++) {
  raw[o++] = 0;
  for (let x = 0; x < W; x++) raw[o++] = Math.round(250 - ink[y * W + x] * 220);
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(Hh, 4); ihdr[8] = 8; ihdr[9] = 0;
fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
fs.writeFileSync(opt.out, Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
]));
console.log('%s  %dx%d, carriage steps %s..%s, paper steps %d..%d', opt.out, W, Hh, x0.toFixed(2), x1.toFixed(2), y0, y1);
}
