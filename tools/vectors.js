// Pure-function tests: no machine, no disk, no timing. Runs in well under a
// second and catches the transcription slips that are otherwise invisible until
// you are staring at a wrong screen.
//
//   node tools/vectors.js
const fs = require('fs');
const path = require('path');
const H = require('./harness');

const ctx = H.loadModules();
const A = ctx.AGAT;

// An image off disk, sniffed. `H.sniffFile` is a promise because a container's
// payload may need inflating first; the files here are images, and the sniffer
// answers for one straight away.
const sniffImage = (p) =>
  A.sniff(new ctx.Uint8Array(fs.readFileSync(p)), path.basename(p));

// gcr140's output over the bundled example, whose chain of trust runs back to
// the encoder being verified byte-for-byte against a compiled dsk2nib. The
// digest is over an input file, so replacing that example replaces this: the
// way to re-pin it honestly is to check that the unchanged encoder still
// reproduces the previous digest from the previous disk, then take a new one.
const GCR_GOLDEN =
  '26487731d1f153c6608477aae54fe519586fcbdf78fa7b13435f1622440295db';
let pass = 0, fail = 0;
const hex = (v) => '$' + v.toString(16).toUpperCase();
function eq(what, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; return; }
  fail++;
  console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
}

// --- Agat-7 banking ---------------------------------------------------------
// baseram.c:475-502. 128K: bit 3 picks the table pair, bits 2..0 index it.
{
  const K = 0x4000;
  const m = new A.Mem7(0x20000);
  eq('mem7 reset map', [m.map[0], m.map[1], m.map[2]], [0, K, 2 * K]);

  const NO = [2, 3, 6, 7, 2, 3, 4, 5];
  for (let s = 0; s < 8; s++) {
    m.setState(s);
    eq('mem7 128K state ' + s, [m.map[0], m.map[1], m.map[2]],
       [0, 1 * K, NO[s] * K]);
  }
  const NO1 = [1, 1, 4, 5, 1, 1, 4, 5], NO2 = [2, 3, 6, 7, 2, 3, 6, 7];
  for (let s = 0; s < 8; s++) {
    m.setState(8 | s);
    eq('mem7 128K state ' + (8 | s), [m.map[0], m.map[1], m.map[2]],
       [0, NO1[s] * K, NO2[s] * K]);
  }

  const m64 = new A.Mem7(0x10000);
  m64.setState(0); eq('mem7 64K state 0', m64.map[2], 2 * K);
  m64.setState(1); eq('mem7 64K state 1', m64.map[2], 3 * K);
  m64.setState(9); eq('mem7 64K state 9 (bit0 only)', m64.map[2], 3 * K);

  // 32K: $8000-$BFFF is not there at all.
  const m32 = new A.Mem7(0x8000);
  eq('mem7 32K $8000 open bus', m32.phys(0x8000), -1);
  eq('mem7 32K $7FFF present', m32.phys(0x7fff), 0x7fff);
  eq('mem7 phys is window-relative', new A.Mem7(0x20000).phys(0x4123), 0x4123);
}

// --- Agat-7 ОЗУ expansion ---------------------------------------------------
// xram7.c. The register is the slot's whole page and only seven bits of the
// address reach it, so $C480 is another name for $C400.
{
  const x = new A.Xram7();
  eq('xram 32K by default', x.size, 0x8000);
  eq('xram starts deselected', [x.selected(), x.readReg()], [false, 0]);

  x.writeReg(0xc408);
  eq('xram bit 3 selects it', [x.selected(), x.readReg()], [true, 8]);
  x.writeReg(0xc488);
  eq('xram register ignores address bit 7', x.readReg(), 8);
  x.writeReg(0xc4ff);
  eq('xram register keeps seven bits', x.readReg(), 0x7f);

  // Bank 0 is $0000, bank 1 is $4000, and with 32K fitted bank 2 wraps back
  // onto bank 0 — the 3-bit field reaches 128K, the card does not.
  const off = (state, a) => { x.state = state; return x.offset(a); };
  eq('xram bank 0 @ $8000', off(0x08, 0x8000), 0);
  eq('xram bank 0 @ $BFFF', off(0x08, 0xbfff), 0x3fff);
  eq('xram bank 1 @ $8000', off(0x09, 0x8000), 0x4000);
  eq('xram bank 2 wraps at 32K', off(0x0a, 0x8000), 0);
  const big = new A.Xram7({ size: 0x20000 });
  big.state = 0x0a;
  eq('xram bank 2 is its own at 128K', big.offset(0x8000), 0x8000);

  // Write protect answers reads and drops stores (xram7.c:44-49).
  const w = new A.Xram7();
  w.writeReg(0xc408);
  w.write(0x8000, 0x5a);
  eq('xram writes land', w.read(0x8000), 0x5a);
  w.writeReg(0xc418);                       // bit 4: protected
  w.write(0x8000, 0xff);
  eq('xram write protect drops stores', w.read(0x8000), 0x5a);
  eq('xram write protect still reads', w.writeProtected(), true);

  // Reset deselects and goes back to bank 0; the chips keep what is in them.
  w.reset();
  eq('xram reset deselects', [w.selected(), w.state], [false, 0]);
  eq('xram reset keeps contents', w.ram[0], 0x5a);
}

// --- what the App builds from a profile -------------------------------------
// The page's own wiring, without a page: App resolves the profile in its
// constructor, so a stub canvas is enough to check that the machine it would
// build is the machine that was asked for. Nothing here runs a frame.
{
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ createImageData: () => ({ data: [] }), putImageData: () => {} }),
  };
  const mk = (opts) => new A.App(Object.assign({ canvas }, opts));
  const cards = (app) => Object.keys(app.slots).map((n) => n + ':' + app.slots[n].card);

  const stock = mk({ model: 7 });
  eq('App stock Agat-7 base RAM', stock.ramSize, 0x10000);
  eq('App stock Agat-7 slots', cards(stock),
     ['2:psrom', '3:fdd140', '4:xram', '5:fdd840']);
  eq('App stock Agat-7 writes no slot diff', stock.slotDiff(), null);
  eq('App finds its drives', [stock.slotFor('nib140'), stock.slotFor('dsk840')], [3, 5]);

  const nine = mk({ model: 9, ramSize: 0x8000 });
  eq('App Agat-9 ignores a RAM size', nine.ramSize, 0x20000);
  eq('App Agat-9 slots', cards(nine), ['2:xram9', '5:fdd840', '6:fdd140']);

  // The App is asked for cards rather than for slots — see Machine.cardsOf —
  // and works the slot numbers out for the model it is building.
  const big = mk({ model: 7,
                   cards: { xram: { card: 'xram', ram: 0x20000 }, psrom: null } });
  eq('App override reaches the slots',
     [big.slots[4].ram, big.slots[2]], [0x20000, undefined]);
  eq('App slotDiff reports it in kilobytes',
     big.slotDiff(), { 2: null, 4: { card: 'xram', ram: 128 } });

  // A mouse is never stock, so it is a slot override and comes back out of
  // slotDiff() as one — which is what puts it in a saved container.
  const mouse = mk({ model: 9, cards: { mouse: { card: 'mouse-nippel' } } });
  eq('App fits a mouse where it was asked for',
     cards(mouse), ['2:xram9', '4:mouse-nippel', '5:fdd840', '6:fdd140']);
  eq('App mouse survives the round trip',
     mouse.slotDiff(), { 4: { card: 'mouse-nippel' } });

  // The same mouse on the other card is a card of its own in the slot map,
  // because which card it is decides which programs will look at it.
  const marsRom = mk({ model: 9, cards: { mouse: { card: 'mouse-mars-rom' } } });
  eq('App fits a «Марсианка» on a card with the ROM',
     cards(marsRom), ['2:xram9', '4:mouse-mars-rom', '5:fdd840', '6:fdd140']);

  // A machine has one card of a class, so a container that names a slot for one
  // the profile already fits moves that card rather than standing a second one
  // beside it. examples/ikp9.agc puts the 840K controller in slot 6, which is
  // what its disk copying addresses; the stock one at slot 5 goes with it, or
  // whatever asks which slot holds the controller is answered 5 and the disk
  // goes into a drive the program is not driving.
  const moved = mk({ model: 9, cards: { fdd840: { card: 'fdd840', slot: 6 } } });
  eq('App moves a controller rather than doubling it',
     cards(moved), ['2:xram9', '6:fdd840']);
  eq('App puts an 840K disk in the controller the container moved',
     moved.slotFor('dsk840'), 6);

  // What Save AGC calls its file. The clock is passed in, so the stamp is a
  // fact rather than whatever second the test ran in.
  const at = new Date(2026, 7, 25, 14, 30, 12);   // months are 0-based
  const named = (name, disks) => {
    const app = mk({ model: 7 });
    app.fromAgc = name;
    app.disks = disks || [];
    return app.agcName(at);
  };

  eq('agcName has nothing to save', named('', null), '');
  eq('agcName stamps a re-saved container',
     named('game.agc'), 'game-20260825-143012.agc');
  // Twice over the same file has to give the same shape, not a longer one.
  eq('agcName replaces its own stamp rather than adding one',
     named('game-20240101-000000.agc'), 'game-20260825-143012.agc');
  // A stamp is ours only in that exact shape; anything else is part of a name
  // somebody chose and stays.
  eq('agcName leaves a date that is not one of ours',
     named('game-1989.agc'), 'game-1989-20260825-143012.agc');
  // Android's downloads append `.json` to a container, and the stamp is behind
  // it: both extensions come off before a fresh one goes on.
  eq('agcName strips an appended .json before the stamp',
     named('game-20240101-000000.agc.json'), 'game-20260825-143012.agc');
  // A first save off a bare image is not a re-save: no stamp, and the
  // extension is swapped as before.
  eq('agcName leaves a bare image unstamped',
     named('', [{ name: 'game.dsk' }]), 'game.agc');
}

// --- the mice ---------------------------------------------------------------
// nippelmouse.c and mouse9.c. Both are relative: what a program can read is how
// far the mouse has moved, never where it is.
{
  // Ниппель: two 7-bit counters, read as nibbles, with a button in bit 3 of
  // each high one. This is MouseGraf 4.4's probe at $84F4, in order.
  const n = new A.MouseNippel();
  const rd = (r) => n.read(r);
  n.write(0xc);
  eq('nippel clears both counters', [rd(8), rd(9), rd(0xa), rd(0xb)], [0, 0, 0, 0]);
  n.write(0x8);
  eq('nippel presets both to $22', [rd(8), rd(9), rd(0xa), rd(0xb)], [2, 2, 2, 2]);

  n.write(0xc);
  n.move(5, 0);
  eq('nippel counts X up as the pointer goes right', [rd(8), rd(9)], [5, 0]);
  n.move(0, 3);
  eq('nippel counts Y down as the pointer goes down', [rd(0xa), rd(0xb)], [0x0d, 7]);
  n.move(0, -3);
  eq('nippel Y comes back', [rd(0xa), rd(0xb)], [0, 0]);

  // The counter is seven bits and wraps; a program that reads slower than the
  // mouse moves cannot tell 130 counts from 2, which is the hardware's own
  // limit and not something to paper over.
  n.write(0xc);
  n.move(130, 0);
  eq('nippel X wraps at seven bits', [rd(8), rd(9)], [2, 0]);

  // The sub-count remainder lives outside the counter, so clearing does not
  // throw it away: ten moves of a third of a count are three counts, whenever
  // the program happens to look.
  n.reset();
  for (let i = 0; i < 10; i++) n.move(0.5, 0);
  eq('nippel accumulates sub-count movement', rd(8), 5);
  n.reset();
  n.move(0.5, 0);
  n.write(0xc);                       // the program has read it and zeroed it
  n.move(0.5, 0);
  eq('nippel keeps the fraction across a clear', rd(8), 1);

  n.btn = 1;
  eq('nippel button A is bit 3 of the Y high nibble', [rd(0xb) & 8, rd(9) & 8], [8, 0]);
  n.btn = 2;
  eq('nippel button B is bit 3 of the X high nibble', [rd(0xb) & 8, rd(9) & 8], [0, 8]);
  n.btn = 0;
  eq('nippel decodes nothing else in the page', n.read(0), 0xff);

  // «Марсианка»: four direction lines in the bottom of port C, active low, one
  // pulse per step. The bit-to-direction mapping is MouseGraf 1.6's own table
  // at $6317, read out of the running program: bit 3 x+1, bit 2 x-1, bit 1
  // y-1, bit 0 y+1, against a value the driver inverts before it looks.
  const P = 256;                       // STEP_CYCLES in src/mouse.js
  const mars = new A.MouseMars();
  const lines = (t) => (~mars.read(2, t)) & 0x0f;
  const res = (m, t) => { m.write(0, 0x80); m.write(0, 0x00); return t; };
  eq('mars idles with no line asserted', lines(0), 0);
  mars.move(1, 0);                     // one step, with nothing queued behind it
  eq('mars asserts x+ for a step right', lines(P), 8);
  // Long enough to outlive any decode window — 14 cycles in MouseGraf 1.6, 102
  // in Klondike, which goes through its button handler first — and no longer
  // than a step, so a program that never clears is not left holding one.
  eq('mars holds the line across a decode window', lines(P + 102), 8);
  eq('mars lets go of it by itself after a step', lines(2 * P), 0);
  mars.reset();
  mars.move(1, 0);
  eq('mars asserts again', lines(3 * P), 8);
  res(mars);
  eq('mars RES takes it down early', lines(3 * P + 10), 0);

  // And the next step no sooner than a step interval after the last, which is
  // the ball rolling rather than anything the driver did.
  mars.reset();
  mars.move(2, 0);
  eq('mars asserts the first step at once', lines(1000), 8);
  res(mars);
  eq('mars sends nothing until the interval is up', lines(1000 + P - 1), 0);
  eq('mars sends the next step when it is', lines(1000 + P), 8);
  res(mars);
  eq('mars has nothing left to send', lines(1000 + 2 * P), 0);
  mars.move(-1, 1);
  eq('mars sends both axes in one state', lines(1000 + 3 * P), 4 | 1);
  res(mars);
  mars.move(0, -1);
  eq('mars sends y- upward', lines(1000 + 4 * P), 2);

  // The two buttons sit where the ММ-8031's do, and the driver reads them
  // through the same inversion.
  mars.btn = 1;
  eq('mars button A is bit 7, active low', mars.read(2, 1000 + 4 * P + 10) & 0xc0, 0x40);
  mars.btn = 2;
  eq('mars button B is bit 6', mars.read(2, 1000 + 4 * P + 20) & 0xc0, 0x80);
  mars.btn = 0;

  // RES is bit 7 of port A and not port A: the ММ-8031 shares these registers
  // and picks an axis with the same write, so a card that cleared on any of
  // them would be answering the wrong mouse.
  const held = new A.MouseMars();
  held.move(1, 0);
  eq('mars asserts a step', (~held.read(2, 1000)) & 0x0f, 8);
  held.write(0, 0x7f);
  eq('mars keeps it through a port A write without bit 7',
     (~held.read(2, 1010)) & 0x0f, 8);
  held.write(1, 0xff);
  eq('mars keeps it through a port B write', (~held.read(2, 1020)) & 0x0f, 8);
  held.write(0, 0x80);
  eq('mars RES takes it down at once', (~held.read(2, 1030)) & 0x0f, 0);

  // The card under either mouse, which is what a program reads before it will
  // look at the ports at all: with the printer card's ROM page fitted port B
  // answers $FF until something writes it, and on a bare card $00.
  const bare = new A.MouseMars(null);
  const carded = new A.MouseMars(new Uint8Array([0x18, 0x90]));
  eq('mars on a bare card has no page and $00 at port B',
     [bare.rom, bare.read(1)], [null, 0x00]);
  eq('mars on a card with the ROM has $FF at port B', carded.read(1), 0xff);
  carded.write(1, 0x12);
  eq('port B is a latch once it has been written', carded.read(1), 0x12);
  carded.reset();
  eq('and comes back to what the card answers', carded.read(1), 0xff);

  // ММ-8031: port C, read after a write to port A that says which axis and
  // latches it. A standing mouse reads $20 in the delta field, which is what
  // MouseGraf 4.4 tests for at $84D4.
  const p = new A.MouseMM8031();
  const latch = (axis) => { p.write(0, axis ? 0x80 : 0); return p.read(2); };
  eq('mm8031 idle X reads as no motion', latch(0) & 0x3c, 0x20);
  eq('mm8031 idle Y reads as no motion', latch(1) & 0x3c, 0x20);
  eq('mm8031 idle has both buttons up', latch(0) & 0xc0, 0xc0);

  // The scale is companded, so the reading is an index into the table rather
  // than a count: six counts is index 3, and the three that the index cannot
  // express stay behind for the next read.
  p.move(6, 0);
  eq('mm8031 reports six counts as index 3', (latch(0) >> 2) & 15, 8 + 3);
  eq('mm8031 has nothing left to report', (latch(0) >> 2) & 15, 8);
  p.move(-1, 0);
  eq('mm8031 reports a step back as index -1', (latch(0) >> 2) & 15, (8 - 1) & 15);

  // Index 4 is as far as it goes in one read — 15 counts — however far the
  // mouse has actually moved.
  p.move(400, 0);
  eq('mm8031 clamps a long sweep to index 4', (latch(0) >> 2) & 15, 8 + 4);

  p.reset();
  p.move(0, 6);
  eq('mm8031 reports Y inverted', (latch(1) >> 2) & 15, (8 - 3) & 15);

  p.btn = 1;
  eq('mm8031 buttons are active low, A in bit 7', p.read(2) & 0xc0, 0x40);
  p.btn = 2;
  eq('mm8031 button B is bit 6', p.read(2) & 0xc0, 0x80);
  p.btn = 0;
  p.write(1, 0x87);
  eq('mm8031 port B reads back its latch', p.read(1), 0x87);
}

// --- the printer card -------------------------------------------------------
// Фг3.089.174: three registers, a 2K ROM behind two flip-flops, and a cable.
// `check.js printer` is the factory's test of the whole; these are the parts.
{
  const rom = new Uint8Array(0x800);
  for (let i = 0; i < rom.length; i++) rom[i] = (i >> 3) & 0xff;
  rom[0x700] = 0x18;
  const card = new A.Printer({ rom: rom });

  // The window: $C0n3 and a read of the $Cn00 page, in either order, and
  // nothing less.
  eq('the window is closed at power-on', card.readExp(0xc800), -1);
  card.write(3, 0x89, 0);
  eq('...and after $C0n3 alone', card.readExp(0xc800), -1);
  eq('the $Cn00 page is the ROM\'s last', card.readReg(0xc300), 0x18);
  eq('both open it, on the whole ROM', [card.readExp(0xc800), card.readExp(0xc808)],
     [0, 1]);
  // $CFxx lets go, a store as well as a read, and the byte is still answered
  // on the way out.
  eq('$CFFF is answered', card.readExp(0xcfff), rom[0x7ff]);
  eq('...and closes the window', card.readExp(0xc808), -1);
  card.readReg(0xc340);
  eq('a page read alone opens it again', card.readExp(0xc808), 1);
  card.writeExp(0xcf00);
  eq('a store to $CFxx closes it too', card.readExp(0xc808), -1);
  card.readReg(0xc340);
  card.reset(0);
  eq('RESET closes it', card.readExp(0xc808), -1);
  card.readReg(0xc340);
  eq('...by the other flip-flop: the page does not bring it back', card.readExp(0xc808), -1);
  card.write(3, 0, 0);
  eq('...and $C0n3 does', card.readExp(0xc808), 1);

  const bare = new A.Printer({});
  bare.write(3, 0x89, 0);
  eq('a card with no ROM has an empty page and no window',
     [bare.readReg(0xc300), bare.readExp(0xc800)], [0xff, -1]);

  // The registers: two write-only latches that float when read, and the pins.
  eq('the latches float', [card.read(0, 0), card.read(1, 0), card.read(3, 0)],
     [0xff, 0xff, 0xff]);

  // The status pins of the capture cable. BUSY is up while the strobe is held
  // low — which is where RESET leaves it — and for `busy` cycles after a byte.
  const slow = new A.Printer({ rom: rom, jumpers: 0x04, busy: 100 });
  eq('BUSY with the strobe low, over the jumpers', slow.read(2, 0), 0x84);
  slow.write(1, 0xc3, 10);
  eq('ready once the strobe is up', slow.read(2, 11), 0x04);
  slow.write(0, 0x41, 20);
  slow.write(1, 0x4b, 30);
  slow.write(1, 0xc3, 40);
  eq('BUSY after a byte', [slow.read(2, 129), slow.read(2, 130)], [0x84, 0x04]);
  const upside = new A.Printer({ jumpers: 0x44 });
  upside.write(1, 0xc3, 0);
  eq('jumper bit 6 turns BUSY over', upside.read(2, 1), 0xc4);
  const off = new A.Printer({ ready: false });
  off.write(1, 0xc3, 0);
  eq('a printer that is off is BUSY and nothing else', off.read(2, 1e9), 0x84);

  // The capture: line changes stamped with the cycles between them.
  slow.write(1, 0xc3, 50);              // moves no line
  const cap = slow.capture();
  eq('a capture is what moved, and when',
     cap.events, [[10, 'c', 0xc3], [10, 'd', 0x41], [10, 'c', 0x4b], [10, 'c', 0xc3]]);
  eq('...under a header that says what the cable was',
     [cap.version, cap.card, cap.jumpers, cap.busy, cap.ready, cap.latches, cap.hz],
     [1, 'printer', 0x04, 100, true, [0, 0], A.CPU_HZ]);
  eq('the bytes are taken on the strobe falling', Array.from(A.Printer.bytes(cap)), [0x41]);

  // INIT held is a printer in reset, and RESET drops the strobe and INIT
  // together: neither is a byte.
  const c = new A.Printer.Capture({});
  c.control(0xc3, 0); c.data(0x55, 1);
  c.control(0x87, 2); c.control(0xc3, 3);         // the ROM's INIT pulse
  c.reset(4); c.reset(5);
  c.control(0x87, 6); c.control(0xc3, 7);
  eq('INIT and RESET send nothing', Array.from(A.Printer.bytes(c.capture())), []);
  eq('a second RESET moves no line', c.capture().events.filter((e) => e[1] === 'r').length, 1);

  // A capture begun in the middle of a session starts from where the latches
  // stood, or its first byte would be an edge from nowhere.
  c.clear();
  c.data(0x42, 100); c.control(0x4b, 110); c.control(0xc3, 120);
  eq('a cleared capture starts from the latches as they stood',
     [c.capture().latches, c.capture().events[0], Array.from(A.Printer.bytes(c.capture()))],
     [[0x55, 0xc3], [0, 'd', 0x42], [0x42]]);

  const inv = { jumpers: 0x14, latches: [0, 0xc3], events: [[0, 'd', 0xbe], [1, 'c', 0x61]] };
  eq('complemented data is put back', Array.from(A.Printer.bytes(inv)), [0x41]);
  inv.ready = false;
  eq('a printer that is off was given nothing', Array.from(A.Printer.bytes(inv)), []);

  // State: the flip-flops, the latches and the cable's clock — not the capture.
  card.readReg(0xc300);
  card.write(0, 0x5a, 0);
  card.write(1, 0xc3, 0);
  const copy = new A.Printer({ rom: rom });
  copy.loadState(JSON.parse(JSON.stringify(card.saveState())));
  eq('a saved card comes back as it was',
     [copy.romMode, copy.data, copy.control, copy.readExp(0xc808), copy.read(2, 0)],
     [3, 0x5a, 0xc3, 1, 0x04]);
  eq('...with a new capture, from those latches',
     [copy.capture().events, copy.capture().latches], [[], [0x5a, 0xc3]]);

  // The bus: every card hears $C800-$CFFF, the lowest open window answers, and
  // a machine with none reads 0 there.
  const m = new A.Machine({ model: 9 });
  eq('$C800 with no card reads 0', m.read(0xc800), 0);
  const lo = m.addCard(3, new A.Printer({ rom: rom }));
  const hi = m.addCard(4, new A.Printer({ rom: rom.map((v) => v ^ 0xff) }));
  eq('...and with two closed windows', m.read(0xc808), 0);
  m.write(0xc0c3, 0); m.read(0xc400);
  eq('slot 4\'s window', m.read(0xc808), 0xfe);
  m.write(0xc0b3, 0); m.read(0xc300);
  eq('slot 3 over it', m.read(0xc808), 0x01);
  m.write(0xcfff, 0);
  eq('$CFFF reaches both', [lo.romMode, hi.romMode, m.read(0xc808)], [1, 1, 0]);
  // Which printer: a fitting is `printer-<kind>` as a mouse is `mouse-<kind>`,
  // one class, in the slot the Agat-9 has left and nowhere on an Agat-7.
  eq('a printer is a class', ['printer', 'printer-sm6337', 'mouse-mars', 'fdd140']
     .map(A.Machine.classOf), ['printer', 'printer', 'mouse', 'fdd140']);
  eq('...with a slot on each machine',
     [A.Machine.stockSlot(9, 'printer'), A.Machine.stockSlot(7, 'printer')], [3, 6]);
  // The Agat-7's is the mouse's as well. The printer gives way, whichever was
  // named first; a card given a slot stays in it; and a class taken away does
  // not take another's card with it.
  const both = { printer: { card: 'printer-sm6337' }, mouse: { card: 'mouse-mars' } };
  eq('a mouse and a printer do not share a slot',
     A.Machine.slotsFor(7, both, 7),
     { 6: { card: 'mouse-mars', ram: 0 }, 1: { card: 'printer-sm6337', ram: 0 } });
  eq('...and have one each on an Agat-9', Object.keys(A.Machine.slotsFor(9, both, 9)), ['3', '4']);
  eq('a printer given a slot is where it was put',
     A.Machine.slotsFor(7, { printer: { card: 'printer-sm6337', slot: 5 } }, 7),
     { 5: { card: 'printer-sm6337', ram: 0 } });
  eq('no printer does not empty the mouse\'s slot',
     A.Machine.slotsFor(7, { mouse: { card: 'mouse-mars' }, printer: null }, 7),
     { 6: { card: 'mouse-mars', ram: 0 } });
  eq('...nor no mouse the printer\'s',
     A.Machine.slotsFor(7, { mouse: null, printer: { card: 'printer-sm6337' } }, 7),
     { 6: { card: 'printer-sm6337', ram: 0 } });
  eq('the СМ6337 is its cable', [A.Printer.kindOf('printer-sm6337').jumpers,
     A.Printer.kindOf('printer-laser'), A.Printer.kindOf('mouse-mars')], [0x04, null, null]);
  const fitted = new A.Machine({ model: 9 });
  fitted.fit(A.Machine.resolveSlots(9, A.Machine.slotsFor(9,
    { printer: { card: 'printer-sm6337' } }, 9)), { mouse: rom });
  eq('...fitted by name', [fitted.cards[3].name, fitted.cards[3].cable.jumpers,
     fitted.read(0xc300)], ['СМ6337', 0x04, 0x18]);
  eq('a container may name it, and not the bare card',
     [!!A.agc.CARDS['printer-sm6337'], !!A.agc.CARDS.printer], [true, false]);

  // The paper in its tray rides on the printer's entry, from the file to the
  // slot map a machine is fitted from, and back out through a save.
  eq('a container\'s paper is the sheets the printer takes, less the roll',
     Object.keys(A.agc.PAPER).sort(),
     Object.keys(A.Paper.SHEETS).filter((k) => k !== 'roll').sort());
  {
    const cards = A.Machine.cardsOf(7, A.agc.scaleSlots({ 5: { card: 'printer-sm6337', ram: 0, paper: 'A3' } }));
    eq('...carried as a card', cards.printer, { card: 'printer-sm6337', ram: 0, slot: 5, paper: 'A3' });
    eq('...and fitted with it', A.Machine.resolveSlots(7, A.Machine.slotsFor(7, cards, 7))[5],
       { card: 'printer-sm6337', paper: 'A3' });
  }

  // The lamp: lit for a quarter of a second of machine time after a byte, and
  // a count that is the capture's.
  const lit = new A.Printer({});
  lit.write(1, 0xc3, 0);
  eq('the lamp is dark with nothing sent', [lit.lamp(1e6), lit.count()], [0, 0]);
  lit.write(0, 0x41, 1e6); lit.write(1, 0x4b, 1e6 + 10); lit.write(1, 0xc3, 1e6 + 20);
  eq('...lit after a byte, and for a quarter of a second',
     [lit.lamp(1e6 + 30), lit.lamp(1e6 + A.CPU_HZ / 4 + 20), lit.count()], [2, 0, 1]);
  lit.cable.clear();
  eq('a cleared capture counts from nothing', [lit.count(), lit.lamp(1e6 + 30)], [0, 0]);

  // The paper: the bytes back through the cable's code table. The rows are
  // the ROM's own, from `check.js printer`'s goldens — the test's letters in
  // the order it sends them.
  const hexes = (h) => h.split(' ').map((v) => parseInt(v, 16));
  const typed = (jumpers, row) => ({
    jumpers: jumpers, latches: [0, 0xc3],
    events: [].concat(...hexes(row).map((v) => [[1, 'd', v], [1, 'c', 0x4b], [1, 'c', 0xc3]])),
  });
  const CAPS = 'АБЦДЕФГХИЙКЛМНОПЯРСТУЖВЬЫЗШЭЩЧЪ';
  eq('ГОСТ reads back', A.Printer.text(typed(0x04,
     'b0 b1 c6 b4 b5 c4 b3 c5 b8 b9 ba bb bc bd be bf cf c0 c1 c2 c3 b6 b2 cc cb b7 c8 cd c9 c7 ca')), CAPS);
  eq('КОИ reads back', A.Printer.text(typed(0x00,
     'e1 e2 e3 e4 e5 e6 e7 e8 e9 ea eb ec ed ee ef f0 f1 f2 f3 f4 f5 f6 f7 f8 f9 fa fb fc fd fe ff')), CAPS);
  eq('CPA-80 reads back, its А a Latin one', A.Printer.text(typed(0x20,
     '41 80 96 83 84 94 82 95 88 89 8a 8b 8c 8d 8e 8f 9f 90 91 92 93 86 81 9c 9b 87 98 9d 99 97 9a')),
     'A' + CAPS.slice(1));
  eq('FX-85 reads back', A.Printer.text(typed(0x24,
     'a1 a2 b8 a5 a6 b6 a4 b7 aa ab ac ad ae af b0 b1 c1 b2 b3 b4 b5 a8 a3 be bd a9 ba bf bb b9 bc')), CAPS);
  eq('small letters too', A.Printer.text(typed(0x04, 'd0 d1 e6 ef')), 'абця');
  eq('an instruction to the printer is shown and not obeyed',
     A.Printer.text(typed(0x04, '41 0a 1b 45 0d 7f 99')), 'A\n\u241bE\u240d\u2421\u00b7');

  eq('resolveSlots keeps what is on the cable',
     A.Machine.resolveSlots(9, { 3: { card: 'printer', jumpers: 0x24, busy: 50, ready: false } })[3],
     { card: 'printer', jumpers: 0x24, busy: 50, ready: false });
}

// --- pointer capture --------------------------------------------------------
// attachMouse against a stub DOM. Not a unit test of a pure function, but the
// alternative is a claim about the browser that nothing checks — and the bits a
// button lands on are exactly the kind of thing that is wrong silently.
{
  const bags = { canvas: {}, win: {}, doc: {} };
  const on = (bag) => (t, f) => { (bag[t] = bag[t] || []).push(f); };
  const fire = (bag, t, e) => (bag[t] || []).forEach((f) => f(e || {}));
  const click = (button) => fire(bags.canvas, 'mousedown', { button, preventDefault() {} });

  const doc = { pointerLockElement: null, addEventListener: on(bags.doc) };
  const canvas = {
    ownerDocument: doc,
    addEventListener: on(bags.canvas),
    requestPointerLock() { doc.pointerLockElement = canvas; fire(bags.doc, 'pointerlockchange'); },
    getBoundingClientRect: () => ({ width: 512, height: 512 }),
  };
  const hadListener = ctx.window.addEventListener;
  ctx.window.addEventListener = on(bags.win);

  // The real App's input doors over a machine of one card: attachMouse reaches
  // the card through them, so a stub of its own would test a path the page
  // does not have.
  const card = new A.MouseNippel();
  const app = Object.assign(Object.create(A.App.prototype),
                            { machine: { cards: [card] }, mouseCaptured: false });
  A.attachMouse(canvas, app);

  // The click that hands the pointer over is a press as well. Swallowing it
  // left MouseGraf — which draws no cursor until a button arrives — looking
  // dead in the browser while every headless test passed.
  click(0);
  eq('first click captures and presses', [app.mouseCaptured, card.btn], [true, 1]);
  fire(bags.win, 'mouseup', { button: 0 });

  click(0);
  eq('the host left button is button A', card.read(0xb) & 8, 8);
  click(2);
  eq('the host right button is button B', card.read(9) & 8, 8);
  fire(bags.win, 'mouseup', { button: 0 });
  eq('a release clears only its own bit', [card.read(0xb) & 8, card.read(9) & 8], [0, 8]);
  fire(bags.win, 'mouseup', { button: 2 });

  // 512 CSS pixels across a 256-count screen is half a count each, and the
  // halves have to survive being added up.
  card.write(0xc);
  for (let i = 0; i < 8; i++) fire(bags.win, 'mousemove', { movementX: 1, movementY: 0 });
  eq('eight host pixels are four counts', card.read(8), 4);

  // Nothing will report the release of a button held when the pointer goes.
  click(0);
  doc.pointerLockElement = null;
  fire(bags.doc, 'pointerlockchange');
  eq('losing the pointer releases the buttons', [app.mouseCaptured, card.btn], [false, 0]);
  fire(bags.win, 'mousemove', { movementX: 20, movementY: 0 });
  eq('and stops the movement', card.read(8), 4);

  ctx.window.addEventListener = hadListener;
}

// --- the input doors --------------------------------------------------------
// Everything a person does reaches the machine through four App calls, so that
// a recorder can see each input once and a replay can produce it. These are
// what the doors do; that nothing walks past them is a matter of nothing else
// writing $C000 or a card's buttons.
{
  const machine = new A.Machine({ model: 9 });
  const card = new A.MouseNippel();
  machine.cards[4] = card;
  const app = Object.assign(Object.create(A.App.prototype), { machine: machine });

  app.key(0x41);
  eq('a key is the byte in $C000, bit 7 and all', machine.kbdLatch, 0xc1);

  eq('the layout is set, and a toggle is one way of asking',
     [app.setLayout(true), machine.cyrillic, app.toggleLayout(), machine.cyrillic],
     [true, true, false, false]);

  // The counts, not the pixels: the remainder is the card's and stays there,
  // which is what makes a movement worth writing down.
  card.write(0xc);
  eq('half a count is held back', app.mouseMove(0.5, 0), [0, 0]);
  eq('and lands when the halves add up', [app.mouseMove(0.5, 0), card.read(8)],
     [[1, 0], 1]);

  app.mouseButton(1, true);
  app.mouseButton(0, true);
  app.mouseButton(1, false);
  eq('the buttons are set a bit at a time', card.btn, 1);
  app.mouseButtons(0);
  eq('...and dropped together', card.btn, 0);

  // A host key through attachKeyboard, which takes an App or a bare Machine and
  // has to reach the same door with either.
  const keys = {};
  const el = { addEventListener: (t, f) => { keys[t] = f; } };
  A.attachKeyboard(el, app, {});
  keys.keydown({ code: 'KeyB', preventDefault() {} });
  eq('and a host key goes through the App as well', machine.kbdLatch, 0xc2);
}

// --- and the way back out ---------------------------------------------------
// A replay does not use the doors: it puts its bytes into the machine and the
// card directly, since the doors are what a recorder listens to. So it reports
// what it put in, and the page draws from that — the boards light, ЛАТ/РУС
// follows the take, the mouse buttons go down under it.
{
  const machine = new A.Machine({ model: 7 });
  const card = new A.MouseNippel();
  machine.cards[4] = card;
  const seen = [];
  const app = Object.assign(Object.create(A.App.prototype), {
    machine: machine,
    onPlayed: (kind, a, b) => seen.push(kind + ' ' + a + (b === undefined ? '' : ' ' + b)),
  });
  const at = machine.cpu.cycles;
  const player = new A.Player(app, {
    cycles: at, ended: at + 100,
    events: [[10, 'k', 0xc1], [5, 'l', 1], [5, 'm', 3, -2], [5, 'b', 1],
             [5, 'b', 0], [5, 'x', 1750000000000]],
  });
  player.apply(at + 25);
  eq('a replay reaches the machine, the register and the card',
     [machine.kbdLatch, machine.cyrillic, card.btn], [0xc1, true, 1]);
  // A button has both its edges in the take — `b` carries the whole mask every
  // time either one moves — so what draws them follows the events and has
  // nothing to guess at. The keyboard is the one that has to: a `k` is a byte
  // in the latch, and no release was ever written down.
  player.apply(at + 100);
  eq('and a release is an event of its own', card.btn, 0);
  // The `x` join is not an input: nothing was put anywhere, so there is nothing
  // to draw and nothing to report.
  eq('and it reports every input it put in, and only those',
     seen, ['k 193', 'l 1', 'm 3 -2', 'b 1', 'b 0']);

  // The board a replay lights. A recording has the byte that landed in the
  // latch and no release at all, so the cap is lit for a length of its own,
  // measured on the machine's clock like everything else.
  const el = () => ({
    children: [], style: {}, className: '', textContent: '', title: '',
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    parentNode: null,
    addEventListener() {}, removeEventListener() {},
    set innerHTML(v) { this.children = []; },
    get innerHTML() { return ''; },
  });
  const had = ctx.document;
  ctx.document = { createElement: el, addEventListener() {}, removeEventListener() {} };

  const view = new A.KeyView(el(), app, { view: 'agat' });
  const lit = (code) => view.capsFor(code).map((c) => / hit\b/.test(c.el.className));
  view.flash(0xc1);
  eq('a replayed key lights the cap that sent it', lit(0x41), [true]);
  view.setLayout(true);
  eq('and the layout the take switched does not put it out', lit(0x41), [true]);
  machine.cpu.cycles += A.CPU_HZ;
  view.fade();
  eq('a tenth of a second on, it is out', lit(0x41), [false]);

  view.flash(0xc1);
  machine.cpu.cycles = at;             // the take started again from the top
  view.fade();
  eq('and a replay run again does not leave the last one burning', lit(0x41), [false]);

  const pc = new A.KeyView(el(), app, { view: 'pc' });
  pc.flash(0xc1);
  eq('the PC board is not lit by a byte: it is indexed by the key that made one',
     pc.capsFor(0xc1).length, 0);
  ctx.document = had;
}

// --- the info card ----------------------------------------------------------
// drawInfo against a stub DOM, for the same reason the capture test is here:
// what a container gets to put on the page is worth checking without one. The
// stub keeps children and textContent apart, which the card relies on — no node
// on it carries both.
{
  const el = () => ({
    tag: '', className: '', textContent: '', children: [],
    appendChild(c) { this.children.push(c); return c; },
    set innerHTML(v) { this.children = []; },
    get innerHTML() { return ''; },
  });
  const had = ctx.document;
  ctx.document = {
    createElement: (t) => Object.assign(el(), { tag: t }),
    createTextNode: (t) => Object.assign(el(), { tag: '#text', textContent: t }),
  };
  // A row is its own children when it has any, so the card reads back as the
  // lines the page draws. The prose rows run their pieces together, since a
  // link in a sentence is part of the sentence; the author-date-url row is
  // spaced, since its separators are drawn rather than written.
  const lines = (host) => host.children.map((k) => k.children.length
    ? k.children.map((c) => c.textContent).join(k.className === 'info-who' ? ' ' : '')
    : k.textContent);
  const classes = (host) => host.children.map((k) => k.className);

  const host = el();
  A.drawInfo(host, {
    title: 'RISE OUT', author: 'Andrew Maltsev', date: '1989',
    url: 'https://github.com/amaltsev/agat-rise-out/',
    info: 'A platform game for the Agat-7.', hint: 'Starts in ЛАТ.',
  });
  eq('the card is the title, who and when, what it is, and the hint', lines(host),
     ['RISE OUT', 'Andrew Maltsev · 1989 · github.com/amaltsev/agat-rise-out',
      'A platform game for the Agat-7.', 'Starts in ЛАТ.']);
  eq('in four rows of their own', classes(host),
     ['info-name', 'info-who', 'info-text', 'info-hint']);

  // The address keeps its scheme where it is followed, and is an <a> only
  // because it is http: a container is a file from elsewhere.
  const link = host.children[1].children[4];
  eq('the url is a link to what the container wrote',
     [link.tag, link.href, link.target, link.rel],
     ['a', 'https://github.com/amaltsev/agat-rise-out/', '_blank', 'noopener noreferrer']);

  A.drawInfo(host, { title: 'Trojan', url: 'javascript:alert(1)' });
  eq('a url that is not the web is printed and not linked',
     [host.children[1].children[0].tag, host.children[1].children[0].href],
     ['span', undefined]);

  // A bare address in the prose is the one thing recognized in it. The text
  // stays as the container wrote it — scheme and all, because there it is part
  // of a sentence — and the full stop after it belongs to the sentence.
  A.drawInfo(host, {
    info: 'Written up at https://agatcomp.ru/agat/x.shtml. Worth a read.',
    hint: 'See https://example.org/help',
  });
  eq('the prose is unchanged by being linked', lines(host),
     ['Written up at https://agatcomp.ru/agat/x.shtml. Worth a read.',
      'See https://example.org/help']);
  eq('and the address in it is a link, without the sentence around it',
     host.children[0].children.map((k) => k.tag + '|' + (k.href || '')),
     ['#text|', 'a|https://agatcomp.ru/agat/x.shtml', '#text|']);
  eq('a hint links the same way',
     host.children[1].children.map((k) => k.tag + '|' + (k.href || '')),
     ['#text|', 'a|https://example.org/help']);

  // A bracket the address opened is the address's own; one it did not is the
  // sentence's. Both addresses in a paragraph are links.
  A.drawInfo(host, { info: '(see https://a.ru/x) and https://b.ru/a_(b)!' });
  eq('a link stops where the sentence resumes',
     host.children[0].children.filter((k) => k.tag === 'a').map((k) => k.href),
     ['https://a.ru/x', 'https://b.ru/a_(b)']);

  // Only a scheme starts a link, and only the two the page will follow.
  A.drawInfo(host, { info: 'Try javascript:alert(1) or agatcomp.ru today' });
  eq('nothing else in a sentence becomes a link',
     [host.children[0].children.length, lines(host)[0]],
     [1, 'Try javascript:alert(1) or agatcomp.ru today']);

  // Only what the container named: no empty rows, and no separators around
  // something that is not there.
  A.drawInfo(host, { date: '1992' });
  eq('a card of one thing is one row of one thing',
     [lines(host), classes(host)], [['1992'], ['info-who']]);

  // A bare image brings none of the five, and an empty element is what the
  // stylesheet hides.
  A.drawInfo(host, {});
  eq('nothing to say draws nothing', host.children.length, 0);

  ctx.document = had;
}

// --- image sniffing ---------------------------------------------------------
{
  const cases = [
    [143360, 'dsk140'], [143364, 'dsk140'], [143488, 'dsk140'],
    [232960, 'nib140'],
    [860160, 'dsk840'], [860164, 'dsk840'], [860288, 'dsk840'],
    [947520, 'nib840'],
    [2068480, 'aim840'],
    [12345, null],
  ];
  for (const [size, kind] of cases) {
    const s = A.sniff(new ctx.Uint8Array(size), 'x.dsk');
    eq('sniff ' + size, s.kind, kind);
  }
  // The 256-byte "Agathe" header is a prefix, and shifts the payload.
  const sig = 'Agathe emulator virtual disk\r\n\x1aAD';
  const withHdr = new ctx.Uint8Array(256 + 143360);
  for (let i = 0; i < sig.length; i++) withHdr[i] = sig.charCodeAt(i);
  withHdr[48] = 1;
  const s = A.sniff(withHdr, 'x.dsk');
  eq('sniff headered dsk140', [s.kind, s.writeProtect, s.payload.length],
     ['dsk140', true, 143360]);
}

// --- 840K checksum ----------------------------------------------------------
// Self-validating: pull real sectors out of an .aim and check that the stored
// checksum is what our routine computes. No .aim ships with the repo, so point
// AGAT_AIM at one to run this; without it the block just skips.
{
  const aim = process.env.AGAT_AIM;
  if (aim && fs.existsSync(aim)) {
    const raw = fs.readFileSync(aim);
    const TW = 6464;
    let checked = 0, bad = 0;
    for (let t = 0; t < 8; t++) {
      for (let k = 0; k < 21; k++) {
        const i = (t * TW + 20 + 306 * k) * 2;         // word -> byte offset
        const data = new ctx.Uint8Array(256);
        for (let j = 0; j < 256; j++) data[j] = raw[i + (15 + j) * 2];
        const stored = raw[i + (15 + 256) * 2];
        if (A.aim840.checksum(data, 0) !== stored) bad++;
        checked++;
      }
    }
    eq('aim840 checksum over ' + checked + ' real sectors', bad, 0);
  } else {
    console.log('skip: aim840 checksum (set AGAT_AIM to an .aim to run it)');
  }
}

// --- 140K GCR ---------------------------------------------------------------
// The 6-and-2 encoder is the fiddliest transcription in the project. Its output
// for the bundled example is checked against a digest taken when it was
// verified byte-for-byte against agat-emulator's own dsk2nib.
{
  const dsk = path.join(H.ROOT, 'examples', 'rise-out.dsk');
  if (fs.existsSync(dsk)) {
    const media = ctx.AGAT.mount(sniffImage(dsk));
    eq('gcr140 track count', [media.tracks, media.stride], [35, 6656]);
    const sha = require('crypto').createHash('sha256')
      .update(Buffer.from(media.bytes)).digest('hex');
    eq('gcr140 nibble stream digest', sha, GCR_GOLDEN);
    // Address field of track 0 sector 0, 4-and-4 encoded.
    let i = 0;
    while (i < 200 && !(media.bytes[i] === 0xd5 && media.bytes[i + 1] === 0xaa &&
                        media.bytes[i + 2] === 0x96)) i++;
    const dec = A.gcr140.decode44;
    eq('gcr140 T0S0 address field',
       [dec(media.bytes[i + 3], media.bytes[i + 4]),      // volume
        dec(media.bytes[i + 5], media.bytes[i + 6]),      // track
        dec(media.bytes[i + 7], media.bytes[i + 8])],     // sector
       [254, 0, 0]);
  } else {
    console.log('skip: gcr140 (no examples/rise-out.dsk)');
  }
}

// --- 140K GCR, the way back -------------------------------------------------
// The decoder has no upstream to be checked against, so what stands in for one
// is the encoder: over a whole real disk, denibblizing must give back the
// sector image byte for byte. That rides on the encoder's own chain of trust
// back to a compiled dsk2nib, so an error would have to be a matching pair.
{
  const dsk = path.join(H.ROOT, 'examples', 'rise-out.dsk');
  if (fs.existsSync(dsk)) {
    const s = sniffImage(dsk);
    const media = A.mount(s);
    let short = 0, wrong = 0;
    for (let t = 0; t < media.tracks; t++) {
      const got = A.gcr140.denibblizeTrack(media.bytes, media.trackBase(t),
                                           media.trackLen[t], t, s.prodos);
      if (got.got !== 16) { short++; continue; }
      for (let i = 0; i < 4096; i++) {
        if (got.bytes[i] !== s.payload[t * 4096 + i]) wrong++;
      }
    }
    eq('gcr140 round trip over 35 tracks', [short, wrong], [0, 0]);
  } else {
    console.log('skip: gcr140 round trip (no examples/rise-out.dsk)');
  }
}

// A data field that has been damaged is not a data field. Both refusals matter:
// a wrong sector quietly written into a saved .dsk is worse than a save that
// falls back to the nibble stream.
{
  const src = new ctx.Uint8Array(256);
  for (let i = 0; i < 256; i++) src[i] = (i * 11 + 5) & 0xff;
  const field = new ctx.Uint8Array(0x157);
  A.gcr140.code62(src, 0, field, 0);
  const out = new ctx.Uint8Array(256);
  eq('decode62 inverts code62', [A.gcr140.decode62(field, 0, out, 0),
                                 Buffer.compare(Buffer.from(out), Buffer.from(src))],
     [true, 0]);

  const bad = new ctx.Uint8Array(field);
  bad[0x156] = A.gcr140.CODE[(A.gcr140.DECODE[bad[0x156]] + 1) & 0x3f];
  eq('decode62 refuses a wrong checksum', A.gcr140.decode62(bad, 0, out, 0), false);

  const junk = new ctx.Uint8Array(field);
  junk[100] = 0x55;                          // never a disk byte
  eq('decode62 refuses a byte no disk carries',
     A.gcr140.decode62(junk, 0, out, 0), false);
}

// --- writing a 140K disk ----------------------------------------------------
// Through the register file, the way DOS does it: latch a byte into $C0ED and
// shift it out with $C0EC. What comes back is checked by denibblizing the track
// the drive wrote, so the read path, the write path and both codecs have to
// agree before this passes.
//
// A function rather than a block, and run at the end alongside the container
// tests: it saves what it wrote through `build`, and writing a container is a
// promise because compressing a payload is one.
async function diskWriteTests() {
  const dsk = path.join(H.ROOT, 'examples', 'rise-out.dsk');
  if (fs.existsSync(dsk)) {
    const s = await H.sniffFile(ctx, dsk);
    const media = A.mount(s);
    const card = new A.Disk140({});
    card.insert(media);
    eq('a disk arrives locked whatever it said', media.writeProtect, true);

    let now = 0;
    // One byte of track per call: spin() hands over one per 32 cycles, and
    // readData gives it up exactly once.
    const next = () => { now += A.Disk140.CYCLES_PER_BYTE; return card.read(0xc, now); };
    const shift = (b) => {
      now += A.Disk140.CYCLES_PER_BYTE;
      card.write(0xd, b, now);                 // STA $C08D,X
      card.read(0xc, now);                     // ORA $C08C,X
    };

    card.access(0x9, now);                     // $C0E9, motor on
    const before = new ctx.Uint8Array(media.bytes);
    card.read(0xf, now);                       // $C0EF, write mode
    for (let i = 0; i < 32; i++) shift(0x96);
    eq('a locked disk takes no writes',
       Buffer.compare(Buffer.from(media.bytes), Buffer.from(before)), 0);
    card.read(0xe, now);                       // $C0EE, back to reading

    media.locked = false;
    eq('unlocking clears the bit software reads',
       card.read(0xe, now) & 0x80, 0);

    // The head starts on track 10. Wind round to the data field of the sector
    // DOS calls 9, which is where file sector 3 was nibblized to.
    const want = A.gcr140.REN1[3];
    const win = [0, 0, 0];
    let addr = -1, found = false;
    for (let i = 0; i < media.stride * 2 && !found; i++) {
      win.shift(); win.push(next());
      if (win[0] === 0xd5 && win[1] === 0xaa && win[2] === 0x96) {
        const f = [];
        for (let j = 0; j < 8; j++) f.push(next());
        addr = A.gcr140.decode44(f[4], f[5]);
      } else if (addr === want && win[0] === 0xd5 && win[1] === 0xaa && win[2] === 0xad) {
        found = true;
      }
    }
    eq('wound to a data field on track 10', [found, card.track], [true, 10]);

    const wrote = new ctx.Uint8Array(256);
    for (let i = 0; i < 256; i++) wrote[i] = (i * 3 + 17) & 0xff;
    const field = new ctx.Uint8Array(0x157);
    A.gcr140.code62(wrote, 0, field, 0);
    card.read(0xf, now);                       // $C0EF, write mode
    for (let i = 0; i < field.length; i++) shift(field[i]);
    card.read(0xe, now);

    eq('the track is marked written', [media.written[10], media.isWritten()], [1, true]);
    const got = A.gcr140.denibblizeTrack(media.bytes, media.trackBase(10),
                                         media.trackLen[10], 10, s.prodos);
    eq('the written sector reads back', [got.got,
        Buffer.compare(Buffer.from(got.bytes.subarray(3 * 256, 4 * 256)),
                       Buffer.from(wrote))], [16, 0]);
    // Everything else on the track is where it was.
    let elsewhere = 0;
    for (let k = 0; k < 16; k++) {
      if (k === 3) continue;
      for (let i = 0; i < 256; i++) {
        if (got.bytes[k * 256 + i] !== s.payload[10 * 4096 + k * 256 + i]) elsewhere++;
      }
    }
    eq('the other 15 sectors are untouched', elsewhere, 0);

    // And out through the saving path, with no App around it: writeBack reads
    // the sources it is given and the card's media, and nothing else.
    const app = {
      disks: [{ name: 'rise-out.dsk', bytes: s.payload, patches: [],
                kind: 'dsk140', offset: 0, prodos: s.prodos, media: card.media }],
      machine: { cards: { 6: card } },
    };
    const back = A.App.prototype.writeBack.call(app, app.disks[0]);
    const want256 = new ctx.Uint8Array(s.payload);
    want256.set(wrote, 10 * 4096 + 3 * 256);
    eq('writeBack patches say what changed',
       [back.name, back.patches.length,
        Buffer.compare(Buffer.from(A.agc.applyPatches(back.bytes, back.patches)),
                       Buffer.from(want256))],
       ['rise-out.dsk', 1, 0]);
    eq('writeBack leaves the source alone, so saving twice is the same file',
       [app.disks[0].patches.length,
        JSON.stringify(A.App.prototype.writeBack.call(app, app.disks[0]).patches) ===
        JSON.stringify(back.patches)],
       [0, true]);

    // Out through the container and back in, which is the whole of what the
    // Save button does. The sector this wrote is 256 bytes of a pattern that
    // gzip cannot help, so the patch stays base64 — while the disk it is a
    // patch to compresses, which is why the file is a fraction of the size of
    // the disk it carries.
    const file = await A.agc.build({ media: [{ name: back.name, bytes: back.bytes,
                                               patches: back.patches }] });
    const re = await A.agc.parse(Buffer.from(file, 'utf8'), 'rise-out.agc');
    eq('a saved container reopens with the write in it',
       [Object.keys(JSON.parse(file).media[0].patches[0]).join('+'),
        Buffer.compare(Buffer.from(re.media[0].payload), Buffer.from(want256))],
       ['at+data', 0]);
    eq('and is smaller than the disk it carries', file.length < s.payload.length,
       true);

    // A track that will not decode has no sector image to be a patch against.
    // One data-field prologue struck out is enough to lose that sector.
    const t10 = media.trackBase(10);
    for (let i = 0; i < media.stride; i++) {
      if (media.bytes[t10 + i] === 0xd5 && media.bytes[t10 + i + 1] === 0xaa &&
          media.bytes[t10 + i + 2] === 0xad) { media.bytes[t10 + i + 2] = 0x96; break; }
    }
    const fell = A.App.prototype.writeBack.call(app, app.disks[0]);
    eq('an undecodable track saves as nibbles instead',
       [fell.name, fell.bytes.length, fell.patches.length],
       ['rise-out.nib', 35 * 6656, 0]);
  } else {
    console.log('skip: 140K writing (no examples/rise-out.dsk)');
  }
}

// --- writing an 840K disk ---------------------------------------------------
// Through the register file, the way the factory driver does it (TESTCOM7's
// НГМД test, $DE5E-$DEFD): port C bit 6 up, bytes into +5 as +6 says the
// register is free, the sync strobe at +8 straight after the $FF. What comes
// back is checked by desectorizing the track, so the read path, the write path
// and both codecs have to agree before this passes — and the marks have to be
// where the boot ROM's read loop discards them.
//
// The three sources come out of one bundled .aim: a .dsk and a .nib are built
// from its sectors, so all three write-back branches are covered by one file.
async function disk840WriteTests() {
  const agc = path.join(H.ROOT, 'examples', 'Klondike.agc');
  if (!fs.existsSync(agc)) { console.log('skip: 840K writing (no examples/Klondike.agc)'); return; }
  const c = await A.agc.parse(new ctx.Uint8Array(fs.readFileSync(agc)), 'Klondike.agc');
  const aimSrc = A.sniff(c.media[0].payload, 'Klondike.aim');
  const aim = A.aim840;
  eq('the bundled Klondike is an .aim', aimSrc.kind, 'aim840');

  // The sector image behind the stream, and the .nib laid out from it.
  const whole = A.mount(aimSrc);
  const dsk = new ctx.Uint8Array(aim.TRACKS * aim.SECTORS * aim.SECSIZE);
  const nib = new ctx.Uint8Array(aim.TRACKS * aim.SECTORS * aim.NIB_RECORD);
  let short = 0;
  for (let t = 0; t < aim.TRACKS; t++) {
    const got = aim.desectorizeTrack(whole.bytes, whole.attrs, whole.trackBase(t),
                                     whole.trackLen[t], t);
    if (got.got !== aim.SECTORS) short++;
    dsk.set(got.bytes, t * aim.SECTORS * aim.SECSIZE);
    for (let sec = 0; sec < aim.SECTORS; sec++) {
      aim.nibRecord(t, sec, got.bytes.subarray(sec * 256, (sec + 1) * 256), nib,
                    (t * aim.SECTORS + sec) * aim.NIB_RECORD);
    }
  }
  eq('desectorizeTrack reads all 160 tracks of a real .aim', short, 0);
  eq('toAim gives a real .aim back byte for byte',
     Buffer.compare(Buffer.from(aim.toAim(whole)), Buffer.from(aimSrc.payload)), 0);
  const dskSrc = A.sniff(dsk, 'Klondike.dsk'), nibSrc = A.sniff(nib, 'Klondike.nib');
  eq('the built images sniff as dsk840 and nib840', [dskSrc.kind, nibSrc.kind], ['dsk840', 'nib840']);
  {
    // A synthesised stream reads back to the sectors it was built from, both ways.
    let wrong = 0;
    for (const src of [dskSrc, nibSrc]) {
      const m = A.mount(src);
      eq('a synthesised ' + src.kind + ' track is one revolution in the .aim slot', [m.stride, m.trackLen[0]], [aim.AIM_TRACK, aim.PHYS_TRACK]);
      for (let t = 0; t < aim.TRACKS; t += 37) {
        const got = aim.desectorizeTrack(m.bytes, m.attrs, m.trackBase(t), m.trackLen[t], t);
        if (got.got !== aim.SECTORS) wrong++;
        for (let i = 0; i < got.bytes.length; i++) {
          if (got.bytes[i] !== dsk[t * aim.SECTORS * aim.SECSIZE + i]) { wrong++; break; }
        }
      }
    }
    eq('dsk840 and nib840 streams desectorize to their sectors', wrong, 0);
  }

  // One sector rewritten through the controller, per source kind.
  const T = 10, SEC = 7;
  const wrote = new ctx.Uint8Array(256);
  for (let i = 0; i < 256; i++) wrote[i] = (i * 5 + 3) & 0xff;
  const cs = aim.checksum(wrote, 0);
  const CPB = A.Disk840.CYCLES_PER_BYTE;

  const rewrite = (src) => {
    const media = A.mount(src);
    const card = new A.Disk840({});
    card.insert(media);
    let now = 1000;
    const rd = (r) => card.read(r, now);
    const wr = (r, v) => card.write(r, v, now);
    // Poll like the ROM's LDA/BPL, seven cycles a look, so a byte is taken
    // within a few cycles of arriving — the driver's write of the next byte
    // 25 cycles later has to come before the boundary after it.
    const POLL = 7;
    const untilReady = () => { let n = 0; while (!(rd(6) & 0x80)) { now += POLL; if (++n > 100000) throw new Error('never ready'); } };
    const untilSync = () => { let n = 0; while (rd(6) & 0x40) { now += POLL; if (++n > 100000) throw new Error('no sync'); } };
    const next = () => { untilReady(); return rd(4); };

    wr(3, 0x0f);                          // motor on (port C bit 7 set)
    for (let i = 0; i < T / 2; i++) { wr(3, 0x05); wr(9, 0); }   // step in 5 cylinders
    eq('stepped to track 10', card.track, T);
    const before = new ctx.Uint8Array(media.bytes), beforeA = new ctx.Uint8Array(media.attrs);

    // Locked: the status says so, and the write register drops the byte.
    eq('a locked 840K disk answers status bit 5 clear', rd(1) & 0x20, 0);
    wr(3, 0x0d);                          // write mode
    wr(5, 0x96); now += CPB * 4; rd(6);
    wr(3, 0x0c);                          // read mode
    eq('a locked 840K disk takes no writes',
       Buffer.compare(Buffer.from(media.bytes), Buffer.from(before)), 0);
    media.locked = false;
    eq('unlocked, status bit 5 is set', rd(1) & 0x20, 0x20);

    // Find sector SEC's address field the ROM's way: strobe +A, wait for the
    // mark, discard the marked byte, then 95 6A vol trk sec 5A.
    let found = false, guard = 0;
    while (!found && guard++ < 200) {
      wr(0xa, 0); untilSync(); next();
      if (next() !== 0x95 || next() !== 0x6a) continue;
      next();                                        // volume
      const trk = next(), sec = next(), tail = next();
      if (trk === T && sec === SEC && tail === 0x5a) found = true;
    }
    eq('wound to the address field of T10 S7', found, true);
    const p5a = card.pos;

    // The driver's sequence, $DE5E: write mode, an AA at once, four more on
    // ready, then the data field with the strobe on the $FF.
    now += 25;                                       // the driver's few cycles
    wr(3, 0x0d);
    wr(5, 0xaa);
    for (let i = 0; i < 4; i++) { untilReady(); wr(5, 0xaa); }
    untilReady(); wr(5, 0xa4);
    untilReady(); wr(5, 0xff); wr(8, 0xff);
    for (const b of [0x6a, 0x95]) { untilReady(); wr(5, b); }
    for (let i = 0; i < 256; i++) { untilReady(); wr(5, wrote[i]); }
    for (const b of [cs, 0x5a, 0xaa]) { untilReady(); wr(5, b); }
    untilReady();
    wr(3, 0x0c);

    eq('the track is marked written', [media.written[T], media.isWritten()], [1, true]);
    const base = media.trackBase(T), len = media.trackLen[T];
    const at = (k) => base + ((p5a + k) % len);
    eq('the first byte lands behind the 5A, not on it',
       [media.bytes[at(0)], media.bytes[at(1)]], [0x5a, 0xaa]);
    eq('the mark is on the FF before 6A 95, and nowhere else in the field',
       [media.attrs[at(7)], media.bytes[at(7)], media.bytes[at(8)], media.bytes[at(9)],
        media.attrs.subarray(at(1), at(7)).some((a) => a & 0x81),
        media.attrs.subarray(at(8), at(8) + 260).some((a) => a & 0x81)],
       [1, 0xff, 0x6a, 0x95, false, false]);
    const got = aim.desectorizeTrack(media.bytes, media.attrs, base, len, T);
    eq('the written sector reads back', [got.got,
        Buffer.compare(Buffer.from(got.bytes.subarray(SEC * 256, (SEC + 1) * 256)),
                       Buffer.from(wrote))], [21, 0]);
    let elsewhere = 0;
    for (let k = 0; k < 21; k++) {
      if (k === SEC) continue;
      for (let i = 0; i < 256; i++) {
        if (got.bytes[k * 256 + i] !== dsk[(T * 21 + k) * 256 + i]) elsewhere++;
      }
    }
    eq('the other 20 sectors are untouched', elsewhere, 0);
    return { media, card, before, beforeA };
  };

  const want = new ctx.Uint8Array(dsk);
  want.set(wrote, (T * 21 + SEC) * 256);

  // dsk840: patches against the sector image.
  {
    const { media, card } = rewrite(dskSrc);
    const app = { disks: [{ name: 'Klondike.dsk', bytes: dsk, patches: [], kind: 'dsk840',
                            offset: 0, media: card.media }],
                  machine: { cards: { 5: card } } };
    const back = A.App.prototype.writeBack.call(app, app.disks[0]);
    eq('dsk840 writeBack patches say what changed',
       [back.name, back.patches.length,
        Buffer.compare(Buffer.from(A.agc.applyPatches(back.bytes, back.patches)), Buffer.from(want))],
       ['Klondike.dsk', 1, 0]);
    eq('dsk840 writeBack leaves the source alone',
       [app.disks[0].patches.length,
        JSON.stringify(A.App.prototype.writeBack.call(app, app.disks[0]).patches) === JSON.stringify(back.patches)],
       [0, true]);
    const file = await A.agc.build({ media: [{ name: back.name, bytes: back.bytes, patches: back.patches }] });
    const re = await A.agc.parse(Buffer.from(file, 'utf8'), 'Klondike.agc');
    eq('a saved 840K container reopens with the write in it',
       Buffer.compare(Buffer.from(re.media[0].payload), Buffer.from(want)), 0);
    // Strike out a mark and the track no longer decodes: the stream is saved.
    const base = media.trackBase(T);
    for (let i = 0; i < media.stride; i++) {
      if ((media.attrs[base + i] & 0x81) && media.bytes[base + i + 1] === 0x6a) { media.attrs[base + i] = 0; break; }
    }
    const fell = A.App.prototype.writeBack.call(app, app.disks[0]);
    eq('an undecodable 840K track saves as .aim instead',
       [fell.name, fell.bytes.length, fell.patches.length], ['Klondike.aim', 2068480, 0]);
  }
  // nib840: the records rebuilt from the sectors.
  {
    const { card } = rewrite(nibSrc);
    const app = { disks: [{ name: 'Klondike.nib', bytes: nib, patches: [], kind: 'nib840',
                            offset: 0, media: card.media }],
                  machine: { cards: { 5: card } } };
    const back = A.App.prototype.writeBack.call(app, app.disks[0]);
    const out = A.agc.applyPatches(back.bytes, back.patches);
    const rec = (T * 21 + SEC) * aim.NIB_RECORD;
    let others = 0;
    for (let i = 0; i < nib.length; i++) {
      if (i >= rec && i < rec + aim.NIB_RECORD) continue;
      if (out[i] !== nib[i]) others++;
    }
    eq('nib840 writeBack rewrites the one record',
       [back.name, others, Buffer.compare(Buffer.from(out.subarray(rec + 24, rec + 24 + 256)), Buffer.from(wrote)),
        out[rec + 24 + 256], out[rec + 24 + 257]],
       ['Klondike.nib', 0, 0, cs, 0x5a]);
  }
  // aim840: the stream itself, as patches.
  {
    const { card, media } = rewrite(aimSrc);
    const app = { disks: [{ name: 'Klondike.aim', bytes: aimSrc.payload, patches: [],
                            kind: 'aim840', offset: 0, media: card.media }],
                  machine: { cards: { 5: card } } };
    const back = A.App.prototype.writeBack.call(app, app.disks[0]);
    const out = A.agc.applyPatches(back.bytes, back.patches);
    const re = A.mount(A.sniff(out, 'Klondike.aim'));
    const got = aim.desectorizeTrack(re.bytes, re.attrs, re.trackBase(T), re.trackLen[T], T);
    let span = 0;
    for (const p of back.patches) span += p.bytes.length;
    eq('aim840 writeBack patches the stream and it reloads with the sector',
       [back.name, back.patches.length > 0, span < 2 * 300 * 2, got.got,
        Buffer.compare(Buffer.from(got.bytes.subarray(SEC * 256, (SEC + 1) * 256)), Buffer.from(wrote))],
       ['Klondike.aim', true, true, 21, 0]);
    eq('the other 159 tracks of the .aim are as they were',
       Buffer.compare(Buffer.from(out.subarray(0, T * 6464 * 2)), Buffer.from(aimSrc.payload.subarray(0, T * 6464 * 2))), 0);
  }
}

// --- the drive lamps --------------------------------------------------------
// 0 dark, 1 spinning, 2 transferring. The distinction that matters is the last
// one: the boot loops poll the data register several times for every byte the
// disk has actually turned far enough to give, so a poll must not light it.
{
  const blank = (kind, stride, tracks) => new A.Media({
    kind, stride, tracks,
    bytes: new ctx.Uint8Array(stride * tracks),
    attrs: new ctx.Uint8Array(stride * tracks),
  });

  {
    const W = Math.ceil(A.Disk840.LAMP_BUSY);
    const c = new A.Disk840({});
    eq('840 lamp dark with no disk', c.lamp(0), 0);
    c.insert(blank('aim840', 6464, 160));
    eq('840 lamp dark with the motor off', c.lamp(0), 0);
    c.control(0x0f);                          // 8255 bit set/reset: port C7 = 1
    eq('840 lamp spins with the motor on', c.lamp(0), 1);
    const T = 100000;
    c.read(4, T);                             // the register that hands a byte over
    eq('840 lamp over a transfer',
       [c.lamp(T), c.lamp(T + W - 1), c.lamp(T + W)], [2, 2, 1]);
    c.control(0x0e);
    eq('840 lamp dark again when the motor drops', c.lamp(T), 0);
  }

  // The 840K byte clock keeps its phase however often the CPU looks. Polled
  // every 50 cycles — slower than a byte time — the disk still turns 6250
  // bytes in the 200 ms of one revolution, which is what TESTKOM9's speed
  // check measures between index pulses; a clock restarted from each poll
  // would turn one byte per poll and read half again too slow.
  {
    const c = new A.Disk840({});
    const media = blank('aim840', 6464, 160);
    for (let t = 0; t < 160; t++) media.trackLen[t] = 6250;
    c.insert(media);
    c.control(0x0f);
    const REV = Math.round(6250 * A.Disk840.CYCLES_PER_BYTE);
    let now = 1000, seen = 0;
    c.read(6, now);                           // the clock starts here
    let last = c.pos;
    while (now < 1000 + 4 * REV) { c.read(6, now); if (c.pos !== last) { seen += (c.pos - last + 6250) % 6250; last = c.pos; } now += 50; }
    eq('840K turns 6250 bytes a revolution under a slow poll',
       Math.abs(seen - 4 * 6250) <= 8, true);
    // And the index: 128 bytes of a track without a mark, 4 ms of the turn.
    let low = 0;
    for (let i = 0; i < 6250; i++) { c.read(6, now); if (!(c.read(1, now) & 0x10)) low++; now += A.Disk840.CYCLES_PER_BYTE; }
    eq('840K index is 128 bytes of an unmarked track', low, 128);
  }

  {
    const W = Math.ceil(A.Disk140.LAMP_BUSY);
    const c = new A.Disk140({});
    eq('140 lamp dark with no disk', c.lamp(0), 0);
    c.insert(blank('nib140', 6656, 35));
    eq('140 lamp dark with the motor off', c.lamp(0), 0);
    c.access(0x9, 0);                         // $C0E9, motor on
    eq('140 lamp spins with the motor on', c.lamp(0), 1);
    const T = 100000;
    c.read(0xc, T);                           // the disk has not turned yet
    eq('140 lamp is not lit by a poll', c.lamp(T), 1);
    c.read(0xc, T + 64);                      // two byte-times on, a byte lands
    eq('140 lamp over a transfer',
       [c.lamp(T + 64), c.lamp(T + 64 + W - 1), c.lamp(T + 64 + W)], [2, 2, 1]);
    c.read(0xc, T + 64);                      // same instant: nothing new to give
    eq('140 lamp is not held up by a poll', c.lamp(T + 64 + W), 1);
  }
}

// --- the second drive on the cable ------------------------------------------
// Both controllers select between two drives, and a machine is fitted with one
// unless a container asks for two. What this pins down is that the select line
// reaches the media: a program that saves to D2 must not write to the disk in
// D1, and on a machine with one drive it must write nowhere at all.
{
  const disk = (kind, stride, tracks) => {
    const m = new A.Media({
      kind, stride, tracks,
      bytes: new ctx.Uint8Array(stride * tracks),
      attrs: new ctx.Uint8Array(stride * tracks),
    });
    m.locked = false;
    return m;
  };

  // One byte out of the 140K register file, the way DOS does it.
  const put140 = (card, now, byte) => {
    card.access(0x9, now);                    // $C0E9, motor on
    card.read(0xf, now);                      // $C0EF, write mode
    card.write(0xd, byte, now);               // $C0ED, latch
    card.read(0xc, now);                      // $C0EC, shift out
  };

  {
    const one = new A.Disk140({});
    const d1 = disk('nib140', 6656, 35);
    one.insert(d1);
    one.access(0xb, 0);                       // $C0EB, select drive 2
    put140(one, 100, 0x96);
    eq('140K: a one-drive machine has no disk in D2',
       [one.drives, one.media, d1.isWritten()], [1, null, false]);
    one.access(0xa, 200);                     // $C0EA, back to drive 1
    eq('...and D1 is still there', one.media, d1);
  }

  {
    const two = new A.Disk140({ drives: 2 });
    const d1 = disk('nib140', 6656, 35), d2 = disk('nib140', 6656, 35);
    two.insert(d1);
    two.insert(d2, 1);
    eq('140K: two drives, each with its own disk',
       [two.mediaAt(0) === d1, two.mediaAt(1) === d2, two.media === d1],
       [true, true, true]);

    two.access(0xb, 0);                       // select drive 2
    put140(two, 100, 0x96);
    eq('140K: a write to D2 lands on D2',
       [d2.isWritten(), d1.isWritten()], [true, false]);

    // The head is the drive's: stepping D2 in leaves D1 where it stood.
    const was = (two.access(0xa, 200), two.track);
    two.access(0xb, 300);
    for (let p = 0; p < 8; p++) two.access(((p + 1) & 3) * 2 + 1, 300 + p);
    const moved = two.track;
    two.access(0xa, 400);
    eq('140K: each drive keeps its own head', [moved !== was, two.track], [true, was]);

    two.eject(1);
    eq('140K: ejecting D2 leaves D1 alone',
       [two.mediaAt(0) === d1, two.mediaAt(1)], [true, null]);
  }

  // The 840K controller's select line is port C bit 3. Its sense is not
  // established, so a controller with one drive ignores it and reads the disk
  // it has — which is what every container written until now depends on.
  {
    const one = new A.Disk840({});
    const d1 = disk('aim840', 6464, 160);
    one.insert(d1);
    one.control(0x07);                        // port C bit 3 = 1
    eq('840K: one drive answers whatever the select line says',
       [one.drives, one.media === d1], [1, true]);
  }

  {
    const two = new A.Disk840({ drives: 2 });
    const d1 = disk('aim840', 6464, 160), d2 = disk('aim840', 6464, 160);
    two.insert(d1);
    two.insert(d2, 1);
    eq('840K: the select line picks the disk',
       [two.media === d1, (two.control(0x07), two.media === d1),
        two.media === d2],
       [true, false, true]);

    // Motor and write mode, then a byte at +5 and enough time for the head to
    // reach the slot it goes in.
    two.control(0x0f);                        // port C bit 7 — motor
    two.control(0x0d);                        // port C bit 6 — write mode
    two.write(5, 0x5a, 1000);
    two.read(6, 1000 + 10 * A.Disk840.CYCLES_PER_BYTE);
    eq('840K: a write to D2 lands on D2',
       [d2.isWritten(), d1.isWritten()], [true, false]);

    // And each drive's head stands where that drive left it.
    two.control(0x05);                        // port C bit 2 — step outward
    two.write(9, 0, 2000);                    // step pulse, on D2
    const moved = two.cyl;
    two.control(0x06);                        // back to drive 1
    eq('840K: each drive keeps its own cylinder', [moved, two.cyl], [1, 0]);

    // A logical track is cylinder*2 + side, and the side line goes to both
    // drives — so a track number built from the live line counts off tracks on
    // a drive that is standing still, which is what a copy sweeping D1 looked
    // like on D2. What a drive shows is the side it last worked.
    two.control(0x07);                        // D2 again, and the far side
    two.control(0x09);                        // port C bit 4 — side 1
    const parked = two.trackAt(1);
    two.control(0x06);                        // back to drive 1
    two.control(0x08);                        // side 0, for D1's own track
    eq('840K: an idle drive keeps the track it last worked',
       [parked, two.trackAt(1), two.trackAt(0)], [3, 3, 0]);

    // And it survives a snapshot, including one taken before a drive had a
    // side of its own: those carry the line's, which is what they were under.
    const saved = two.saveState();
    const back = new A.Disk840({ drives: 2 });
    back.loadState(saved);
    const old840 = new A.Disk840({ drives: 2 });
    old840.loadState(Object.assign({}, saved, {
      heads: saved.heads.map((h) => ({ cyl: h.cyl, pos: h.pos,
                                       lastWritePos: h.lastWritePos })) }));
    eq('840K: the side a drive last worked is in the snapshot',
       [back.trackAt(1), old840.trackAt(1)], [3, 2]);
  }
}

// --- undocumented opcodes ---------------------------------------------------
// The Klaus Dormann test covers the official set and says nothing about either
// the undocumented opcodes or anyone's cycle counts. Both matter here: the
// sub-frame interrupt is the Agat's music clock, so an instruction that is a
// few cycles cheap shifts pitch and tempo.
//
// Counted against agat-emulator's own table (cpu/cpu6502.c, from
// oxyron.de/html/opcodes02.html), which carries all 105 of them. The
// read-modify-write group takes the legal read-modify-write counts and pays no
// page-cross penalty: the extra fetch happens whether or not the index carried.
{
  const step = (bytes, setup) => {
    const ram = new Uint8Array(0x10000);
    const cpu = new A.CPU({
      read: (a) => ram[a & 0xffff],
      write: (a, v) => { ram[a & 0xffff] = v & 0xff; },
    });
    ram[0xfffc] = 0x00; ram[0xfffd] = 0x02;
    cpu.reset();
    bytes.forEach((b, i) => { ram[0x0200 + i] = b; });
    if (setup) setup(cpu, ram);
    const c0 = cpu.cycles;
    cpu.step();
    return { cycles: cpu.cycles - c0, cpu: cpu, ram: ram };
  };

  // Every JAM, and only those, stops the CPU. A hole here is an opcode that
  // silently does nothing instead of the undocumented thing a game wanted.
  {
    const jam = [];
    for (let op = 0; op < 256; op++) if (step([op, 0x10, 0x03]).cpu.halted) jam.push(op);
    eq('exactly the twelve JAM opcodes halt', jam.map(hex),
       [0x02, 0x12, 0x22, 0x32, 0x42, 0x52, 0x62, 0x72, 0x92, 0xb2, 0xd2, 0xf2].map(hex));
  }

  // The read-modify-write six, across all seven of their addressing modes.
  {
    const want = { 0x03: 8, 0x07: 5, 0x0f: 6, 0x13: 8, 0x17: 6, 0x1b: 7, 0x1f: 7 };
    const bad = [];
    for (const base of [0x00, 0x20, 0x40, 0x60, 0xc0, 0xe0]) {
      for (const off in want) {
        const op = base | Number(off);
        const got = step([op, 0x10, 0x03]).cycles;
        if (got !== want[off]) bad.push(hex(op) + ' ' + got + '!=' + want[off]);
      }
    }
    eq('SLO RLA SRE RRA DCP ISC cycle counts', bad, []);
  }

  // The rest, mode by mode, so a wrong addressing mode shows up as a wrong count.
  {
    const bad = [], want = {
      0xa7: 3, 0xb7: 4, 0xaf: 4, 0xbf: 4, 0xa3: 6, 0xb3: 5, 0xab: 2,   // LAX
      0x87: 3, 0x97: 4, 0x8f: 4, 0x83: 6,                              // SAX
      0x0b: 2, 0x2b: 2, 0x4b: 2, 0x6b: 2, 0xcb: 2, 0x8b: 2,            // ANC ALR ARR SBX XAA
      0x9b: 5, 0x9c: 5, 0x9e: 5, 0x9f: 5, 0x93: 6, 0xbb: 4,            // TAS SHY SHX AHX LAS
      0x1a: 2, 0x80: 2, 0x04: 3, 0x14: 4, 0x0c: 4, 0x1c: 4,            // the NOPs
    };
    for (const op in want) {
      const got = step([Number(op), 0x10, 0x03]).cycles;
      if (got !== want[op]) bad.push(hex(Number(op)) + ' ' + got + '!=' + want[op]);
    }
    eq('the remaining undocumented cycle counts', bad, []);
  }

  // And that a couple of them actually do the undocumented thing.
  {
    const r = step([0xa7, 0x40], (c, ram) => { ram[0x40] = 0x7f; });
    eq('LAX $40 loads A and X', [r.cpu.a, r.cpu.x], [0x7f, 0x7f]);
    const s = step([0x87, 0x40], (c) => { c.a = 0xf0; c.x = 0x3c; });
    eq('SAX $40 stores A & X', s.ram[0x40], 0x30);
    const t = step([0xcb, 0x10], (c) => { c.a = 0xf0; c.x = 0x3c; });
    eq('SBX #$10 puts (A & X) - imm in X', t.cpu.x, 0x20);
  }
}

// --- the disassembler -------------------------------------------------------
// The table in `src/disasm.js` is a second copy of what `src/cpu6502.js` knows,
// written out the other way round, so the thing worth checking is that the two
// agree. Every one of the 256 lengths is measured against the core: the CPU is
// stepped on the opcode and asked where its PC ended up, which is the number
// of bytes it consumed.
//
// The instructions that move the PC somewhere else are the exceptions, and are
// spelled out. A branch is not one of them: with the flags set so it is not
// taken, it consumes its two bytes and stops there.
{
  const D = A.disasm;
  const step = (bytes, setup) => {
    const ram = new Uint8Array(0x10000);
    const cpu = new A.CPU({
      read: (a) => ram[a & 0xffff],
      write: (a, v) => { ram[a & 0xffff] = v & 0xff; },
    });
    ram[0xfffc] = 0x00; ram[0xfffd] = 0x02;
    cpu.reset();
    bytes.forEach((b, i) => { ram[0x0200 + i] = b; });
    if (setup) setup(cpu, ram);
    cpu.step();
    return cpu;
  };

  // What each of these takes, since its PC ends up somewhere else entirely:
  // JSR and the two JMPs go where they are told, RTS and RTI go back. `BRK` is
  // the deliberate disagreement — the CPU eats the byte after it and the
  // listing does not, for the reason `disasm.js` gives.
  const JUMPS = { 0x20: 3, 0x4c: 3, 0x6c: 3, 0x40: 1, 0x60: 1 };
  const BRK = 0x00;

  {
    const bad = [];
    for (let op = 0; op < 256; op++) {
      const want = D.OPS[op].len;
      let got;
      if (op === BRK) got = 1;
      else if (JUMPS[op] !== undefined) got = JUMPS[op];
      else {
        // A branch falls through under one of these two sets of flags — the
        // four that want a flag clear under the first, the four that want it
        // set under the second — so the shorter of the two is the length.
        // A JAM consumes nothing and halts where it stands.
        const a = step([op, 0x10, 0x03], (c) => { c.p = 0x24; });
        const b = step([op, 0x10, 0x03], (c) => { c.p = 0x24 | 0xc3; });
        got = a.halted ? 1
            : Math.min((a.pc - 0x200) & 0xffff, (b.pc - 0x200) & 0xffff);
      }
      if (got !== want) bad.push(hex(op) + ' ' + D.OPS[op].name + ' ' + got + '!=' + want);
    }
    eq('every opcode is as long as the CPU says it is', bad, []);
  }

  // The undocumented ones are marked, and only those: 151 official
  // instructions, and $EA the only NOP and $E9 the only SBC among them.
  {
    const ok = [];
    for (let op = 0; op < 256; op++) if (!D.OPS[op].ill) ok.push(op);
    eq('151 opcodes are the documented set', ok.length, 151);
    eq('and the NOPs and SBCs that are not documented are not in it',
       [D.OPS[0xea].ill, D.OPS[0x1a].ill, D.OPS[0xe9].ill, D.OPS[0xeb].ill],
       [false, true, false, true]);
    eq('a JAM is one too', [D.OPS[0x02].name, D.OPS[0x02].ill], ['JAM', true]);
  }

  // The modes, as they are written. A branch carries its target rather than
  // its displacement, and it is counted from the instruction after it — $10
  // forward from $4C02 is $4C12, and $F0 is $10 back, which is $4BF2.
  {
    const at = (bytes, base) => D.text(new ctx.Uint8Array(bytes), base).trim();
    eq('an instruction is its address, its own bytes and what it does',
       at([0xbd, 0x00, 0x4c], 0x4c00), '4C00- BD 00 4C  LDA $4C00,X');
    eq('the addressing modes, as an assembler writes them',
       D.text(new ctx.Uint8Array(
         [0xa9, 0x01, 0xa5, 0x02, 0xb5, 0x03, 0xb6, 0x04, 0xa1, 0x05, 0xb1, 0x06,
          0x6c, 0x07, 0x08, 0x0a, 0xea]), 0).split('\n').map((l) => l.slice(16)),
       ['LDA #$01', 'LDA $02', 'LDA $03,X', 'LDX $04,Y', 'LDA ($05,X)',
        'LDA ($06),Y', 'JMP ($0807)', 'ASL A', 'NOP', '']);
    eq('a branch is given the address it goes to',
       [at([0x10, 0x10], 0x4c00), at([0x10, 0xf0], 0x4c00)],
       ['4C00- 10 10     BPL $4C12', '4C00- 10 F0     BPL $4BF2']);
    // A file does not have to end on an instruction boundary, and the bytes
    // left over are still bytes.
    eq('an operand past the end of the file is not an instruction',
       at([0x60, 0xad], 0x4c00), '4C00- 60        RTS\n4C01- AD        ???');
  }
}

// --- the keyboard, and the two boards that draw it --------------------------
// The АГАТ board is a transcription of a photograph, and a transcription is
// exactly the kind of thing that is wrong in one place and looks right. These
// check it against the shipped scancode table rather than against the eye: a
// cap that carries a code nothing sends, or a code with no cap, fails here.
{
  const K = A.keyboard, V = A.keyview;

  // The split of decode() into a pure lookup has to change nothing.
  {
    const back = {};
    for (const name in K.SCAN) back[K.SCAN[name]] = name;
    let same = true;
    for (let layout = 0; layout < 2; layout++) {
      for (const scan in back) {
        for (const mod of [0, 1, 2]) {
          const e = { code: back[scan], shiftKey: mod === 1, ctrlKey: mod === 2 };
          if (K.decode(e, layout) !== K.codeFor(Number(scan), layout, mod)) same = false;
        }
      }
    }
    eq('codeFor and decode agree everywhere', same, true);
  }

  // Which host keys reach a code. The three below are the ones worth pinning:
  // Ч and Ю are unreachable in ЛАТ, and ¤ needs a shift the cap does not show.
  const names = (c) => K.routesTo(c).map(K.routeName).join(', ');
  eq('Ч ($5E) comes from РУС X', names(0x5e),
     'ЛАТ Shift+6, ЛАТ Shift+`, РУС X, РУС Shift+`');
  eq('Ю ($40) comes from РУС .', names(0x40), 'ЛАТ `, ЛАТ Shift+2, РУС `, РУС .');
  eq('¤ ($24) comes from ЛАТ Shift+4', names(0x24), 'ЛАТ Shift+4');
  {
    const stranded = [];
    for (let c = 0x20; c < 0x80; c++) if (!K.routesTo(c).length) stranded.push(hex(c));
    eq('every printable code has some host key', stranded, []);
  }

  // Every legend on the АГАТ board, and every code any plane can produce.
  const caps = new Set();
  let letters = 0, badLetter = 0;
  for (const rows of [V.AGAT_MAIN, V.AGAT_PAD]) {
    for (const r of rows) {
      for (const d of r.keys) {
        for (const k of ['u', 's', 'code']) {
          if (d[k] !== undefined) caps.add(d[k] & 0x7f);
        }
        // A letter cap's two legends are one byte in two character sets, and
        // РЕГ moves between them by exactly $20. That is what lets both fit.
        if (d.u >= 0x40 && d.u <= 0x5f && d.s !== undefined) {
          letters++;
          if (d.s !== d.u + 0x20) badLetter++;
        }
      }
    }
  }
  eq('the letter block is all 32 caps', letters, 32);
  eq('every letter cap is shifted by $20', badLetter, 0);

  // What УПР does to a cap, checked against the plane the host reads rather
  // than against the rule that produced it: for every cap the ЛАТ plane
  // reaches, УПР's fold of $40-$5F is the byte Ctrl on that host key sends.
  // Backquote is the one disagreement — the table gives its ctrl entry to `"`,
  // where the cap is @ — and $5E and $5F have no unshifted ЛАТ key to compare
  // with.
  {
    const back = {};
    for (const n in K.SCAN) {
      const v = K.codeFor(K.SCAN[n], K.LAT, K.NORMAL);
      if (v >= 0 && back[v & 0x7f] === undefined) back[v & 0x7f] = K.SCAN[n];
    }
    const differ = [];
    for (const c of caps) {
      if (c < 0x40 || c > 0x5f || back[c] === undefined) continue;
      const host = K.codeFor(back[c], K.LAT, K.CTRL) & 0xff;
      if (host !== ((V.ctrlCode(c) | 0x80) & 0xff)) differ.push(hex(c));
    }
    eq('УПР folds a cap the way the host ctrl plane folds its key', differ, ['$40']);
    // The two the board itself depends on: $8B has no cap and is drawn on K,
    // and $9B is РЕД's own byte as well as УПР+Ш.
    eq('УПР+К and УПР+Ш', [hex(V.ctrlCode(0x4b)), hex(V.ctrlCode(0x5b))],
       ['$B', '$1B']);
    eq('and capCode names the cap it came from',
       [hex(V.capCode(0x0b)), hex(V.capCode(0x1b))], ['$4B', '$5B']);
  }

  const produced = new Set();
  for (let layout = 0; layout < 2; layout++) {
    for (let mod = 0; mod < 4; mod++) {
      for (let scan = 0; scan < 128; scan++) {
        const v = K.KEYMAP[((layout * 4 + mod) << 7) | scan];
        if (v && K.routesTo(v).length) produced.add(v & 0x7f);
      }
    }
  }
  const orphan = [...produced].filter((c) => !caps.has(c) && !caps.has(V.capCode(c)));
  eq('every code a host key sends lands on a cap', orphan.map(hex), []);
  const unsent = [...caps].filter((c) => !K.routesTo(c).length);
  eq('every АГАТ cap is reachable from the host', unsent.map(hex), []);

  // Caps drawn dead really are dead: ПВТ and the pad's `=` are painted on the
  // machine and send nothing the shipped table carries. РЕД is not one of them —
  // it is the machine's Esc, $9B.
  let dead = 0, wrongDead = 0;
  for (const rows of [V.AGAT_MAIN, V.AGAT_PAD]) {
    for (const r of rows) {
      for (const d of r.keys) {
        if (d.act !== 'none') continue;
        dead++;
        if (d.u !== undefined || d.code !== undefined) wrongDead++;
      }
    }
  }
  eq('two caps send nothing', dead, 2);
  eq('no dead cap secretly carries a code', wrongDead, 0);

  // The PC board is the other half of the answer, so it has to be all of it.
  const drawn = new Set();
  let twice = 0;
  for (const rows of [V.PC_MAIN, V.PC_NAV, V.PC_PAD]) {
    for (const r of rows) {
      for (const d of r.keys) {
        if (d.scan === undefined) continue;
        const key = d.scan + (d.ext ? 256 : 0);
        if (drawn.has(key)) twice++;
        drawn.add(key);
      }
    }
  }
  const want = new Set();
  for (const n in K.SCAN) want.add(K.SCAN[n]);
  for (const n in K.EXT_SCAN) want.add(K.EXT_SCAN[n] + 256);
  eq('the PC board draws no key twice', twice, 0);
  eq('the PC board draws every mapped scancode',
     [...want].filter((s) => !drawn.has(s)).map(hex), []);
  eq('the PC board draws nothing the table does not map',
     [...drawn].filter((s) => !want.has(s)).map(hex), []);
}

// --- the `keys` reference table in the docs ---------------------------------
// AGC.md lists every name `keys` accepts and what each sends when it is not
// remapped. A hundred rows of transcription is exactly the kind of thing that
// rots quietly, so read them back and put every cell through resolveCode — the
// same reader a container's own codes go through — against the shipped table.
{
  const K = A.keyboard;
  const docs = ['AGC.md'].map(
    (f) => [f, fs.readFileSync(path.join(H.ROOT, f), 'utf8')]);

  // The four-plane tables put one key on a row and four cells after it; the
  // tables for keys that send one code whatever the layout put two keys on a
  // row to keep them short. Both start with a name in backticks, and only the
  // cell after a name is read: what a row says about РУС is a layout this
  // cannot see from here.
  const isKey = (s) => /^`\w+`$/.test(s) &&
                       (s.slice(1, -1) in K.SCAN || s.slice(1, -1) in K.EXT_SCAN);
  function rows(text) {
    const out = new Map();
    for (const line of text.split('\n')) {
      if (line.slice(0, 1) !== '|') continue;
      const cells = line.split('|').slice(1, -1).map((s) => s.trim());
      for (let i = 0; i < cells.length - 1; i++) {
        if (isKey(cells[i])) out.set(cells[i].slice(1, -1), cells[i + 1]);
      }
    }
    return out;
  }
  // A cell names the code and then gives it — `Q $51`, `Esc $9B` — so the code
  // is the last word. `—` for a key the table maps nowhere.
  const cell = (v) => v.split(/\s+/).pop().replace(/`/g, '');

  const named = docs.map(([f, text]) => [f, rows(text)]);
  eq('every key the tables map is listed',
     [...Object.keys(K.SCAN), ...Object.keys(K.EXT_SCAN)]
       .filter((k) => !named[0][1].has(k)), []);

  for (const [file, table] of named) {
    const wrong = [];
    for (const [name, text] of table) {
      const ext = name in K.EXT_SCAN;
      const scan = ext ? K.EXT_SCAN[name] : K.SCAN[name];
      const raw = K.KEYMAP[((K.LAT * 4 + (ext ? K.EXT : K.NORMAL)) << 7) | scan];
      const c = cell(text);
      const got = c === '—' ? 0 : K.resolveCode(c);
      // Bit 7, which codeFor sets on everything on its way to $C000, is what
      // two spellings of one code are allowed to differ in: Backquote's `@` is
      // $C0 in the shipped table and Digit2's is $40, and they are the same key.
      if ((got | 0x80) !== (raw | 0x80)) wrong.push(name + ' says ' + c);
    }
    eq(file + ' says what the table sends', wrong, []);
  }
}

// --- .agc containers --------------------------------------------------------
// The format is the only thing here a person is expected to hand-edit, so what
// is pinned is what a hand-written file may rely on: the line shape, that a
// container round-trips, and that a patch is a diff rather than something baked
// into the payload.
async function agcTests() {
  const K = A.keyboard;
  const bytes = new ctx.Uint8Array(200);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) & 0xff;
  const patch = (at, hex, extra) =>
    Object.assign({ at: at, bytes: A.agc.fromHex(hex) }, extra || {});
  // What a rejection said, or that there was not one. Every way a container can
  // be wrong arrives this way now: reading one is a promise, because a payload
  // may be gzipped.
  const why = async (p) => {
    try { await p; return 'no throw'; } catch (e) { return e.message; }
  };

  const lines = A.agc.encode64(bytes);
  eq('base64 wraps at the MIME width', lines.slice(0, -1).map((l) => l.length),
     [76, 76, 76]);
  eq('every base64 line is whole groups',
     lines.filter((l) => l.length % 4).length, 0);
  eq('base64 round-trips', [...A.agc.decode64(lines)], [...bytes]);
  eq('base64 reads back as one string too',
     [...A.agc.decode64(lines.join('\n'))], [...bytes]);

  const src = await A.agc.build({
    title: 'ИГРА', author: 'Кто-то', date: 'circa 1985', url: 'http://x/y',
    notes: 'n', model: 7, ram: 64,
    keys: { KeyW: { code: '^', hint: 'Shoot right' } },
    media: [{ name: 'x.dsk', bytes: bytes, patches: [patch(2, 'AA BB')] }],
  });
  const c = await A.agc.parse(Buffer.from(src, 'utf8'), 'x.agc');
  eq('a container round-trips',
     [c.title, c.author, c.date, c.url, c.notes, c.machine.model, c.machine.ram,
      c.keys.KeyW, c.media.length, c.media[0].name],
     ['ИГРА', 'Кто-то', 'circa 1985', 'http://x/y', 'n', 7, 64,
      { code: '^', hint: 'Shoot right' }, 1, 'x.dsk']);
  {
    const src = JSON.stringify({ agc: 1, machine: { model: 7, slots: {
      5: { card: 'printer-sm6337', paper: 'A3' }, 1: { card: 'printer-sm6337', paper: 'B5' },
      4: { card: 'xram', paper: 'A3' } } }, media: [] });
    const got = (await A.agc.parse(Buffer.from(src, 'utf8'), 'p.agc')).machine.slots;
    eq('a printer\'s entry keeps its paper; another card\'s, or a sheet nobody has, does not',
       [got[5].paper, got[1].paper, got[4].paper], ['A3', undefined, undefined]);
  }
  // A hint is shown and `notes` is not, so a container carrying both has to
  // come back carrying both: the fields say the same kind of thing to two
  // different readers.
  {
    const both = await A.agc.parse(Buffer.from(await A.agc.build({
      notes: 'from a 1989 tape', info: 'A platform game of 1989.',
      hint: 'Starts in РУС.', media: [],
    }), 'utf8'));
    eq('the record, the description and the hint are three fields',
       [both.notes, both.info, both.hint],
       ['from a 1989 tape', 'A platform game of 1989.', 'Starts in РУС.']);
    // `info` is the other shown field and takes the hint's rule with it.
    eq('an info collapses to one paragraph',
       (await A.agc.parse(Buffer.from(await A.agc.build({
         info: '  Written\n\n  in 1989 for the\tAgat-7. ', media: [],
       }), 'utf8'))).info,
       'Written in 1989 for the Agat-7.');
    eq('a container with no info says nothing',
       /"info"/.test(await A.agc.build({ media: [] })), false);
    // One paragraph of plain text: a hand-wrapped hint is one line on the page,
    // so it is one line in the container that was written from it.
    eq('a hint collapses to one line',
       (await A.agc.parse(Buffer.from(await A.agc.build({
         hint: '  Hold\n\n  РЕГ   at the title\tscreen. ', media: [],
       }), 'utf8'))).hint,
       'Hold РЕГ at the title screen.');
    eq('a container with no hint says nothing',
       /"hint"/.test(await A.agc.build({ media: [] })), false);
  }
  // A date is what is known, not a year: "circa 1985" has to survive.
  eq('a date stays as it was written',
     await Promise.all(['1989', 'circa 1985', '1990-92'].map(async (d) =>
       (await A.agc.parse(Buffer.from(await A.agc.build({ date: d, media: [] }),
                                      'utf8'))).date)),
     ['1989', 'circa 1985', '1990-92']);
  eq('the payload is what was packed', [...c.media[0].bytes], [...bytes]);
  eq('patches reach the image the machine runs',
     [c.media[0].payload[1], c.media[0].payload[2], c.media[0].payload[3],
      c.media[0].payload[4]],
     [bytes[1], 0xaa, 0xbb, bytes[4]]);
  eq('patching leaves the packed copy alone',
     [c.media[0].bytes[2], c.media[0].bytes[3]], [bytes[2], bytes[3]]);
  // Unprefixed, because `applyPatches` is also called on its own — by
  // `tools/agc.js` and by the Save button — where there is no container to
  // name. The container's own reader is what adds the name; see below.
  eq('a patch off the end is refused', (() => {
    try { A.agc.applyPatches(bytes, [patch(199, 'AABB')]); return 'no'; }
    catch (e) { return 'threw'; }
  })(), 'threw');

  // The three encodings a record may be written in. A hand-written file uses
  // hex; a rewritten sector arrives as base64 or gzipped, and all of them have
  // to mean the same thing. `decodeBytes` is what every payload and every patch
  // is read through, so this is that one place tested once.
  {
    const two = new ctx.Uint8Array([0xaa, 0xbb]);
    const b64 = A.agc.encode64(two);
    const gz = A.agc.encode64(await A.gzip(two));
    const read = async (rec) => [...await A.agc.decodeBytes(rec, 'patch at 2')];
    eq('hex, base64 and gz all say the same bytes',
       [await read({ hex: 'AA BB' }), await read({ data: b64 }),
        await read({ data: b64.join('\n') }), await read({ gz: gz })],
       [[0xaa, 0xbb], [0xaa, 0xbb], [0xaa, 0xbb], [0xaa, 0xbb]]);
    eq('a record that gives two encodings is refused',
       await why(A.agc.decodeBytes({ hex: 'AABB', data: b64 }, 'patch at 2')),
       'patch at 2 gives hex and data — a record carries one of them');
    eq('a record that gives none is refused',
       await why(A.agc.decodeBytes({}, 'patch at 2')),
       'patch at 2 gives none of hex, data or gz');
    eq('a gz field that is not gzip says so',
       await why(A.agc.decodeBytes({ gz: A.agc.encode64(bytes) }, 'patch at 2')),
       'patch at 2: the gz is not valid gzip');
  }

  // Which encoding the writer reaches for, which is the whole rule: hex while a
  // person can read the bytes, then whichever of the two base64 forms is
  // smaller by `GAIN`. Dense bytes do not clear that bar and empty ones clear
  // it by a mile, which is why a poke stays readable and a disk gets small.
  {
    const dense = (n) => bytes.slice(0, n);
    const empty = (n) => new ctx.Uint8Array(n);
    const pick = async (b, opts) =>
      Object.keys(await A.agc.encodeBytes(b, opts || { hex: true }))[0];
    eq('a patch that can be read stays hex', await pick(dense(32)), 'hex');
    eq('one byte more goes to base64', await pick(dense(33)), 'data');
    eq('a payload is never hex, however short', await pick(dense(32), {}), 'data');
    eq('bytes that gzip cannot help stay base64', await pick(dense(200)), 'data');
    eq('an empty sector is worth compressing', await pick(empty(256)), 'gz');
    eq('and so is a track of them', await pick(empty(4096)), 'gz');
    // The two overrides, which are `agc.js --plain` and `agc.js --gz`.
    eq('gz: false keeps a payload readable whatever it costs',
       await pick(empty(4096), { gz: false }), 'data');
    eq('gz: true compresses one that has not earned it',
       await pick(dense(200), { gz: true, hex: true }), 'gz');
  }

  // The differ says where the changes are and nothing about how they are
  // written: one encoder decides that, for a patch and a payload alike.
  {
    const changed = (n) => {
      const mod = new ctx.Uint8Array(bytes);
      for (let i = 0; i < n; i++) mod[10 + i] = ~bytes[10 + i] & 0xff;
      return mod;
    };
    const small = changed(32), big = changed(33);
    eq('the differ hands back bytes, not an encoding',
       A.agc.diff(bytes, small).map((p) => [p.at, [...p.bytes].length]),
       [[10, 32]]);
    eq('and says what changed', [
      [...A.agc.applyPatches(bytes, A.agc.diff(bytes, small))],
      [...A.agc.applyPatches(bytes, A.agc.diff(bytes, big))]],
      [[...small], [...big]]);
    const written = async (mod) => Object.keys(JSON.parse(await A.agc.build({
      media: [{ name: 'x.dsk', bytes: bytes, patches: A.agc.diff(bytes, mod) }],
    })).media[0].patches[0]).join('+');
    eq('a small change is written as hex and a bigger one as base64',
       [await written(small), await written(big)], ['at+hex', 'at+data']);
    eq('the writer wraps base64 to the width it is given',
       JSON.parse(await A.agc.build({ width: 8, media: [{ name: 'x', bytes: bytes }] }))
         .media[0].data.map((l) => l.length),
       [8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
        8, 8, 8, 8, 8, 8, 8, 8, 8, 4]);
    eq('a base64 patch survives being written and read back', await (async () => {
      const file = await A.agc.build({ media: [{ name: 'x.dsk', bytes: bytes,
                                                 patches: A.agc.diff(bytes, big) }] });
      const m = (await A.agc.parse(Buffer.from(file, 'utf8'), 'x.agc')).media[0];
      return [[...m.bytes], [...m.payload]];
    })(), [[...bytes], [...big]]);
  }

  // Compression, end to end: what it costs and that it round-trips. A disk
  // image is mostly empty, which is the whole reason any of this pays.
  {
    const disk = new ctx.Uint8Array(4096);
    for (let i = 0; i < 512; i++) disk[i] = (i * 11) & 0xff;
    const file = await A.agc.build({ media: [{ name: 'x.dsk', bytes: disk }] });
    const back = await A.agc.parse(Buffer.from(file, 'utf8'), 'x.agc');
    eq('a compressible payload is written as gz', /"gz":/.test(file), true);
    eq('and reads back byte for byte', [...back.media[0].payload], [...disk]);
    eq('and is a fraction of the size',
       file.length < (await A.agc.build({ gz: false,
                                          media: [{ name: 'x.dsk', bytes: disk }] })
                     ).length / 4, true);
    // There is one version, and everything the writer can emit is in it:
    // whether a payload or a patch was compressed is visible in the field it
    // landed in, and nothing has to be told apart by number.
    const stamp = async (spec) => JSON.parse(await A.agc.build(spec)).agc;
    eq('every container is written as agc 1',
       [await stamp({ media: [] }),
        await stamp({ media: [{ name: 'x', bytes: bytes }] }),
        await stamp({ gz: false, media: [{ name: 'x', bytes: disk }] }),
        await stamp({ media: [{ name: 'x', bytes: disk }] }),
        await stamp({ media: [{ name: 'x', bytes: bytes,
                                patches: [{ at: 0, bytes: new ctx.Uint8Array(64) }] }] })],
       [1, 1, 1, 1, 1]);
    eq('and reads back as the version it was written as', back.version, 1);
  }

  // What a save writes back. Appending each save's difference to the list is
  // what a container carrying a change *and its undo* comes from — two records
  // at one address that cancel — so the plain part of the list is recomputed
  // against the finished image instead, and only an annotated record is kept.
  {
    const orig = new ctx.Uint8Array(64);
    for (let i = 0; i < orig.length; i++) orig[i] = i;
    const at = (a, hex, extra) =>
      Object.assign({ at: a, bytes: A.agc.fromHex(hex) }, extra || {});
    const shape = (list) => list.map((p) =>
      [p.at, A.agc.toHex(p.bytes), p.why || ''].join(' ').trim());
    // A change and its undo: the image is back where it started, so there is
    // nothing left to say about it.
    eq('a plain patch and its undo come to nothing',
       A.agc.repatch(orig, [at(8, 'FF FF'), at(8, '08 09')], orig), []);
    eq('one change is one record',
       shape(A.agc.repatch(orig, [], A.agc.applyPatches(orig, [at(8, 'FF FF')]))),
       ['8 FF FF']);
    // Two plain records at one address are one record afterwards, whatever
    // order they went on in.
    eq('overlapping plain patches merge to the last write',
       shape(A.agc.repatch(orig, [at(8, 'FF FF'), at(8, 'AA BB')],
                           A.agc.applyPatches(orig, [at(8, 'FF FF'), at(8, 'AA BB')]))),
       ['8 AA BB']);
    // An annotated record is documentation. It is kept exactly, and the
    // difference is taken against an image with it already applied.
    {
      const notes = [at(8, 'FF FF', { why: 'the check' }), at(20, 'AA BB')];
      const final = A.agc.applyPatches(orig, notes);
      const got = A.agc.repatch(orig, notes, final);
      eq('an annotated patch survives a save and a plain one is recomputed',
         shape(got), ['8 FF FF the check', '20 AA BB']);
      eq('and the list still rebuilds the image',
         [...A.agc.applyPatches(orig, got)], [...final]);
      eq('saving again changes nothing',
         shape(A.agc.repatch(orig, got, final)), shape(got));
    }
    // The kept records move to the front, so the case that has to hold is a
    // written byte landing on top of an annotated one: the note stays, and the
    // recomputed difference carries what the disk now says.
    {
      const list = [at(8, 'FF FF', { why: 'the check' }), at(8, '11 22')];
      const final = A.agc.applyPatches(orig, list);
      const got = A.agc.repatch(orig, list, final);
      eq('a write over an annotated patch keeps the note and wins',
         shape(got), ['8 FF FF the check', '8 11 22']);
      eq('and that list rebuilds the image too',
         [...A.agc.applyPatches(orig, got)], [...final]);
    }
    eq('an annotated record is the one with a key of its own',
       [A.agc.isAnnotated(at(0, 'AA')), A.agc.isAnnotated(at(0, 'AA', { why: 'x' }))],
       [false, true]);
  }

  // A container is hand-edited, so a reader that drops what it does not
  // understand will eventually eat somebody's note about a patch.
  {
    const file = await A.agc.build({
      media: [{ name: 'x.dsk', bytes: bytes,
                patches: [patch(2, 'AA BB', { note: 'the JMP that skips the check' })] }],
    });
    const rec = JSON.parse(file).media[0].patches[0];
    eq('an unknown key on a patch is kept, after the bytes',
       Object.keys(rec).join('+'), 'at+hex+note');
    const re = await A.agc.parse(Buffer.from(file, 'utf8'), 'x.agc');
    eq('and survives being read back', re.media[0].patches[0].note,
       'the JMP that skips the check');
    eq('a second save still carries it',
       JSON.parse(await A.agc.build({ media: re.media }))
         .media[0].patches[0].note, 'the JMP that skips the check');
  }

  // What a broken container says is the whole of what the page can show, so it
  // has to name the file to open and the entry inside it to look at. Written
  // out by hand rather than built, because a file that will not read is not one
  // the writer would have produced.
  {
    const broken = (m) => Buffer.from(JSON.stringify({ agc: 1, media: [m] }), 'utf8');
    const bad = (b) => why(A.agc.parse(b, 'RISE.agc'));
    eq('an entry that will not decode names the file and the entry',
       await bad(broken({ name: 'game.dsk', data: 'not base64!!' })),
       'RISE.agc: media 0 (game.dsk): the data is not valid base64');
    eq('a patch off the end names the file and the entry',
       await bad(broken({ name: 'side2.dsk', data: A.agc.encode64(bytes),
                          patches: [{ at: 199, hex: 'AABB' }] })),
       'RISE.agc: media 0 (side2.dsk): patch at 199 (2 bytes) falls outside a ' +
       '200-byte image');
    eq('a patch that will not decode names the file and the entry',
       await bad(broken({ name: 'side2.dsk', data: A.agc.encode64(bytes),
                          patches: [{ at: 4, data: 'not base64!!' }] })),
       'RISE.agc: media 0 (side2.dsk): patch at 4: the data is not valid base64');
    eq('an entry with nothing in it is named the same way',
       await bad(broken({ name: 'game.dsk' })),
       'RISE.agc: media 0 (game.dsk) has no data');
    eq('an unnamed entry is still placed by its number',
       await bad(broken({ data: 'not base64!!' })),
       'RISE.agc: media 0: the data is not valid base64');
  }

  eq('a disk is not a container', await A.agc.parse(bytes, 'x.dsk'), null);
  eq('other JSON is not a container',
     await A.agc.parse(Buffer.from('{"hello":1}', 'utf8'), 'x.json'), null);
  eq('a broken container says so rather than passing for a disk',
     await why(A.agc.parse(Buffer.from('{"agc": 1, ', 'utf8'), 'x.agc')) !== 'no throw',
     true);
  // The one thing the version is still for: a file this cannot read is refused
  // rather than read as far as it goes.
  eq('a container from a newer emulator is refused',
     await why(A.agc.parse(Buffer.from('{"agc": 2}', 'utf8'), 'next.agc')),
     'next.agc: made by a newer emulator (agc 2, this reads 1)');
  // The sniffer answers for every file dropped on the page and cannot wait for
  // a payload to inflate, so it asks the cheap question and the loader reads it.
  // The version key is conventionally first and only conventionally: a
  // hand-edited container that puts its media above it is still one.
  eq('the sniffer picks a container out without reading it',
     [A.sniff(Buffer.from(src, 'utf8'), 'x.agc').kind,
      A.sniff(bytes, 'x.dsk').kind === 'agc',
      A.sniff(Buffer.from('{ "media": [], "notes": "' + 'x'.repeat(8000) +
                          '", "agc": 1 }', 'utf8'), 'late.agc').kind],
     ['agc', false, 'agc']);

  // How a code may be written in `keys`. The character form is the one worth
  // having: `"^"` is what a game's instructions say, not `$5E`.
  eq('codes resolve from every form they may be written in',
     ['^', '$5E', '0x5e', 'Up', '↑', 'Ю', 'Space', 'nonsense']
       .map(K.resolveCode),
     [0x5e, 0x5e, 0x5e, 0x99, 0x99, 0x60, 0x20, -1]);

  // `respec` is the bridge every editor crosses: `parse` flattens the machine
  // into `machine` and `build` wants it spread across the spec, and a caller
  // that spells the crossing out by hand is a caller that will one day spell
  // one field short. What is pinned is that nothing is dropped — including the
  // fields nothing edits, which are exactly the ones a hand-written bridge
  // forgets.
  {
    const disk = new ctx.Uint8Array(1024);
    const src2 = await A.agc.build({
      title: 'T', author: 'A', date: '1989', url: 'u', notes: 'n',
      info: 'i', hint: 'h', model: 9, ram: 128, monitor: 'gray',
      boot: 'slot:6', slots: { 4: { card: 'xram', ram: 64 } },
      keys: { KeyW: '^' }, controls: { Play: { '^': 'Shoot' } },
      state: { of: 'the machine' },
      media: [{ name: 'a.dsk', bytes: disk, patches: [patch(0, 'A9 60', { why: 'a note' })],
                mount: 'fdd140:2', writable: true }],
    });
    const one = await A.agc.parse(Buffer.from(src2, 'utf8'), 'x.agc');
    const two = await A.agc.parse(
      Buffer.from(await A.agc.build(A.agc.respec(one)), 'utf8'), 'x.agc');
    for (const k of ['title', 'author', 'date', 'url', 'notes', 'info', 'hint']) {
      eq('respec carries ' + k, two[k], one[k]);
    }
    eq('respec carries the machine', two.machine, one.machine);
    eq('respec carries the keys and the controls',
       [two.keys, two.controls], [one.keys, one.controls]);
    eq('respec carries a state snapshot nothing here understands',
       two.state, one.state);
    eq('respec carries where a medium goes and whether it may be written',
       [two.media[0].mount, two.media[0].writable], ['fdd140:2', true]);
    eq('respec keeps the payload as it was packed, not as it ran',
       [...two.media[0].bytes], [...one.media[0].bytes]);
    eq('respec keeps a patch and the note on it',
       [two.media[0].patches[0].at, two.media[0].patches[0].why], [0, 'a note']);

    // The Agat-9's own size where the container names none. The writer used to
    // put the Agat-7's 64 there, which is a smaller machine than the one it was
    // handed.
    const nine = JSON.parse(await A.agc.build({ model: 9, media: [] }));
    const seven = JSON.parse(await A.agc.build({ model: 7, media: [] }));
    eq('a machine that names no size gets its model\'s own',
       [nine.machine.ram, seven.machine.ram], [128, 64]);
  }

  // `reorder` is what keeps a save out of the way of whoever arranged the file.
  // A container is meant to be hand-edited, and an editor that changes one
  // field and shuffles the rest makes a diff nobody can read.
  {
    const doc = '{"agc":1,"media":[],"title":"T","machine":{"model":7,"ram":64}}';
    const had = ['agc', 'media', 'title', 'machine'];
    eq('the fields come back in the order the file had them',
       Object.keys(JSON.parse(A.agc.reorder(doc, had))), had);
    // A field the file did not have goes where the documented order puts it,
    // relative to whatever of that order survives around it.
    eq('a field the file did not have lands where it belongs',
       Object.keys(JSON.parse(A.agc.reorder(
         '{"agc":1,"title":"T","author":"A","media":[]}',
         ['agc', 'title', 'media']))),
       ['agc', 'title', 'author', 'media']);
    eq('a file with no order of its own is left in the documented one',
       A.agc.reorder(doc, []), doc);
    eq('and an order naming fields that are gone skips them',
       Object.keys(JSON.parse(A.agc.reorder(doc, ['url', 'agc', 'notes', 'media']))),
       ['agc', 'media', 'title', 'machine']);
  }
}

// --- the keyboard remap -----------------------------------------------------
// A container puts a code on a host key. The remap is a layer in front of the
// shipped table, not an edit to it, and it captures the key in every plane —
// so a movement key does not turn into something else under a held РЕГ.
{
  const K = A.keyboard;
  const names = (c) => K.routesTo(c).map(K.routeName).join(', ');

  const r = K.setRemap({ KeyW: '^', ArrowUp: 'Esc', KeyZZ: '^', KeyX: 'nope' });
  eq('setRemap names what it could not use', [r.ok, r.bad],
     [2, ['KeyZZ → ^', 'KeyX → nope']]);
  eq('a remapped key sends its code in every plane',
     [K.codeFor(0x11, 0, 0), K.codeFor(0x11, 1, 1), K.codeFor(0x11, 1, 2)],
     [0xde, 0xde, 0xde]);
  eq('its neighbors are untouched', K.codeFor(0x12, 0, 0), 0xc5);
  // Scancode $48 is Numpad8 and, with an E0 in front of it, ↑. Remapping one
  // must not take the other: they are the same number in different planes.
  eq('an ext remap captures only the ext plane',
     [K.codeFor(0x48, 0, 3), K.codeFor(0x48, 0, 0)], [0x9b, 0x91]);

  eq('the remapped key reaches its new code', names(0x5e),
     'ЛАТ Shift+6, ЛАТ Shift+`, РУС X, РУС Shift+`, W (remap)');
  eq('and no longer reaches its old one', names(0x57), 'РУС D');

  // The long form says what the key is for, and that is what the board's
  // tooltip should read out — "which key is ^" is rarely the real question.
  K.setRemap({ KeyW: { code: '^', hint: 'Shoot right' } });
  eq('a hinted remap says what the key does',
     names(0x5e).split(', ').pop(), 'W (Shoot right)');
  eq('a hinted remap still sends the code', K.codeFor(0x11, 1, 1), 0xde);

  K.setRemap(null);
  eq('dropping the remap restores the table',
     [names(0x57), K.codeFor(0x11, 0, 0), K.codeFor(0x48, 0, 3)],
     ['ЛАТ W, РУС D', 0xd7, 0x99]);
}

// --- keys declared without a code -------------------------------------------
// An entry with no code says "the program uses this key as it is". It must be
// exactly as inert as no entry at all — the whole point is that a game whose
// keys need no remapping can still name them — while still counting as one of
// this program's keys, which is what the winnowed board is drawn from.
{
  const K = A.keyboard, V = A.keyview;
  const names = (c) => K.routesTo(c).map(K.routeName).join(', ');

  const r = K.setRemap({
    Space: { hint: 'Jump' }, ArrowUp: null, KeyW: { code: '^', hint: 'Shoot' },
    KeyQQ: null,
  });
  eq('a declared key counts, without counting as a remap',
     [r.ok, r.remapped, r.bad], [3, 1, ['KeyQQ']]);
  eq('and sends exactly what the table always had',
     [K.codeFor(0x39, 0, 0), K.codeFor(0x39, 1, 1), K.codeFor(0x48, 0, 3)],
     [0xa0, 0xa0, 0x99]);
  // The hint rides on the routes the table already had, in every plane the key
  // has one: it says what the key is for, and the key is the same key shifted.
  eq('a declared key keeps its layout and gains its hint', names(0x20),
     'ЛАТ Space (Jump), ЛАТ Shift+Space (Jump), ЛАТ Ctrl+Space (Jump), ' +
     'РУС Space (Jump), РУС Shift+Space (Jump), РУС Ctrl+Space (Jump)');
  eq('a declaration with nothing to say adds nothing', names(0x99),
     'ЛАТ Ctrl+Y, ↑, PgUp, РУС Ctrl+Y');

  // Which caps the "only mapped keys" board keeps, block by block. Space is its
  // own cap, ↑ is the machine's own arrow, and W is remapped to $5E, so the cap
  // kept for it is the ^/Ч one — where the code lands on the Agat's board, not
  // where the finger goes.
  const name = (d) => d.cap !== undefined ? d.cap
    : hex(d.u) + ' ' + V.CHAR[d.u] + (d.s === undefined ? '' : '/' + V.CHAR[d.s]);
  const kept = (layout) => {
    const used = V.capsUsed(K.usedCodes(layout));
    return V.VIEWS.used.map((rows) => {
      const whole = rows.some((row) => row.keys.some((d) => V.keeps(d, used)));
      const out = [];
      for (const row of rows) {
        for (const d of row.keys) {
          if (rows.whole ? !whole : !V.keeps(d, used)) continue;
          out.push(name(d));
        }
      }
      return out;
    });
  };
  eq('the winnowed board keeps the codes the keys reach, and no others',
     kept(K.LAT), [['$5E ^/Ч', 'ПРОБЕЛ'], ['↑', '←', '↓', '→'], []]);
  eq('a remapped cap is the same one in either layout', kept(K.RUS),
     [['$5E ^/Ч', 'ПРОБЕЛ'], ['↑', '←', '↓', '→'], []]);

  // The arrow cluster is whole or nothing: on the machine ↑ is held over ↓ by
  // ПВТ and РЕД, which this board does not draw, so a cluster missing one of its
  // four would be a hole rather than a shape.
  K.setRemap({ ArrowLeft: null });
  eq('one arrow brings the whole cluster', kept(K.LAT)[1], ['↑', '←', '↓', '→']);
  K.setRemap({ KeyA: { hint: 'Left' } });
  eq('and no arrow brings none of it', kept(K.LAT)[1], []);

  // A key declared as-is is a different cap in the other layout, because that
  // is what the machine does with it: the board has to be re-winnowed on ЛАТ/РУС
  // rather than worked out once. A is the A/А cap in ЛАТ and the F/Ф cap in РУС,
  // which is JCUKEN putting Ф where the finger already is.
  eq('a declared key follows the layout to another cap',
     [kept(K.LAT)[0], kept(K.RUS)[0]], [['$41 A/А'], ['$46 F/Ф']]);

  // The controls are the board's, not the program's, so the winnowed board draws
  // none of them — on a phone they were most of what was on the screen — with
  // one exception it cannot do without. A cap named on both legends can only
  // send the unshifted one by itself, so one РЕГ is carried, and plan() draws it
  // only when some cap is in that position.
  const acts = [];
  for (const rows of V.VIEWS.used)
    for (const row of rows)
      for (const d of row.keys) if (d.act) acts.push(d.act + ' ' + d.cap);
  eq('the winnowed board carries one control, and it is a register', acts,
     ['shift РЕГ']);

  // What a touch on a kept cap sends. $8B has no cap of its own on this machine
  // — it is УПР+K — so it is drawn on the K cap, and that cap has to send $8B
  // rather than the K it is painted with, since this board draws no УПР either.
  const kept1 = (used) => V.VIEWS.used[0].reduce((f, row) =>
    f || row.keys.filter((d) => V.keeps(d, used))[0], null);
  K.setRemap({ KeyK: { code: '$8B', hint: 'Ctrl-K' } });
  {
    const used = V.capsUsed(K.usedCodes(K.LAT));
    const cap = kept1(used);
    eq('a cap standing in for a code sends that code, not its own legend',
       [name(cap), hex(V.keeps(cap, used))], ['$4B K/К', '$8B']);
    // The half is kept for $8B, not for the K printed on it, so there is a code
    // on the cap and still nothing to underline.
    eq('and the half it is kept on is not a legend the program reads',
       V.kept(cap, used), { u: 0x8b, s: 0 });
  }

  // Esc is $9B, and on this machine $9B is the РЕД cap's own byte rather than
  // the УПР+Ш that also produces it. So it lands on РЕД, and `[` is untouched.
  K.setRemap({ Escape: { hint: 'Menu: Back' } });
  {
    const used = V.capsUsed(K.usedCodes(K.LAT));
    const cap = kept1(used);
    eq('Esc is kept on РЕД, not on the cap УПР would make it from',
       [name(cap), hex(V.keeps(cap, used))], ['РЕД', '$9B']);
    eq('and no other cap is kept for it',
       V.VIEWS.used[0].reduce((n, row) =>
         n + row.keys.filter((d) => V.keeps(d, used)).length, 0), 1);
  }

  // Both legends of one cap, which is Rise Out's two cheats on the K key. The
  // cap is kept once and marked twice; what a touch sends is still the unshifted
  // one, because this board has no РЕГ to hold.
  K.setRemap({ KeyK: { code: 'K' }, KeyL: { code: 'К' } });
  {
    const used = V.capsUsed(K.usedCodes(K.LAT));
    const cap = kept1(used);
    eq('a cap named on both halves reports both', [name(cap), V.kept(cap, used)],
       ['$4B K/К', { u: 0x4b, s: 0x6b }]);
    eq('and a touch still sends the unshifted one', hex(V.keeps(cap, used)), '$4B');
  }

  K.setRemap(null);
  eq('with no container there is nothing to winnow by', K.usedCodes(K.LAT), null);
  eq('and no keys to count', K.keyCount(), 0);
}

// --- the controls -----------------------------------------------------------
//
// `keys` is indexed by host scancode; `controls` by Agat code. The second is
// what a player asks — what does the program read, and what for — and it is the
// only one of the two that can be grouped, drawn as a card and used to cut the
// board down to one part of a game.
{
  const K = A.keyboard, V = A.keyview;

  const r = K.setControls({
    Play: { 'Up Down Left Right': 'Движение', Space: true, '^': 'Выстрел' },
    Cheats: { K: 'Самоубийство', 'К': 'Конец игры', 'Ъ+': 'not a code' },
    Empty: 'not a group',
  });
  eq('setControls counts rows and groups, and names what it could not use',
     [r.rows, r.groups, r.bad], [5, 2, ['Cheats: Ъ+', 'Empty']]);

  // File order, both ways down: the groups as the container lists them and the
  // rows as the group lists them. A row is one or more codes sharing a label, so
  // the four arrows are one line rather than four.
  eq('groups and rows keep the order the file gave them',
     K.controlGroups().map((g) => [g.name, g.rows.map((w) => w.codes.map(hex).join(' '))]),
     [['Play', ['$99 $9A $88 $95', '$20', '$5E']],
      ['Cheats', ['$4B', '$6B']]]);

  // There is no combination to write. РЕГ adds $20 across the letter block, so
  // what a person calls РЕГ+К is one byte, and one byte is what the encoder puts
  // in $C000 — `"К"` and `"$6B"` are the same control.
  eq('РЕГ+К is a code like any other',
     [K.resolveCode('К'), K.resolveCode('$6B')], [0x6b, 0x6b]);
  eq('and the two halves of one cap are two different controls',
     [K.controlLabel(0x4b), K.controlLabel(0x6b)], ['Самоубийство', 'Конец игры']);
  eq('a control with no label is still a control', K.controlLabel(0x20), '');

  // The KeyboardEvent.code spellings resolve too. `keys` and `controls` have
  // left-hand sides that look alike and are not, and an author carrying the
  // habit across from one to the other means the code.
  eq('the host spellings of the named codes resolve as the codes',
     ['Escape', 'ArrowUp', 'Esc', 'Up'].map(K.resolveCode), [0x9b, 0x99, 0x9b, 0x99]);
  // Printed with the machine's own cap legend where the machine has a cap, so
  // that the panel and the board beside it name the same key: $9B is Esc on the
  // host and РЕД here.
  eq('and a code is printable whether or not it has a glyph',
     [0x99, 0x20, 0x5e, 0x6b, 0x9b].map(K.codeName), ['↑', 'ПРОБЕЛ', '^', 'К', 'РЕД']);

  // What the board is winnowed by. Controls and keys are one set — a container
  // may say it either way, or both — but naming a group is asking for that group
  // alone, since the keys block is the program's whole set and folding it back
  // in would undo the narrowing.
  const codes = (t) => (t || []).map((v) => v && hex(v)).filter(Boolean).sort();
  K.setRemap({ KeyW: { code: '^' }, Space: null });
  eq('the board is winnowed by the controls and the keys together',
     codes(K.usedCodes(K.LAT)), ['$20', '$4B', '$5E', '$6B', '$88', '$95', '$99', '$9A']);
  eq('a group is exactly itself', codes(K.usedCodes(K.LAT, 'Cheats')), ['$4B', '$6B']);
  eq('a group nobody declared narrows to nothing at all',
     K.usedCodes(K.LAT, 'Nope'), null);

  // K and К are the two legends of one cap, so the winnowed board draws that one
  // cap for both — but a cap sends one byte, and this board draws no РЕГ. The
  // unshifted half wins, and the shifted control cannot be tapped. It types
  // fine: ЛАТ Shift+K, and the full АГАТ board has a РЕГ cap to latch.
  {
    const used = V.capsUsed(K.usedCodes(K.LAT, 'Cheats'));
    const cap = { u: 0x4b, s: 0x6b, up: 's' };
    eq('two controls on one cap leave only the unshifted one tappable',
       hex(V.keeps(cap, used)), '$4B');
  }

  K.setControls(null);
  eq('with the controls gone the keys still winnow the board',
     codes(K.usedCodes(K.LAT)), ['$20', '$5E']);
  eq('and no controls to count', [K.controlCount(), K.controlGroups()], [0, null]);
  K.setRemap(null);
}

// --- .fil -------------------------------------------------------------------
{
  const fil = path.join(H.ROOT, 'examples', 'snake.fil');
  if (fs.existsSync(fil)) {
    const s = sniffImage(fil);
    eq('fil sniff', [s.kind, s.loadAddr, s.length, s.filName],
       ['fil', 0x2000, 3874, 'SNAKE']);
  } else {
    console.log('skip: fil (no examples/snake.fil)');
  }
}

// --- the empty game port ----------------------------------------------------
// joystick/joystick.c's `joy_button_none` and `joy_status_none`: with nothing
// plugged in the buttons idle high and the one-shots never expire. Alice в
// стране чудес reads both, and a port that answers $00 on the buttons or times
// out at mid-scale is a centered joystick to it — so it takes the controls and
// stops reading the keyboard.
{
  H.loadRoms(ctx).then((roms) => {
    const m = H.makeMachine(ctx, roms, { model: 9 });
    m.reset();
    eq('both buttons idle high', [m.read(0xc061), m.read(0xc062)], [0x80, 0x80]);
    // The one-shot, sampled the way the probe at $98CF does: trigger, then read
    // until bit 7 drops. A fitted stick drops within a couple of thousand
    // cycles at mid-scale; an empty port is still high a whole frame later.
    m.read(0xc070);
    const high = (dt) => {
      m.cpu.cycles += dt;
      return (m.read(0xc064) & 0x80) !== 0 && (m.read(0xc065) & 0x80) !== 0;
    };
    eq('the one-shots are high right after the trigger', high(0), true);
    eq('and still high past any real timing', high(20000), true);
    eq('and past a whole frame of it', high(1000000), true);
    // $C063 is the layout indicator and shares the page; it is not the port.
    eq('the layout indicator is untouched by all that', m.read(0xc063), 0xc0);
  }).catch((e) => { console.error(e); fail++; });
}

// --- Apple video on the Agat-9 ----------------------------------------------
// Both rules are videoprocs.c's. A lone hires dot is colored by the column it
// lands in and by bit 7 of its byte; two in a row read as white. And the
// character set an Apple program writes is not the Agat-9 font's, so the
// inverse and flashing halves below $80 fold onto the font's own $80 block.
{
  // A machine as the painters read one: physical RAM, an identity map, and the
  // palette register a text mode takes its pair from.
  const stub = (bytes) => {
    const ram = new ctx.Uint8Array(0x8000);
    for (const [a, val] of bytes) ram[a] = val;
    return { ram, phys: (a) => a, palette: { cur: { c2: [0, 15] } } };
  };
  const font = new ctx.Uint8Array(2048);
  font[0xa8 * 8] = 0x40;                       // leftmost dot of glyph $A8, row 0
  const v = new A.Video(font, A.monitorPalette(), { m0: 0x40 });
  const dots = (bytes, n) => {
    v.idx.fill(0);
    v.appleHires(stub(bytes), 0, 1, false);
    return Array.from(v.idx.slice(0, n));
  };
  const HGR = 0x2000;

  eq('a lone hires dot in an even column is violet',
     dots([[HGR, 0x01]], 3), [5, 0, 0]);
  eq('and in an odd column green', dots([[HGR, 0x02]], 3), [0, 10, 0]);
  eq('bit 7 shifts the pair to cyan', dots([[HGR, 0x81]], 3), [6, 0, 0]);
  eq('and to red', dots([[HGR, 0x82]], 3), [0, 9, 0]);
  eq('two dots side by side are white', dots([[HGR, 0x03]], 3), [15, 15, 0]);
  // The neighbour that whitens a dot is the next byte's when the dot is the
  // seventh, which is the whole reason the row is unpacked before it is painted.
  eq('across the byte boundary too',
     dots([[HGR, 0x40], [HGR + 1, 0x01]], 9), [0, 0, 0, 0, 0, 0, 15, 15, 0]);
  eq('a lone dot in the next byte keeps its column parity',
     dots([[HGR + 1, 0x01]], 9), [0, 0, 0, 0, 0, 0, 0, 10, 0]);

  const chars = (ch) => {
    v.idx.fill(0);
    v.appleText(stub([[0x400, ch]]), 0, 1, false);
    return Array.from(v.idx.slice(0, 7));
  };
  const ON = [15, 0, 0, 0, 0, 0, 0], OFF = [0, 15, 15, 15, 15, 15, 15];
  eq('$A8 is the font glyph it names', chars(0xa8), ON);
  eq('$68 folds onto the same glyph', chars(0x68), ON);
  eq('$28 folds there too, and is inverse', chars(0x28), OFF);
  v.flash = true;
  eq('$68 is the flashing half', chars(0x68), OFF);
  eq('$A8 is not', chars(0xa8), ON);
  v.flash = false;
  // The fold stops at $80: normal video reaches the font unchanged, which is
  // the only way the $80 block's own two glyphs — `·` at $9E and `Ё` at $9F —
  // are ever asked for. $C0-$DF carries `^` and `_` in their place.
  font[0x9f * 8] = 0x40;
  eq('$9F is the font glyph it names, not $DF', chars(0x9f), ON);
  eq('and inverse $1F reaches it', chars(0x1f), OFF);
  font[0x9f * 8] = 0;
}

// --- the font/mask pairing --------------------------------------------------
// Agat-7 glyphs live in bits 7..1, Agat-9 in bits 6..0. Pairing a font with the
// wrong mask shifts every character and is maddening to spot on screen.
{
  H.loadRoms(ctx).then(async (roms) => {
    const row = (font, ch, r, m0) => {
      let s = '', m = m0;
      for (let k = 0; k < 7; k++, m >>= 1) s += (font[ch * 8 + r] & m) ? '#' : '.';
      return s;
    };
    eq('agathe7 $C1 row0 @ m0=$80', row(roms.font7, 0xc1, 0, 0x80), '...#...');
    eq('agathe7 $C1 row4 @ m0=$80', row(roms.font7, 0xc1, 4, 0x80), '.#####.');
    eq('agathe9 $C1 row4 @ m0=$40', row(roms.font9, 0xc1, 4, 0x40), '..####.');
    const MON = ctx.AGAT.MONITORS;
    eq('default monitor palette has 16 entries', ctx.AGAT.monitorPalette().length, 16);
    eq('color16 $F is white', MON.color16[15], [255, 255, 255]);
    eq('color8 ignores the brightness bit', MON.color8[15], MON.color8[7]);
    eq('color16inv flips it', MON.color16inv[15], MON.color16[7]);
    // Dimming black is still black: ЯБ3.089.026 ТО л.47 names both $0 and $8
    // черный, so neither may borrow the common monitor's near-black gray $8.
    eq('color16inv keeps both blacks black',
       [MON.color16inv[0], MON.color16inv[8]], [[0, 0, 0], [0, 0, 0]]);

    // --- what a reset has to undo -------------------------------------------
    // A machine that has already run something is not a fresh one, and loading
    // a new image resets rather than rebuilds it. Anything a program can leave
    // set that changes what the CPU fetches has to be cleared here, or the next
    // image boots into the last one's leftovers.
    const m = H.makeMachine(ctx, roms, { model: 7 });
    m.reset();
    const vec = (a) => m.read(a) | (m.read(a + 1) << 8);
    const vectors = [vec(0xfffa), vec(0xfffc), vec(0xfffe)];

    m.psrom.writeReg(0xc2a0);              // ЭмПЗУ read-enabled, as RISE OUT
    m.xram.writeReg(0xc40b);               // ...leaves them, expansion on bank 3
    m.mem7.setState(9);
    m.mode = 0x35;
    m.videoInts = true;
    m.cpu.nmiEdge = m.cpu.irqPending = true;
    m.cards[5].portC = 0xff;
    m.cards[3].motor = 1;
    m.reset();

    eq('reset frees $D000-$FFFF from the ЭмПЗУ', m.psrom.readsRam(), false);
    eq('reset deselects the ОЗУ expansion', m.xram.selected(), false);
    eq('reset restores the ROM vectors',
       [vec(0xfffa), vec(0xfffc), vec(0xfffe)], vectors);
    eq('reset takes no pending interrupt',
       [m.cpu.nmiEdge, m.cpu.irqPending, m.cpu.irqLine], [false, false, false]);
    eq('reset drops the 840K drive lines', m.cards[5].portC, 0);
    eq('reset stops the 140K motor', m.cards[3].motor, 0);
    eq('reset restores the video mode', [m.mode, m.videoInts], [0, false]);

    // --- the standard machine -----------------------------------------------
    // 64K on the board (ТО4 табл.1: блок системный ФгЗ.038.650, "ОЗУ — 64К
    // байт"), a 32K ЭмПЗУ in slot 2 and a 32K ОЗУ expansion in slot 4: 128K in
    // three devices, with agat-emulator's card complement (sysconf.c:72-77).
    {
      const s = H.makeMachine(ctx, roms, { model: 7 });
      s.reset();
      eq('stock Agat-7 base RAM is 64K', s.ramSize, 0x10000);
      eq('stock Agat-7 fits both memory cards',
         [s.psrom.size, s.xram.size], [0x8000, 0x8000]);
      eq('stock Agat-7 is 128K in total',
         (s.ramSize + s.psrom.size + s.xram.size) >> 10, 128);

      // The expansion boots deselected — ТО4 §3.4.4, "после включения питания
      // всегда происходит автоматическая установка нулевого слова состояния" —
      // so $8000-$BFFF is base RAM until something claims it.
      s.write(0x8000, 0x33);
      eq('$8000 is base RAM before the expansion is selected', s.read(0x8000), 0x33);

      s.write(0xc408, 0);                  // select it, bank 0
      s.write(0x8000, 0x44);
      eq('the expansion covers base RAM while selected', s.read(0x8000), 0x44);
      s.write(0xc409, 0);                  // bank 1
      eq('another bank is another 16K', s.read(0x8000), 0);
      s.write(0xc408, 0);
      eq('and back again', s.read(0x8000), 0x44);

      // Deselecting hands the address straight back — it is what
      // agat-emulator's XRAM_RELEASE exists for.
      s.write(0xc400, 0);
      eq('releasing gives base RAM back untouched', s.read(0x8000), 0x33);

      // $C0F0-$C0FF is the base RAM bank register, and it lands inside the
      // $C080+16n slot range: the Agat-7 has six I/O slots, and the seventh
      // slot's page is this instead (ТО4 табл.9). Decoded after the slot range
      // it would be swallowed by the empty slot 7, and $8000-$BFFF would be
      // pinned to one array — which is what the factory memory test's
      // "ОШИБКА ВКЛЮЧЕНИЯ БАНКА" catches.
      s.write(0xc0f1, 0);
      eq('the second switchable array is a different 16K', s.read(0x8000), 0);
      s.write(0x8000, 0x55);
      s.write(0xc0f0, 0);
      eq('and the first one is still there', s.read(0x8000), 0x33);
      s.read(0xc0f1);                      // a read switches too: the value is the address
      eq('reading the bank register switches as well', s.read(0x8000), 0x55);
      s.read(0xc0f0);

      // The 32K board is a fitting the manual allows and the emulator still
      // takes: two arrays, no bank register, and nothing behind $8000-$BFFF
      // until the expansion claims it.
      const small = H.makeMachine(ctx, roms, { model: 7, ramSize: 0x8000 });
      small.reset();
      small.write(0xc0f1, 0);
      eq('a 32K board has no bank register to switch', small.mem7.map[2], 0x8000);
      eq('$8000 is open bus on a 32K board', small.read(0x8000), 0xff);
      small.write(0x8000, 0x11);
      eq('a store into open bus goes nowhere', small.read(0x8000), 0xff);
      small.write(0xc408, 0);
      small.write(0x8000, 0x22);
      eq('the expansion still answers there', small.read(0x8000), 0x22);
      small.write(0xc400, 0);
      eq('and deselecting leaves nothing behind it', small.read(0x8000), 0xff);

      // Neither memory card decodes $C080+16n — psrom7.c and xram7.c fill
      // io_sel and never baseio_sel — so those pages are open bus, the same
      // $FF an empty slot gives (memory.c:4).
      eq('$C0A0 is not a window into the ЭмПЗУ', s.read(0xc0a0), 0xff);
      eq('$C0C0 is not a window into the expansion', s.read(0xc0c0), 0xff);
      eq('an empty slot answers the same', s.read(0xc090), 0xff);
    }

    // --- slot overrides, and the container that carries them -----------------
    {
      const M = A.Machine;
      const stock = M.resolveSlots(7, null);
      eq('the stock Agat-7 slot map',
         [stock[2].card, stock[3].card, stock[4].card, stock[5].card],
         ['psrom', 'fdd140', 'xram', 'fdd840']);
      eq('slotOf finds the 140K drive', M.slotOf(stock, 'fdd140'), 3);

      const over = M.resolveSlots(7, { 4: { card: 'xram', ram: 0x20000 }, 2: null });
      eq('an override resizes a card', over[4].ram, 0x20000);
      eq('null empties a slot', over[2], undefined);
      eq('and leaves the rest alone', over[5].card, 'fdd840');

      const sized = M.resolveSlots(7, { 4: { ram: 0x10000 } });
      eq('a size alone keeps the card', [sized[4].card, sized[4].ram],
         ['xram', 0x10000]);

      const built = H.makeMachine(ctx, roms, {
        model: 7, slots: { 4: { card: 'xram', ram: 0x20000 } },
      });
      eq('makeMachine honors an override', built.xram.size, 0x20000);

      // Round trip: build a container naming slots and read it back.
      const src = await A.agc.build({
        title: 'slots', model: 7, ram: 32,
        slots: { 4: { card: 'xram', ram: 128 } },
        media: [{ name: 'x.dsk', bytes: new ctx.Uint8Array(143360) }],
      });
      const back = await A.agc.parse(ctx.Uint8Array.from(Buffer.from(src)), 'slots.agc');
      eq('slots survive the round trip', back.machine.slots[4],
         { card: 'xram', ram: 128 });

      // And a tool builds the machine that container names, cards and all: the
      // kilobytes in the file are bytes in the machine, and a card named there
      // reaches the same slot it would on the page.
      const fromAgc = H.makeMachine(ctx, roms, { model: 7, agc: back });
      eq('makeMachine takes a container\'s machine whole',
         [fromAgc.ramSize, fromAgc.xram.size], [0x8000, 0x20000]);
      const moved9 = await A.agc.parse(ctx.Uint8Array.from(Buffer.from(await A.agc.build({
        title: 'moved', model: 9, ram: 128,
        slots: { 5: null, 6: { card: 'fdd840' } },
        media: [{ name: 'x.dsk', bytes: new ctx.Uint8Array(860160) }],
      }))), 'moved.agc');
      const m9 = H.makeMachine(ctx, roms, { model: 9, agc: moved9 });
      eq('...including a controller it moved',
         [M.slotOf(m9.slots, 'fdd840'), H.fddSlot(m9)], [6, 6]);
      eq('and a disk goes into the controller the container moved',
         H.insert(m9, A.mount({ kind: 'dsk840', payload: new ctx.Uint8Array(860160) })), 6);

      // --- every medium of a container, in the drive it asks for --------------
      // The CLI fills drives the way the page does. A parsed container is what
      // these hand over, which is what mountAgc reads: name, payload, `in` and
      // whether the program may write to it.
      const medium = (name, size, spec, writable) => ({
        name: name, payload: new ctx.Uint8Array(size),
        mount: spec || '', writable: !!writable,
      });
      const box = (media, boot) => ({ machine: { boot: boot || '' }, media: media });
      const held = (m) => {
        const out = [];
        for (let n = 0; n < 8; n++) {
          const c = m.cards[n];
          if (!c || !c.mediaAt) continue;
          for (let d = 0; d < (c.drives || 1); d++) {
            const md = c.mediaAt(d);
            if (md) out.push(n + ':' + d + ' ' + md.name + (md.locked ? '' : ' rw'));
          }
        }
        return out;
      };

      const pair = H.makeMachine(ctx, roms, { model: 9 });
      eq('a container of two sizes fills both controllers',
         [H.mountAgc(ctx, pair, box([medium('big.dsk', 860160),
                                     medium('small.dsk', 143360)])),
          held(pair)],
         [5, ['5:0 big.dsk', '6:0 small.dsk']]);

      const two = H.makeMachine(ctx, roms,
        { model: 9, slots: { 5: { card: 'fdd840', drives: 2 } } });
      eq('an `in` takes the drive it names, and `writable` unlocks it',
         [H.mountAgc(ctx, two, box([medium('d2.dsk', 860160, 'fdd840:2', true),
                                    medium('d1.dsk', 860160)])),
          held(two)],
         [5, ['5:0 d1.dsk', '5:1 d2.dsk rw']]);

      const shelved = H.makeMachine(ctx, roms, { model: 9 });
      eq('`none` keeps a medium out of every drive',
         [H.mountAgc(ctx, shelved, box([medium('shelf.dsk', 860160, 'none'),
                                        medium('run.dsk', 143360)])),
          held(shelved)],
         [6, ['6:0 run.dsk']]);

      const named = H.makeMachine(ctx, roms, { model: 9 });
      eq('and `boot` says which of them the tool starts',
         H.mountAgc(ctx, named, box([medium('big.dsk', 860160),
                                     medium('small.dsk', 143360)], 'fdd140')),
         6);

      // A take, and the one thing about it that is this writer's rather than
      // record.js's: one event to a line. JSON.stringify spends four lines on
      // each, which a recording of a few thousand inputs cannot afford — and a
      // container that already has a field order of its own goes back out
      // through reorder, which must not undo it.
      const take = {
        version: 1, name: 't', wall: 0, cycles: 100, ended: 200,
        stopped: 'user', state: null,
        events: [[10, 'k', 193], [90, 'm', 3, -1]],
      };
      const withTake = await A.agc.build({
        title: 'take', model: 7, ram: 64, recordings: [take],
        media: [{ name: 'x.dsk', bytes: new ctx.Uint8Array(143360) }],
      });
      eq('a recording is written one event to a line',
         withTake.split('\n').filter((l) => /^\s*\[/.test(l)).map((l) => l.trim()),
         ['[10, "k", 193],', '[90, "m", 3, -1]']);
      eq('and stays that way through a reorder',
         A.agc.reorder(withTake, ['agc', 'media', 'title', 'machine', 'recordings'])
           .split('\n').filter((l) => /^\s*\[/.test(l)).map((l) => l.trim()),
         ['[10, "k", 193],', '[90, "m", 3, -1]']);
      const tookBack = await A.agc.parse(
        ctx.Uint8Array.from(Buffer.from(withTake)), 'take.agc');
      eq('a take survives the round trip', tookBack.recordings[0].events, take.events);
      eq('a container with no take carries no field',
         'recordings' in JSON.parse(await A.agc.build({
           title: 'none', model: 7, ram: 64, recordings: [],
           media: [{ name: 'x.dsk', bytes: new ctx.Uint8Array(143360) }],
         })), false);

      const plain = await A.agc.build({
        title: 'plain', model: 7, ram: 64,
        media: [{ name: 'x.dsk', bytes: new ctx.Uint8Array(143360) }],
      });
      eq('a container without slots carries no slots field',
         (await A.agc.parse(ctx.Uint8Array.from(Buffer.from(plain)), 'p.agc')).machine.slots,
         null);

      // resolveSlots resizes a stock card from a bare size, but a container
      // cannot ask for that: `card` names what the entry is, and without one
      // there is nothing to fit.
      const sizeOnly = await A.agc.parse(Buffer.from(JSON.stringify(
        { agc: 1, machine: { model: 7, slots: { 4: { ram: 128 }, 2: null } } }), 'utf8'),
        's.agc');
      eq('a slot entry with no card is dropped', sizeOnly.machine.slots, { 2: null });

      // --- and the same machine said as cards --------------------------------
      // Slot numbers belong to a model, so what has to survive a change of one
      // is carried by what the cards are. A mouse is a class of its own: the
      // machine takes one at most and which one it is is the whole choice.
      eq('a mouse of any make is the mouse',
         [M.classOf('mouse-mars-rom'), M.classOf('xram9')], ['mouse', 'xram9']);
      eq('each model keeps a class where it keeps it',
         [M.stockSlot(7, 'fdd140'), M.stockSlot(9, 'fdd140'),
          M.stockSlot(7, 'mouse'), M.stockSlot(9, 'mouse')], [3, 6, 6, 4]);
      eq('a class a model does not take has no slot',
         [M.stockSlot(9, 'psrom'), M.stockSlot(7, 'xram9')], [-1, -1]);

      const asCards = M.cardsOf(9, { 4: { card: 'mouse-mars', ram: 0 }, 2: null });
      eq('an override map read as cards', asCards,
         { xram9: null, mouse: { card: 'mouse-mars', ram: 0, slot: 4 } });
      eq('the same cards on an Agat-7', M.slotsFor(7, asCards, 9),
         { 6: { card: 'mouse-mars', ram: 0 } });
      eq('...and back on the machine they were named for',
         M.slotsFor(9, asCards, 9),
         { 4: { card: 'mouse-mars', ram: 0 }, 2: null });

      // A card somewhere other than its model's own slot keeps the slot it was
      // given, and only on the model it was given for.
      const odd = { mouse: { card: 'mouse-nippel', ram: 0, slot: 1 } };
      eq('an odd slot is kept', M.slotsFor(9, odd, 9), { 1: { card: 'mouse-nippel', ram: 0 } });
      eq('...and given up on the other machine', M.slotsFor(7, odd, 9),
         { 6: { card: 'mouse-nippel', ram: 0 } });
      eq('cards with nothing to say resolve to no overrides',
         M.slotsFor(7, {}, 7), null);

      eq('a layer over another wins class by class',
         M.mergeCards({ psrom: null, xram: { card: 'xram', ram: 0x8000 } },
                      { psrom: { card: 'psrom', ram: 0x4000 } }),
         { psrom: { card: 'psrom', ram: 0x4000 },
           xram: { card: 'xram', ram: 0x8000 } });
      // The same, at the level the container is read at: `{5: null, 6: fdd840}`
      // is one controller in slot 6, and so is `{6: fdd840}` on its own.
      const at6 = { 2: { card: 'xram9', ram: 0x20000 }, 6: { card: 'fdd840' } };
      eq('a card named in a slot leaves no stock one behind',
         M.resolveSlots(9, { 6: { card: 'fdd840' } }), at6);
      eq('...and the emptied slot beside it changes nothing',
         M.resolveSlots(9, M.slotsFor(9, M.cardsOf(9, {
           5: null, 6: { card: 'fdd840', ram: 0 } }), 9)), at6);
      eq('a slot emptied on its own is still the card taken away',
         M.slotOf(M.resolveSlots(9, M.slotsFor(9, M.cardsOf(9, { 5: null }), 9)),
                  'fdd840'), -1);

      eq('and a mouse replaces a mouse rather than joining it',
         M.slotsFor(9, M.mergeCards({ mouse: { card: 'mouse-mars', slot: 4 } },
                                    { mouse: { card: 'mouse-nippel' } }), 9),
         { 4: { card: 'mouse-nippel', ram: 0 } });
    }

    // --- a container, and what the address says over it ----------------------
    // The page loads a container the URL names and hands it whatever else the
    // fragment carried. The two go in together, because applying them apart is
    // a second build() — and build() resets the CPU without booting anything,
    // which is a machine sitting in the monitor with its disk still in the
    // drive. bootSlot leaves pc at $C000 + slot*256 and a reset does not, so pc
    // alone says which of the two the medium got.
    {
      const canvas = {
        width: 0, height: 0,
        getContext: () => ({ createImageData: () => ({ data: [] }),
                             putImageData: () => {} }),
      };
      ctx.requestAnimationFrame = () => {};   // App.start() wants one; no frame runs
      const agc = async (spec) => ctx.Uint8Array.from(Buffer.from(await A.agc.build(
        Object.assign({ media: [{ name: 'x.dsk', bytes: new ctx.Uint8Array(143360) }] },
                      spec))));
      const load = async (bytes, over) => {
        const app = new A.App({ canvas, model: 7, onStatus: () => {} });
        app.roms = roms;
        app.build();
        await app.load(bytes, 'x.agc', null, over);
        return app;
      };
      // What examples/rise-out.agc says, and the address the page writes for it.
      const stock = await agc({ model: 7, ram: 64 });

      const plain = await load(stock);
      eq('a container builds the machine it names',
         [plain.model, plain.ramSize], [7, 0x10000]);
      eq('...and boots its medium', [plain.diskIn(3, 0).name, plain.machine.cpu.pc],
         ['x.dsk', 0xc300]);

      const same = await load(stock, { model: 7, ramSize: 0x10000 });
      eq('an address agreeing with the container changes nothing',
         [same.model, same.ramSize], [7, 0x10000]);
      eq('...and still leaves the medium booting', same.machine.cpu.pc, 0xc300);

      const other = await load(stock, { ramSize: 0x20000, cards: { psrom: null } });
      eq('an address disagreeing with it wins',
         [other.ramSize, other.slots[2]], [0x20000, undefined]);
      eq('...on the machine the medium boots on', other.machine.cpu.pc, 0xc300);

      const nine = await load(stock, { model: 9 });
      eq('an address may name the other machine',
         [nine.model, nine.ramSize], [9, 0x20000]);
      eq('...where the 140K drive is slot 6', nine.machine.cpu.pc, 0xc600);

      // And out again, which is the Save button: what was loaded, the machine
      // it is running as, and the payload it came in with, byte for byte.
      const saved = await plain.toAgc();
      const reopened = await A.agc.parse(Buffer.from(saved, 'utf8'), 'x.agc');
      eq('a container saved from a running machine reopens as itself',
         [reopened.machine.model, reopened.machine.ram, reopened.media.length,
          reopened.media[0].name, reopened.media[0].payload.length,
          [...reopened.media[0].payload].some((b) => b !== 0)],
         [7, 64, 1, 'x.dsk', 143360, false]);

      // The Boot button, which takes no slot: it starts the drive the disk is
      // in, not a fixed one. A 140K disk booted from slot 5 would sit in the
      // 840K controller's ROM waiting for a disk that is not there.
      plain.boot();
      eq('Boot starts the drive holding the disk', plain.machine.cpu.pc, 0xc300);
      nine.boot();
      eq('...on the Agat-9 too, where that is slot 6', nine.machine.cpu.pc, 0xc600);
      plain.boot(5);
      eq('a slot given outright is still honored', plain.machine.cpu.pc, 0xc500);
      plain.boot();
      eq('...and Boot goes back to the drive with the disk',
         plain.machine.cpu.pc, 0xc300);
      plain.ejectAll();
      plain.boot();
      eq('with no disk anywhere it is the 840K controller',
         plain.machine.cpu.pc, 0xc500);

      const carded = await agc({ model: 7, ram: 64,
                                 slots: { 4: { card: 'xram', ram: 128 } } });
      eq('a container sizes its cards', (await load(carded)).slots[4].ram, 0x20000);
      // A card the address names is the address's, at whatever size — including
      // the stock one, which is a choice and not the absence of one. It says
      // nothing about the cards it does not name.
      const resized = await load(carded,
        { cards: { xram: { card: 'xram', ram: 0x8000 } } });
      eq('an address of stock sizes puts them back', resized.slots[4].ram, 0x8000);

      const both = await agc({ model: 9, ram: 128,
                               slots: { 4: { card: 'mouse-mars-rom' },
                                        2: { card: 'xram9', ram: 64 } } });
      const one = await load(both, { cards: { xram9: { card: 'xram9', ram: 0x8000 } } });
      eq('an address naming one card leaves the others alone',
         [one.slots[2].ram, one.slots[4].card], [0x8000, 'mouse-mars-rom']);

      // The container's slot numbers are about the machine it named. Asked for
      // on the other one, its cards go where that machine puts them — a mouse
      // at slot 4 on an Agat-9 is a mouse at slot 6 on an Agat-7, and slot 4
      // there is the ОЗУ expansion's.
      const seven = await load(both, { model: 7 });
      eq('a container\'s cards move with the model',
         [seven.slots[4].card, seven.slots[6].card, seven.slots[2].card],
         ['xram', 'mouse-mars-rom', 'psrom']);

      // --- more disks than drives -------------------------------------------
      //
      // A container carries a session's disks, and a machine holds two of them
      // at the most. Which disk is in which drive is the order they are listed
      // in, unless a medium says `in`; a machine has one drive per controller
      // unless a slot says `drives`.

      const disk140 = (n) => {
        const b = new ctx.Uint8Array(143360);
        b[0] = n;                            // so the three are told apart
        return b;
      };
      const shelf = async (media, slots) => ctx.Uint8Array.from(Buffer.from(
        await A.agc.build({ model: 7, ram: 64, slots: slots, media: media })));
      const three = () => [{ name: 'a.dsk', bytes: disk140(1) },
                           { name: 'b.dsk', bytes: disk140(2) },
                           { name: 'c.dsk', bytes: disk140(3) }];
      const inDrives = (app) => app.driveList().map(
        (d) => (app.diskIn(d.slot, d.drv) || { name: '—' }).name);

      const oneDrive = await load(await shelf(three()));
      eq('one drive takes the first disk and the rest are still carried',
         [inDrives(oneDrive), oneDrive.disks.length], [['—', 'a.dsk'], 3]);

      const twoDrives = await load(await shelf(three(),
        { 3: { card: 'fdd140', drives: 2 } }));
      eq('a second drive on the cable takes the second disk',
         [inDrives(twoDrives), twoDrives.machine.cards[3].drives],
         [['—', 'a.dsk', 'b.dsk'], 2]);

      // `in` beats the order, and `none` keeps a disk out of every drive.
      const said = three();
      said[0].mount = 'none';                // `in` in the file, `mount` in here
      said[2].mount = 'fdd140:2';
      said[2].writable = true;
      const placed = await load(await shelf(said, { 3: { card: 'fdd140', drives: 2 } }));
      eq('a medium says which drive it goes in',
         [inDrives(placed), placed.diskIn(3, 1).media.locked],
         [['—', 'b.dsk', 'c.dsk'], false]);

      // And back out again. The arrangement is written only where the order
      // would not produce it, so the plain container stays plain.
      eq('a container of one disk says nothing about drives',
         Object.keys(JSON.parse(await oneDrive.toAgc()).media[1]),
         ['name', 'gz']);
      const again = JSON.parse(await placed.toAgc());
      // ...and says no more than it has to: with a.dsk kept out of the drives,
      // the two that are in them are in the order they are listed.
      eq('...and one that needs telling says it',
         [again.machine.slots, again.media.map((m) => m['in'] || ''),
          again.media.map((m) => !!m.writable)],
         [{ 3: { card: 'fdd140', drives: 2 } }, ['none', '', ''],
          [false, false, true]]);

      // A disk moved by hand is told where it is, and only as much as it takes:
      // with a.dsk out of the drives and b.dsk pinned to D2, c.dsk falls into
      // D1 by itself.
      twoDrives.mount(twoDrives.disks[2], 3, 0);
      eq('a disk moved by hand is written down where it now is',
         JSON.parse(await twoDrives.toAgc()).media.map((m) => m['in'] || ''),
         ['none', 'fdd140:2', '']);

      const round = await load(ctx.Uint8Array.from(Buffer.from(await placed.toAgc())));
      eq('a saved arrangement comes back as it was',
         [inDrives(round), round.disks.length, round.diskIn(3, 1).media.locked],
         [['—', 'b.dsk', 'c.dsk'], 3, false]);

      // A blank is zeros and nothing else — DOS's INIT is what formats it —
      // and it goes into the drive it is put in like any other disk. The
      // formatted one is the same disk with a catalog on it already, written
      // into the payload rather than over it, so what a save carries is the
      // disk and not a blank with patches.
      const blanked = await load(await shelf([{ name: 'a.dsk', bytes: disk140(1) }]));
      const blank = blanked.blankDisk('dsk140');
      eq('a blank disk is a disk of nothing, and unlocked',
         [blank.bytes.length, blank.media.locked,
          [...blank.bytes].some((b) => b !== 0)],
         [143360, false, false]);
      blanked.mount(blank, 3, 0);
      eq('...and takes the drive from the disk that was in it',
         [inDrives(blanked), blanked.mountedAt(blanked.disks[0])],
         [['—', 'blank.dsk'], null]);

      const formatted = blanked.dosDisk('dsk140');
      eq('a formatted disk arrives with a catalog and nothing to patch',
         [formatted.name, formatted.patches.length, formatted.media.locked,
          new A.Dos33(new A.Sectors('dsk140', formatted.bytes, {})).list().length],
         ['dos.dsk', 0, false, 0]);

      // One file into one drive, with the rest of the session standing: the
      // other way a disk is opened replaces everything — see startOpen.
      await blanked.openInto(3, 0, disk140(9), 'later.dsk');
      eq('a file opened into a drive leaves the session alone',
         [inDrives(blanked), blanked.disks.length], [['—', 'later.dsk'], 4]);
      eq('...and a disk the drive cannot read is refused',
         await blanked.openInto(3, 0, new ctx.Uint8Array(860160), 'big.dsk')
           .then(() => 'no error', (e) => e.message),
         'big.dsk is a dsk840, which this drive cannot read');

      // A container opened into a drive gives up a medium and nothing else:
      // the machine it asks for is not built, and what it says the program may
      // write to travels with the disk.
      const mixed = await shelf([{ name: 'big.dsk', bytes: new ctx.Uint8Array(860160) },
                                 { name: 'small.dsk', bytes: disk140(4),
                                   writable: true }]);
      const took = await blanked.openInto(3, 0, mixed, 'mixed.agc');
      eq('a container hands the drive the disk it can read',
         [took.name, inDrives(blanked), took.media.locked, blanked.disks.length],
         ['small.dsk', ['—', 'small.dsk'], false, 5]);
      eq('...and one carrying nothing this drive reads says so',
         await blanked.openInto(3, 0, await shelf(
           [{ name: 'big.dsk', bytes: new ctx.Uint8Array(860160) }]), 'big.agc')
           .then(() => 'no error', (e) => e.message),
         'big.agc: carries no disk this drive can read');

      // Where the container puts a disk beats where it stands in the list,
      // which is the same rule a whole container is opened by.
      const pinned = await shelf([{ name: 'p1.dsk', bytes: disk140(5) },
                                  { name: 'p2.dsk', bytes: disk140(6),
                                    mount: 'fdd140:2' }],   // `in` in the file
                                 { 3: { card: 'fdd140', drives: 2 } });
      eq('a container names the drive a disk goes in',
         [(await twoDrives.openInto(3, 1, pinned, 'pinned.agc')).name,
          (await twoDrives.openInto(3, 0, pinned, 'pinned.agc')).name],
         ['p2.dsk', 'p1.dsk']);

      // What a drive is called: the controller alone while it has one drive.
      eq('a drive is named for its controller until there are two of them',
         [oneDrive.driveLabel(3, 0), twoDrives.driveLabel(3, 0),
          twoDrives.driveLabel(3, 1), oneDrive.driveLabel(5, 0)],
         ['140K', '140K D1', '140K D2', '840K']);

      // --- and the machine it had got to ------------------------------------
      //
      // A container that carries a state resumes it instead of booting, and
      // the whole of the question is whether the machine that comes back is
      // the one that went in. It is checked field by field rather than by
      // running the two on, because vectors.js is the one-second suite and
      // `check.js state` is where two machines are run side by side.

      // What the state has to agree with the built machine about, and what
      // happens when it does not. No gzip in here at all: `fits` is
      // synchronous so that this can be asked cheaply, of a stub.
      const stub = (model, ram, slots) =>
        ({ machine: { model: model, ramSize: ram }, slots: slots });
      const st = (model, ram, slots) =>
        ({ version: 1, machine: { model: model, ramSize: ram }, slots: slots });
      const stock7 = { 2: { card: 'psrom', ram: 0x8000 },
                       3: { card: 'fdd140' } };
      eq('a state fits the machine it was taken from',
         A.state.fits(stub(7, 0x10000, stock7), st(7, 0x10000, {
           2: { card: 'psrom', size: 0x8000 }, 3: { card: 'fdd140' } })), '');
      eq('a state for the other model is refused',
         A.state.fits(stub(9, 0x20000, stock7), st(7, 0x10000, {})),
         'the state is for an Agat-7 and this is an Agat-9');
      eq('so is one for another amount of base RAM',
         A.state.fits(stub(7, 0x20000, stock7), st(7, 0x10000, {})),
         'the state is for 64K of base RAM and this machine has 128K');
      eq('a card that is not there is refused',
         A.state.fits(stub(7, 0x10000, { 3: { card: 'fdd140' } }),
                      st(7, 0x10000, { 2: { card: 'psrom', size: 0x8000 } })),
         'the state wants a psrom in slot 2 and this machine has an empty slot');
      eq('...and so is a card that is there and should not be',
         A.state.fits(stub(7, 0x10000, stock7),
                      st(7, 0x10000, { 3: { card: 'fdd140' } })),
         'this machine has a psrom in slot 2 and the state does not');
      eq('a card of the wrong size is refused',
         A.state.fits(stub(7, 0x10000, { 2: { card: 'psrom', ram: 0x20000 } }),
                      st(7, 0x10000, { 2: { card: 'psrom', size: 0x8000 } })),
         'the state wants 32K in slot 2 and this machine has 128K');
      eq('a state from a newer emulator is refused rather than guessed at',
         A.state.fits(stub(7, 0x10000, stock7),
                      { version: 99, machine: { model: 7, ramSize: 0x10000 } }),
         'the state was made by a newer emulator (state 99, this reads 1)');

      // The round trip. Fingerprints in three places a snapshot has to reach —
      // base RAM, a card's own RAM, and a drive head — and then out through
      // Save and back in through a fresh App.
      const running = await load(stock);
      eq('a container with no state says so, and boots',
         [running.agcState, running.machine.cpu.pc], [null, 0xc300]);
      for (let i = 0; i < 50000; i++) running.machine.cpu.step();
      running.machine.ram[0x1234] = 0xa5;
      running.machine.psrom.ram[0x77] = 0x5a;
      running.machine.psrom.state = 0xa0;
      running.machine.cards[3].heads[0].track = 17;
      running.machine.cards[3].heads[0].index = 3312;
      running.machine.cards[3].media.locked = false;
      running.machine.kbdLatch = 0x8d;
      running.machine.cyrillic = true;

      const withState = await running.toAgc({ state: true });
      const asJson = JSON.parse(withState);
      eq('the state goes in last, after the media',
         Object.keys(asJson).slice(-2), ['media', 'state']);

      const resumed = await load(ctx.Uint8Array.from(Buffer.from(withState)));
      const cpuOf = (a) => [a.machine.cpu.cycles, a.machine.cpu.pc, a.machine.cpu.a,
                            a.machine.cpu.x, a.machine.cpu.y, a.machine.cpu.s,
                            a.machine.cpu.p];
      eq('a container with a state resumes the CPU rather than booting',
         cpuOf(resumed), cpuOf(running));
      eq('...and the raster with it',
         [resumed.machine.rasterLine, resumed.machine.nextLine],
         [running.machine.rasterLine, running.machine.nextLine]);
      eq('...and base RAM, byte for byte',
         Buffer.compare(Buffer.from(resumed.machine.ram),
                        Buffer.from(running.machine.ram)), 0);
      eq('...and the card RAM behind $D000',
         [Buffer.compare(Buffer.from(resumed.machine.psrom.ram),
                         Buffer.from(running.machine.psrom.ram)),
          resumed.machine.psrom.state],
         [0, 0xa0]);
      eq('...and where the drive head was left',
         [resumed.machine.cards[3].heads[0].track,
          resumed.machine.cards[3].heads[0].index], [17, 3312]);
      eq('...and the lock the person had taken off the disk',
         resumed.machine.cards[3].media.locked, false);
      eq('...and the keyboard the program can read',
         [resumed.machine.kbdLatch, resumed.machine.cyrillic], [0x8d, true]);
      eq('the state block records the container it came from',
         !!resumed.agcState, true);
      // The palette's four tables are shared module constants, so restoring the
      // index has to leave the renderer pointed at one of them and not a copy.
      eq('the palette comes back as one of the four, not a copy of one',
         resumed.machine.palette.cur === A.Palette.LIST[resumed.machine.palette.index],
         true);

      // Saving a resumed container again gives the same file: nothing
      // accumulates, which is what `writeBack` is held to as well.
      eq('a resumed container saves as itself',
         await resumed.toAgc({ state: true }) === withState, true);
      // ...and the box is not ticked for anyone: asked for without one, the
      // same machine writes the container it would have written before.
      eq('and saves without one when it is not asked for',
         JSON.parse(await resumed.toAgc()).state, undefined);

      // --- held still ------------------------------------------------------
      // Pausing is the frame loop not being scheduled, so what there is to
      // assert is that it is sticky: everything that touches the machine calls
      // start() on its way out, and a pause any of them undid would be a pause
      // that never lasted.
      const held = await load(stock);
      held.setPaused(true);
      eq('a paused machine is not running',
         [held.paused, held.running], [true, false]);
      held.start();
      eq('...and start() will not undo it',
         [held.paused, held.running], [true, false]);
      held.build();
      eq('...nor will a rebuild, which is what the gear does',
         [held.paused, held.running], [true, false]);
      held.reset();
      eq('Reset means run this, so it gives the machine back',
         [held.paused, held.running], [false, true]);
      held.setPaused(true);
      held.boot(3);
      eq('...and so does Boot', [held.paused, held.running], [false, true]);
      // The hold is the Pause button's to show, and only its: a word that comes
      // and goes on the line is a line whose width comes and goes with it, and
      // under it a page that moves while a thumb is over it.
      const line = JSON.parse(JSON.stringify(held.describe()));
      held.setPaused(true);
      eq('a hold leaves the line alone — the button carries it',
         held.describe(), line);

      // The refusal, through the whole loop: the address puts the program on
      // the other machine, which is not the machine the snapshot is about.
      const elsewhere = await load(ctx.Uint8Array.from(Buffer.from(withState)),
                                   { model: 9 });
      eq('a state refused on another machine leaves it booting the medium',
         [elsewhere.model, elsewhere.machine.cpu.pc], [9, 0xc600]);
    }

    // --- the video interrupts ------------------------------------------------
    // Run the line counter through one whole frame and describe the IRQ line's
    // shape, which is what the oscilloscope traces on agatcomp measure: the
    // Agat-7's ten assertions with one release cut in half, and the Agat-9's
    // single line in eight.
    const shape = (model) => {
      const mm = H.makeMachine(ctx, roms, { model: model });
      mm.reset();
      mm.setVideoInts(true);
      const level = new Array(312), nmi = [], runs = [];
      mm.cpu.nmi = () => nmi.push(mm.rasterLine);
      for (let i = 0; i < 312; i++) {
        mm.pollInterrupts(mm.nextLine);
        level[mm.rasterLine] = mm.cpu.irqLine;
      }
      for (let line = 0; line < 312; line++) {
        if (line && level[line] === level[line - 1]) runs[runs.length - 1][1]++;
        else runs.push([level[line], 1]);
      }
      return { runs: runs, nmi: nmi };
    };

    const s7 = shape(7);
    eq('Agat-7 raster IRQ asserts ten times a frame',
       s7.runs.filter((r) => r[0]).length, 10);
    eq('Agat-7 raster IRQ is 16 lines on, 16 off',
       s7.runs.slice(0, 4), [[true, 16], [false, 16], [true, 16], [false, 16]]);
    eq('Agat-7 raster IRQ has one half-length release',
       s7.runs.filter((r) => !r[0] && r[1] === 8).length, 1);
    eq('Agat-7 takes NMI where blanking starts', s7.nmi, [256]);

    const s9 = shape(9);
    eq('Agat-9 raster IRQ asserts 39 times a frame',
       s9.runs.filter((r) => r[0]).length, 39);
    eq('Agat-9 raster IRQ is one line in eight',
       s9.runs.slice(0, 4), [[false, 7], [true, 1], [false, 7], [true, 1]]);
    eq('Agat-9 takes NMI where blanking ends', s9.nmi, [0]);

    // Last, because they are the two asynchronous ones: everything a container
    // is read or written through is a promise now that a payload may be
    // gzipped.
    await diskWriteTests();
    await disk840WriteTests();
    await agcTests();
    await dosTests();
    done();
  }).catch((e) => { console.error(e); process.exit(1); });
}

function done() {
  console.log('\n%d passed, %d failed', pass, fail);
  process.exit(fail ? 1 : 0);
}


// --- the character set ------------------------------------------------------
{
  const C = A.chars;
  eq('$24 is the currency sign, not a dollar', C.glyph(0x24), '¤');
  eq('the Cyrillic band is KOI-7 N2',
     [C.glyph(0x60), C.glyph(0x61), C.glyph(0x7f), C.glyph(0xe1), C.glyph(0xff)],
     ['Ю', 'А', 'Ъ', 'А', 'Ъ']);
  eq('a control code has no glyph', C.glyph(0x0d), '.');
  eq('bit 7 is video, not part of the code',
     [...Array(128).keys()].filter((i) => C.glyph(i) !== C.glyph(i | 0x80)).length, 0);
  // Every code in the set, out and back. The escapes are what makes it total:
  // a control code and a backslash both have to survive the trip.
  {
    const all = new ctx.Uint8Array(128);
    for (let i = 0; i < 128; i++) all[i] = i | 0x80;
    eq('every code round-trips through text', [...C.encode(C.decode(all))], [...all]);
  }
  eq('encode sets bit 7', [...C.encode('AБ')], [0xc1, 0xe2]);
  eq('lower case folds up', [...C.encode('ab')], [0xc1, 0xc2]);
  eq('a character the machine cannot draw is refused',
     (() => { try { C.encode('Ж…'); return 'no throw'; } catch (e) { return e.message; } })(),
     '"…" is not in the Agat character set');
  // What name matching is done on: `MAШИHИCT` on the ИКП7 disk is Latin M A H
  // C T around Cyrillic Ш И, and somebody looking for it will type all of it in
  // Cyrillic.
  eq('look-alikes fold together',
     C.fold('МАШИНИСТ') === C.fold('MAШИHИCT'), true);
  eq('folding does not run letters together', C.fold('ЮЖ') === C.fold('AB'), false);
}

// --- Agat DOS 3.3 -----------------------------------------------------------

// The free map, cross-examined: every sector every file on the disk actually
// occupies has to be marked allocated. It is one assertion over the whole of
// the layout — the bitmap's bit order, the map sectors past the VTOC, the
// catalog chain and the T/S lists all have to be right for it to come out at
// zero, and getting any of them wrong moves it a long way.
function mapAgreesWithFiles(dos) {
  const files = dos.list();
  let checked = 0, wrong = 0;
  for (const e of files) {
    const c = dos.chain(e);
    for (const ts of c.data.concat(c.lists)) {
      if (!ts) continue;
      checked++;
      if (dos.isFree(ts[0], ts[1])) wrong++;
    }
  }
  return { files: files.length, checked: checked, wrong: wrong };
}

async function dosTests() {
  const open = async (p) => {
    const s = await H.sniffFile(ctx, path.join(H.ROOT, p));
    const data = new ctx.Uint8Array(s.payload);
    const sec = new A.Sectors(s.kind, data, { prodos: s.prodos, name: s.name });
    return { s: s, data: data, sec: sec, dos: new A.Dos33(sec) };
  };

  // Type letters, off the disk rather than out of Apple's table: `TIABSRKD` is
  // at track 2 sector 9 of TESTKOM9, and the emulator's own DOS prints `K` for
  // $20 when it catalogs a disk with one on it.
  eq('the type letters are Agat\'s',
     [0, 1, 2, 4, 8, 0x10, 0x20, 0x40].map(A.Dos33.typeLetter).join(''), 'TIABSRKD');
  eq('a locked file keeps its letter', A.Dos33.typeLetter(0x84), 'B');
  eq('the letters go back to bytes',
     'TIABSRKD'.split('').map(A.Dos33.typeByte), [0, 1, 2, 4, 8, 0x10, 0x20, 0x40]);
  eq('a letter that is not one', A.Dos33.typeByte('Z'), -1);

  // A disk with nothing on it, made here. What it has to be is a disk the
  // reader agrees with and DOS itself can use — the second half of that is
  // `check.js dosnew`, which hands one to the DOS on TESTKOM9_840 and has it
  // save a file.
  {
    const fresh = (kind) => {
      const geo = A.Sectors.KINDS[kind];
      const data = new ctx.Uint8Array(geo.tracks * geo.perTrack * A.Dos33.SECSIZE);
      return { data: data, dos: A.Dos33.format(new A.Sectors(kind, data, {})) };
    };
    const small = fresh('dsk140'), big = fresh('dsk840');
    eq('a formatted 140K disk has an empty catalog and a VTOC that says so',
       [small.dos.list().length, small.dos.tracks, small.dos.perTrack,
        small.dos.volume, small.dos.tsMax,
        small.dos.vtoc[3], small.dos.vtoc[0x36], small.dos.vtoc[0x37]],
       [0, 35, 16, 254, 122, 3, 0, 1]);
    // The evens and then the odds, the whole of track 17, at either size.
    eq('the catalog is that interleave, as long as the track is',
       [small.dos.catalogSectors().map((c) => c.sector),
        big.dos.catalogSectors().map((c) => c.sector)],
       [[2, 4, 6, 8, 10, 12, 14, 1, 3, 5, 7, 9, 11, 13, 15],
        [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19]]);
    // Held back: the boot track, the VTOC and the catalog, and on the 840K disk
    // the two sectors its free map continues into.
    eq('the free map gives away everything but what the disk is using',
       [small.dos.freeCount(), big.dos.freeCount(),
        small.dos.isFree(0, 0), small.dos.isFree(17, 15), small.dos.isFree(17, 7),
        big.dos.isFree(50, 0), big.dos.isFree(114, 0), big.dos.isFree(1, 0)],
       [560 - 16 - 16, 3360 - 21 - 21 - 2, false, false, false, false, false, true]);
    // And it holds a file, which is the whole point of formatting one.
    small.dos.create('ПРИВЕТ', A.Dos33.typeByte('T'),
                     ctx.Uint8Array.from([0xd0, 0xd2, 0xc9, 0x8d]));
    eq('a fresh disk takes a file',
       [small.dos.list().length, small.dos.find('ПРИВЕТ').typeLetter,
        mapAgreesWithFiles(small.dos)],
       [1, 'T', { files: 1, checked: 2, wrong: 0 }]);
  }

  // The format against golden records: two disks INIT'd by the DOS that boots
  // examples/TESTKOM9_840.agc — an 840K one in its own drive and a 140K one in
  // the other controller — formatted by its own 6502 code under this emulator
  // and kept in tools/goldens. `check.js dosnew` is the other direction, that
  // DOS writing to a disk made here; this is what its INIT produces beside what
  // we produce, and it is the only check on the format that does not go through
  // the code being checked.
  //
  // What is not compared, and why: +$07-$26 is the disk's name, which that DOS
  // fills with something of its own; +$30 is where the allocator stands, and it
  // moved when INIT saved its greeting; the map for tracks 1-7 and 18, which is
  // the system and the greeting INIT wrote and a disk with nothing on it does
  // not have; and, on the 140K disk, sector 0 of the last track. That last one
  // is a reservation both 140K INITs make — this one and БЕЙСИК А7.1's — for
  // something neither says, and it is not copied here: no disk in the
  // collection has that sector held, so nothing on them can be reading it.
  for (const g of [{ file: 'tools/goldens/init140.agc', kind: 'dsk140',
                     used: [1, 2, 3, 4, 5, 6, 7, 18, 34] },
                   { file: 'tools/goldens/init840.agc', kind: 'dsk840',
                     used: [1, 2, 3, 4, 5, 6, 7, 18] }]) {
    const gold = (await open(g.file)).dos;
    const geo = A.Sectors.KINDS[g.kind];
    const data = new ctx.Uint8Array(geo.tracks * geo.perTrack * A.Dos33.SECSIZE);
    const mine = A.Dos33.format(new A.Sectors(g.kind, data, {}));
    const at = g.kind + ': ';
    const fields = (v) => [].concat(
      [...v.subarray(0, 7)], [...v.subarray(0x27, 0x30)], [...v.subarray(0x31, 0x38)]);
    eq(at + 'the VTOC we write is the VTOC INIT writes',
       fields(mine.vtoc), fields(gold.vtoc));
    // The links, not the entries: INIT saved a greeting and its entry is in the
    // first catalog sector, which a disk with nothing on it does not have.
    const links = (d) => d.catalogSectors().map((c) => [c.sector, c.bytes[1], c.bytes[2]]);
    eq(at + 'the catalog is chained the way INIT chains it', links(mine), links(gold));
    eq(at + 'and every entry in it is empty',
       mine.catalogSectors().every((c) => [...c.bytes.subarray(11)].every((b) => !b)),
       true);
    const skip = {};
    for (const t of g.used) skip[t] = 1;
    const map = (d) => {
      const out = [];
      for (let t = 0; t < d.tracks; t++) if (!skip[t]) out.push(d.mapWord(t));
      return out;
    };
    eq(at + 'and the free map says the same about every track but its own system',
       map(mine), map(gold));
  }

  // The three encodings, each read the same way. A 140K disk needs no map
  // sectors past the VTOC; the two 840K ones do, and one of them is an .aim,
  // which is decoded rather than indexed.
  {
    const a = await open('examples/Alice_v3_840.agc');
    eq('an 840K disk\'s geometry comes off its VTOC',
       [a.dos.tracks, a.dos.perTrack, a.dos.volume, a.dos.tsMax],
       [160, 21, 254, 122]);
    eq('the disk\'s own title', a.dos.title(), 'ALICE_GAME_DISK_V3');
    eq('sector 20 is the top bit of a 21-sector map word', a.dos.bit(20), 31);
    eq('the map for track 50 is not in the VTOC',
       a.dos.mapAt(50), { track: 50, sector: 0, off: 0, vtoc: false });
    eq('the map for track 113 is in the same sector',
       a.dos.mapAt(113), { track: 50, sector: 0, off: 252, vtoc: false });
    eq('and track 114 starts the next one',
       a.dos.mapAt(114), { track: 114, sector: 0, off: 0, vtoc: false });
    eq('the map agrees with what the files hold',
       mapAgreesWithFiles(a.dos), { files: 10, checked: 657, wrong: 0 });
    eq('the catalog chain is followed through its interleave',
       a.dos.catalogSectors().length, 20);
    eq('a B file says where it loads and how long it is',
       (() => { const e = a.dos.find('АЛИСА');
                return a.dos.length(e, a.dos.read(e)); })(),
       { addr: 0x5800, at: 4, len: 2048 });
    eq('a T file ends at its first $00',
       (() => { const e = a.dos.find('ALICE_RUN');
                return a.dos.length(e, a.dos.read(e)).len; })(), 26);
    eq('a name matches on what it draws',
       a.dos.match('алиса').map((e) => e.name), ['АЛИСА']);
    eq('a glob reaches every file it should',
       a.dos.match('A.*').map((e) => e.name),
       ['A.SAVE', 'A.NPC_', 'A.ROOM', 'A.TEXT']);
  }
  {
    const k = await open('examples/Klondike.agc');
    eq('an .aim is read as sectors like anything else',
       [k.s.kind, k.dos.tracks, k.dos.perTrack], ['aim840', 160, 21]);
    eq('the map agrees with what the files hold, through the .aim decoder',
       mapAgreesWithFiles(k.dos), { files: 3, checked: 510, wrong: 0 });
  }
  {
    const n = await open('examples/asm-89.agc');
    eq('a 140K nibble image is read as sectors too',
       [n.s.kind, n.dos.tracks, n.dos.perTrack, n.dos.list().length],
       ['nib140', 35, 16, 0]);
    eq('35 tracks need no map sector past the VTOC',
       n.dos.mapAt(34), { track: 17, sector: 0, off: 0x38 + 4 * 34, vtoc: true });
  }

  // Packing an image nobody wrote to gives back the file it came from. Which is
  // the whole promise of the surgical write: what is not touched does not move.
  for (const p of ['examples/Klondike.agc', 'examples/asm-89.agc',
                   'examples/Alice_v3_840.agc']) {
    const o = await open(p);
    o.dos.list();
    eq('an unwritten ' + o.s.kind + ' packs back byte for byte',
       Buffer.compare(Buffer.from(o.sec.pack()), Buffer.from(o.s.payload)), 0);
  }

  // A write, on each of the three encodings: the sector comes back, its
  // neighbours on the track do not move, and the free map and the catalog say
  // what they should.
  for (const p of ['examples/Alice_v3_840.agc', 'examples/Klondike.agc',
                   'examples/asm-89.agc']) {
    const o = await open(p);
    const before = new ctx.Uint8Array(o.s.payload);
    const wrote = new ctx.Uint8Array(256);
    for (let i = 0; i < 256; i++) wrote[i] = (i * 5 + 3) & 0xff;
    const t = 30, s = 4;
    const neighbours = [];
    for (let k = 0; k < o.dos.perTrack; k++) {
      if (k !== s) neighbours.push([...o.sec.read(t, k)]);
    }
    eq('a sector can be written on ' + o.s.kind, o.sec.write(t, s, wrote), true);
    eq('and reads back on ' + o.s.kind, [...o.sec.read(t, s)], [...wrote]);
    const after = [];
    for (let k = 0; k < o.dos.perTrack; k++) {
      if (k !== s) after.push([...o.sec.read(t, k)]);
    }
    eq('the rest of the track does not move on ' + o.s.kind, after, neighbours);
    // Fresh eyes on the packed image: mounted again from scratch, the written
    // sector is there and nothing else changed.
    o.sec.pack();
    const again = new A.Sectors(o.s.kind, o.sec.data,
                                { prodos: o.s.prodos, name: o.s.name });
    eq('the written sector survives a remount of the ' + o.s.kind,
       [...again.read(t, s)], [...wrote]);
    let moved = 0;
    for (let tt = 0; tt < again.tracks; tt++) {
      for (let ss = 0; ss < again.perTrack; ss++) {
        if (tt === t && ss === s) continue;
        const a = o.sec.read(tt, ss);
        if (!a) continue;
        const b = new A.Sectors(o.s.kind, new ctx.Uint8Array(before),
                                { prodos: o.s.prodos }).read(tt, ss);
        if (b && Buffer.compare(Buffer.from(a), Buffer.from(b))) moved++;
      }
      if (tt > 31) break;                    // enough of the disk to prove it
    }
    eq('no other sector on the ' + o.s.kind + ' moved', moved, 0);
  }

  // The whole of a file, out and back in, on each encoding. `.fil` is the
  // carrier: 40 bytes of header and then the file's data stream, which is what
  // DOS keeps in its sectors byte for byte.
  for (const p of ['examples/Alice_v3_840.agc', 'examples/Klondike.agc']) {
    const o = await open(p);
    const e = o.dos.list().filter((f) => f.type === 4)[0];
    const stream = o.dos.read(e);
    const fil = A.fil.build({ raw: e.raw, type: e.type, locked: e.locked, data: stream });
    eq('a .fil reads back as what went into it on ' + o.s.kind,
       (() => { const f = A.fil.parse(fil);
                return [f.name, f.type, f.locked,
                        Buffer.compare(Buffer.from(f.data), Buffer.from(stream))]; })(),
       [e.name, e.type, e.locked, 0]);
    const free = o.dos.freeCount();
    const put = o.dos.create('ЗАПИСЬ', e.type, stream, {});
    const back = o.dos.find('ЗАПИСЬ');
    eq('a written file comes back byte for byte on ' + o.s.kind,
       Buffer.compare(Buffer.from(o.dos.read(back)), Buffer.from(stream)), 0);
    eq('and it is accounted for in the free map on ' + o.s.kind,
       [o.dos.freeCount(), free - put.sectors,
        mapAgreesWithFiles(o.dos).wrong],
       [free - put.sectors, free - put.sectors, 0]);
    const gone = o.dos.remove(back);
    eq('deleting it gives the sectors back on ' + o.s.kind,
       [gone, o.dos.freeCount()], [put.sectors, free]);
    eq('and leaves a tombstone that remembers the track on ' + o.s.kind,
       (() => { const d = o.dos.list({ deleted: true })
                            .filter((f) => f.deleted && f.name === 'ЗАПИСЬ')[0];
                return d ? d.tsTrack : null; })(), put.track);
    eq('a deleted file is not in the plain listing on ' + o.s.kind,
       o.dos.match('ЗАПИСЬ').length, 0);
  }

    // A keystroke meant for the page, not for the machine. The listener is on
  // `window` and calls preventDefault, so without this a rename field or a
  // text editor in a panel gets nothing typed into it.
  {
    const into = A.keyboard.typingInto;
    eq('a focused field, a box and a menu keep their own keys',
       ['INPUT', 'TEXTAREA', 'SELECT'].map((tagName) => into({ tagName })),
       [true, true, true]);
    eq('and so does anything editable in place',
       into({ tagName: 'DIV', isContentEditable: true }), true);
    // A button stays focused after it is clicked, and the machine has to go on
    // taking keys after somebody has pressed Pause.
    eq('a button does not, nor the page itself',
       [into({ tagName: 'BUTTON' }), into({ tagName: 'CANVAS' }),
        into({ tagName: 'BODY' }), into(null)],
       [false, false, false, false]);
  }

// --- basic: an A file, back into a listing ---------------------------------
  //
  // The spelling is the machine's: both factory tests were listed at a `]`
  // prompt and the lines below are what their screens said, character for
  // character.
  {
    const B = A.basic;
    // A program built by hand, so every part of the format is one place:
    // pointer, number, tokens, a string, a name out of the table, a REM, and
    // the `00 00` that ends it. The pointers are nonsense on purpose — nothing
    // reads them but the zero.
    const prog = [
      0x11, 0x08, 0x0a, 0x00,                            // line 10
      0xba, 0x22, 0xc1, 0xc2, 0x22, 0x3b, 0x01, 0x02, 0x00,  // PRINT "AB"; <2>
      0x22, 0x08, 0x14, 0x00,                            // line 20
      0xad, 0x01, 0x01, 0xcf, 0x30, 0xc4, 0x33, 0x30, 0x00,  // IF <1> > 0 THEN 30
      0x33, 0x08, 0x1e, 0x00, 0xb2, 0xd4, 0xc1, 0xcb, 0x3a, 0xbf, 0x00,  // REM
      0x00, 0x00,                                        // and that is the end
      0x00, 0x53, 0xd4, 0x43, 0x4f, 0xcc, 0x00,          // pad, ST, COL, end
      0x03, 0x00, 0x00, 0x00,                            // the four-byte tail
    ];
    const got = B.list(new ctx.Uint8Array(prog));
    eq('the name table is read off the end of the program', got.names, ['ST', 'COL']);
    eq('a token carries a space each side, a name one in front',
       B.text(new ctx.Uint8Array(prog)).split('\n').slice(0, 3),
       ['10  PRINT "AB"; COL', '20  IF  ST > 0 THEN 30', '30  REM TAK:?']);
    eq('and a REM takes the rest of the line, colon and all',
       got.rows[2].parts.map((p) => p.kind + ':' + p.text),
       ['kw: REM ', 'rem:TAK:?']);
    eq('a string is one piece, so a $8D inside it is not a token',
       got.rows[0].parts.map((p) => p.kind), ['kw', 'str', 'txt', 'name']);
    eq('a file that stops mid-program says so rather than stopping quietly',
       B.list(new ctx.Uint8Array(prog.slice(0, 20))).error,
       'the last line runs off the end of the file');

    // And against the two disks that were listed on the machine.
    {
      const d7 = await open('examples/TESTCOM7_840.agc');
      const e = d7.dos.find('TEST');
      const rows = B.text(A.dosfile.body(d7.dos, e, d7.dos.read(e))).split('\n');
      eq('the Agat-7 test lists the way the Agat-7 listed it',
         rows.filter((l) => /^(1690|1710) /.test(l)),
         ['1690  IF  ST > 0 THEN 1720', '1710  POKE ¤C010,0: RETURN ']);
      const d9 = await open('examples/TESTKOM9_840.agc');
      const e9 = d9.dos.find('TEST');
      const r9 = B.text(A.dosfile.body(d9.dos, e9, d9.dos.read(e9))).split('\n');
      eq('and the Agat-9 test the way the Agat-9 did, names and all',
         [r9[5], r9[6]],
         ['15  TEXT= 2: NORMAL : HOME ', '20  DIM  ERR¤(12), COL(15), RAND(15)']);
      // The one place the two disagree: `!` gets a row of its own, which is
      // what the machine does, without the assembler's columns.
      eq('an ! statement is a row of its own, with no number on it',
         r9.slice(2, 5), ['10  * ¤20:', ' ! ¤00400020', ' ! :']);
    }
  }

// --- dosfile: what a file is on the way in and on the way out -------------
  //
  // The layer `tools/dos.js` and the page's panel both go through, so a slip
  // here is a slip in two places at once.
  {
    const o = await open('examples/Alice_v3_840.agc');
    const F = A.dosfile;

    // The dump the panel's popup shows. 16 bytes to a line, split in two
    // eights, and the text column is what the machine draws for each byte —
    // `$E0` is `Ю` on both fonts, and a `$8D` line ending is a dot, so the
    // columns hold.
    {
      const b = new ctx.Uint8Array(20);
      for (let i = 0; i < 20; i++) b[i] = 0xe0 + i;
      b[3] = 0x8d;
      eq('a dump is an offset, sixteen bytes and their characters',
         F.hexdump(b, 0x4c00).split('\n'),
         ['4C00  E0 E1 E2 8D E4 E5 E6 E7  E8 E9 EA EB EC ED EE EF  ЮАБ.ДЕФГХИЙКЛМНО',
          '4C10  F0 F1 F2 F3                                       ПЯРС']);
      eq('the short last line keeps its text column where the ones above it are',
         F.hexdump(b, 0x4c00).split('\n').map((l) => l.indexOf(A.chars.glyph(b[0]))),
         [6 + 16 * 3 + 2, -1]);
      eq('and the offsets are the file\'s own where nobody says otherwise',
         F.hexdump(b.subarray(0, 3), 0),
         '0000  E0 E1 E2                                          ЮАБ');
      eq('past 64K the offset takes the digits it needs, all the way down',
         F.hexdump(new ctx.Uint8Array(17), 0xfff8).split('\n').map((l) => l.split(' ')[0]),
         ['0FFF8', '10008']);
    }

    // The long view's fields, against what the catalog and the file itself say.
    const b = o.dos.find('RUS_ALICE_GAME');
    eq('describe reads the B file\'s own address and length',
       F.describe(o.dos, b),
       { tsTrack: 20, tsSector: 20, sectors: 162, lists: 2, len: 41280, addr: 0x1097 });
    // The catalog's count is one byte and saturates; the chain is what is real.
    const big = o.dos.find('A.ROOM');
    eq('and the chain, where the catalog byte has run out',
       [big.sectors, F.describe(o.dos, big).sectors], [255, 256]);
    // A D file declares neither, so there is nothing to declare.
    eq('a type that says nothing about itself says nothing',
       Object.keys(F.describe(o.dos, o.dos.find('A.SAVE'))).join(),
       'tsTrack,tsSector,sectors,lists');

    // A file whose own length needs sectors the chain does not have. This is
    // the one thing the panel colors a row for, so it has to be found, and it
    // has to stay rare: not one file on the disks in `examples/` has it.
    {
      const lying = new ctx.Uint8Array(100);
      lying[0] = 0x58; lying[1] = 0x02;                  // says 600 bytes
      o.dos.create('ЛЖЕЦ', 0x02, lying, {});
      const l = o.dos.find('ЛЖЕЦ');
      eq('a declared length past the last sector is a warning',
         F.describe(o.dos, l).warn,
         'the declared length runs 346 bytes past the last sector');
      o.dos.remove(l);
      eq('and an honest one is not',
         F.describe(o.dos, o.dos.find('RUS_ALICE_GAME')).warn, undefined);
    }

    // Out: the four ways, each the length its type implies.
    const raw = F.unpack(o.dos, b, 'raw'), body = F.unpack(o.dos, b, 'body');
    const fil = F.unpack(o.dos, b, 'fil');
    eq('raw is whole sectors, body is the length the file declares, and a .fil'
       + ' is the stream with 40 bytes in front',
       [raw.bytes.length % 256, body.bytes.length,
        fil.bytes.length - raw.bytes.length, fil.name],
       [0, 41280, A.fil.HEADER, 'RUS_ALICE_GAME.fil']);
    // The address prefix is the first four bytes of a B file's stream, and
    // `body` is what is left when they come off.
    eq('and body starts four bytes into the stream',
       Buffer.compare(Buffer.from(body.bytes),
                      Buffer.from(raw.bytes.subarray(4, 4 + 41280))), 0);

    // Text, both ways. `$8D` is the terminator DOS writes and the one it wants
    // back — the round trip has to survive being read as a string.
    const t = F.unpack(o.dos, o.dos.find('ALICE_RUN'), 'text');
    eq('a T file decodes to lines',
       t.text.split('\n').slice(0, 2), ['[RAM2', '[RUN RUS_ALICE_GAME']);
    eq('and the terminator is not a character in it', /[\r\x8d]/.test(t.text), false);
    const there = F.fromText('ЗАПУСK\nBRUN X\n');
    eq('text goes back with bit 7 on and $8D at the ends of the lines',
       [there[0] & 0x80, there[6], there[there.length - 1]], [0x80, 0x8d, 0x8d]);
    eq('and comes back the same', F.toText(there), 'ЗАПУСK\nBRUN X\n');
    eq('a Windows line ending is one line ending',
       F.fromText('A\r\nB').length, F.fromText('A\nB').length);
    // The last line is a line: 136 of the 151 T files in examples/ end with
    // $8D, and a text box does not make the reader press Return at the end.
    eq('a last line with no newline is terminated anyway',
       Array.from(F.fromText('AB')), [0xc1, 0xc2, 0x8d]);
    eq('and one that has one is not terminated twice',
       Array.from(F.fromText('AB\n')), [0xc1, 0xc2, 0x8d]);
    eq('nothing at all is nothing', F.fromText('').length, 0);
    // The $8D some editors put in front of the first line — asm-89's does, and
    // its reader eats the first character of a file without one.
    eq('a leading CR is what the file says about itself',
       ['\nAB', 'AB'].map(F.hasLead), [true, false]);
    eq('and it is taken off the text rather than shown as a blank line',
       [F.dropLead('\nAB'), F.dropLead('AB')], ['AB', 'AB']);
    eq('packing one back on gives what asm-89 writes',
       Array.from(F.pack('ABCDE', { text: true, lead: true }).data),
       [0x8d, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0x8d]);
    eq('and packing without it gives what DOS alone needs',
       Array.from(F.pack('ABCDE', { text: true }).data),
       [0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0x8d]);

    // In: what `put` and the page's Add both hand to `create`.
    eq('a .fil arrives knowing its own name, type and lock mark',
       (() => { const g = F.pack(fil.bytes, {});
                return [g.name, g.type, g.locked,
                        Buffer.compare(Buffer.from(g.data),
                                       Buffer.from(raw.bytes))]; })(),
       ['RUS_ALICE_GAME', 4, false, 0]);
    eq('a plain file is a B file, and gets the address and length prefix',
       (() => { const g = F.pack(new ctx.Uint8Array([1, 2, 3]), { addr: '$2000' });
                return [g.type, Array.from(g.data)]; })(),
       [4, [0x00, 0x20, 3, 0, 1, 2, 3]]);
    eq('a B file with nowhere to load says so',
       (() => { try { F.pack(new ctx.Uint8Array([1]), {}); return 'no throw'; }
                catch (e) { return e.message; } })(),
       'a B file needs a load address');
    eq('an A or an I file gets the length prefix BASIC keeps there',
       Array.from(F.pack(new ctx.Uint8Array([9, 9]), { type: 2 }).data),
       [2, 0, 9, 9]);
    eq('and a type that prefixes nothing is handed over as it is',
       Array.from(F.pack(new ctx.Uint8Array([9, 9]), { type: 0x20 }).data), [9, 9]);
    eq('a raw stream needs to be told what it is',
       (() => { try { F.pack(new ctx.Uint8Array([1]), { raw: true }); return 'no throw'; }
                catch (e) { return e.message; } })(),
       'a raw stream needs a type');
    eq('text packs as a T file', F.pack('A', { text: true }).type, 0);

    // An address is written the way an Agat address is written.
    eq('addresses parse as hexadecimal, however they are spelled',
       ['$2000', '0x2000', '2000', '', undefined].map((v) => F.parseAddr(v)),
       [0x2000, 0x2000, 0x2000, -1, -1]);
    eq('and one that is not an address is named in the message',
       (() => { try { F.parseAddr('zz', '--addr=zz'); return 'no throw'; }
                catch (e) { return e.message; } })(),
       '--addr=zz: not an address');

    // The names files get when they arrive from and leave for a file system.
    eq('a name for the host loses what a directory would not take',
       F.outName({ name: 'A/B\u0001C' }, '.fil'), 'A_B_C.fil');
    eq('and a name from one loses its directory and its extension',
       ['/tmp/snake.fil', 'Snake.FIL', 'snake'].map(F.defaultName),
       ['SNAKE', 'SNAKE', 'SNAKE']);
  }

  // The lock mark, which is one bit of the type byte and is written back
  // through the whole entry.
  {
    const o = await open('examples/TESTCOM7_840.agc');
    const e = o.dos.find('TEST.DATA');
    o.dos.setLocked(e, true);
    const again = o.dos.find('TEST.DATA');
    eq('locking a file keeps everything else about it',
       [again.locked, again.typeLetter, again.tsTrack, again.tsSector,
        again.sectors, again.name],
       [true, 'B', e.tsTrack, e.tsSector, e.sectors, 'TEST.DATA']);
    o.dos.setLocked(again, false);
    eq('and unlocking it puts it back', o.dos.find('TEST.DATA').locked, false);
  }

  // What a disk that is not a DOS disk says.
  {
    const s = A.sniff(new ctx.Uint8Array(
      fs.readFileSync(path.join(H.ROOT, 'examples/rise-out.dsk'))), 'rise-out.dsk');
    eq('a disk with no VTOC says so',
       (() => {
         try { new A.Dos33(new A.Sectors(s.kind, new ctx.Uint8Array(s.payload), {}));
               return 'no throw'; } catch (e) { return e.message; }
       })(),
       'track 17 sector 0 is not a DOS 3.3 VTOC');
  }
}

// --- the paper --------------------------------------------------------------
//
// Geometry only: given a needle mask and a place, where does the ink go, and
// which sheet is it on. No printer, so nothing here waits on one.
{
  const sheet = (o) => new A.Paper(o);
  const rows = (p, i) => {
    const g = p.page(i), out = [];
    for (let y = 0; y < p.depth(i); y++) {
      for (let x = 0; x < g.width; x++) {
        if (g.ink[y * g.width + x]) { out.push(y); break; }
      }
    }
    return out;
  };
  const span = (r) => (r.length ? [r[0], r[r.length - 1]] : null);

  // A sheet is its own size, and dpi is the only thing that scales it.
  eq('A4 at 180 dpi', [sheet({}).width, sheet({}).height], [1489, 2104]);
  eq('the same sheet at 360', [sheet({ dpi: 360 }).width, sheet({ dpi: 360 }).height],
     [2977, 4208]);
  eq('A3 is the wider one', sheet({ size: 'A3' }).width, 2104);
  eq('a roll has no height of its own', sheet({ size: 'roll' }).height, 0);
  eq('and no such paper is refused',
     (() => { try { sheet({ size: 'A5' }); return 'no throw'; } catch (e) { return e.message; } })(),
     'paper: no such size: A5');

  // The nine needles are 1/72" apart, so at 180 dpi they are 2.5 px apart and
  // the column they make is 8 * 2.5 deep plus the dot itself.
  {
    const p = sheet({});
    p.strike(0x1ff, 0, 0);
    eq('nine needles, top one at the top of the sheet', span(rows(p, 0)), [0, 21]);
    eq('...and the first alone reaches only as far as a dot', (() => {
      const q = sheet({}); q.strike(0x001, 0, 0); return span(rows(q, 0));
    })(), [0, 1]);
    eq('...the ninth sits 8/72 inch below it', (() => {
      const q = sheet({}); q.strike(0x100, 0, 0); return span(rows(q, 0));
    })(), [19, 21]);
  }

  // A carriage step is 1/120", a paper step 1/240", so at 240 dpi a strike 120
  // steps along and 240 steps down lands a dot centred one inch into each.
  {
    const p = sheet({ dpi: 240 });
    p.strike(0x001, 120, 240);
    const b = p.bounds(0);
    eq('one inch across and one inch down, at 240 dpi',
       [b.x + (b.width - 1) / 2, b.y + (b.height - 1) / 2], [240, 240]);
  }

  // Ink adds up, which is what makes an overstrike visible.
  {
    const p = sheet({});
    const at = 40 * 180 / 120;              // the dot's middle, in pixels
    p.strike(0x001, 40, 0);
    const once = p.page(0).ink[at];
    p.strike(0x001, 40, 0);
    const twice = p.page(0).ink[at];
    eq('striking twice in one place is darker than once', [once > 0, twice > once], [true, true]);
    eq('...and two strikes are counted as two', p.strikes, 2);
  }

  // A page ends where the form does.
  {
    const p = sheet({ form: 2400 });          // 10 inches
    p.strike(0x001, 0, 0);
    p.strike(0x001, 0, 2400);                 // the first line of the next form
    p.strike(0x001, 0, 4800);
    eq('three forms make three sheets', p.count(), 3);
    eq('and each starts at the top of its own', [span(rows(p, 1)), span(rows(p, 2))],
       [[0, 1], [0, 1]]);
  }

  // A form longer than the sheet runs off the bottom, as it would on paper.
  {
    const p = sheet({ form: 2916 });          // what the printer itself does
    p.strike(0x001, 0, 2900);                 // still inside the form, past A4
    eq('ink below the sheet is lost, not wrapped', [p.lost, p.count()], [1, 0]);
  }

  // A roll is as long as what was printed on it.
  {
    const p = sheet({ size: 'roll' });
    p.strike(0x001, 0, 0);
    eq('a roll starts short', p.depth(0) < 100, true);
    p.strike(0x001, 0, 2400);
    eq('...and grows to reach the ink', p.depth(0) >= Math.round(2400 * 180 / 240), true);
    eq('...without ever splitting', p.count(), 1);
  }

  // Where the ink actually is, for a crop.
  {
    const p = sheet({});
    p.strike(0x001, 120, 240);
    const b = p.bounds(0);
    eq('bounds find the one dot', [b.width <= 4, b.height <= 4, b.x > 170, b.y > 170],
       [true, true, true, true]);
    eq('and an untouched sheet has none', p.bounds(5), null);
  }
}

// --- pages handed over as they finish ----------------------------------------
{
  const made = (o) => new A.Paper(Object.assign({ size: 'A4', dpi: 90, form: 2400 }, o));

  // Pages go out in order, and a form fed past is a blank sheet in the stack
  // rather than a hole in the numbering.
  {
    const got = [];
    const p = made({ retain: 1, onPage: (i) => got.push(i) });
    p.strike(0x001, 100, 0);
    p.strike(0x001, 100, 3 * 2400);      // two forms fed past
    p.finish();
    eq('every page is handed over, blanks included', got, [0, 1, 2, 3]);
  }

  // Only `retain` of them are alive, which is the whole point.
  {
    let peak = 0;
    const p = made({ retain: 2, onPage: () => {} });
    for (let k = 0; k < 20; k++) {
      p.strike(0x001, 100, k * 2400);
      peak = Math.max(peak, p.sheets.filter(Boolean).length);
    }
    eq('twenty pages, never more than three buffers', peak <= 3, true);
  }

  // АР2 j n winds the paper back; far enough back is a jam, not lost ink.
  {
    const p = made({ retain: 2, onPage: () => {} });
    p.strike(0x001, 100, 4 * 2400);      // pages 0 and 1 go, 2 3 4 stay
    p.strike(0x001, 100, 3 * 2400);      // back a page, still in the window
    eq('winding back inside the window is fine', [p.jammed, p.lost], [0, 0]);
    p.strike(0x001, 100, 0);             // back to page 0, long gone
    eq('...and past it is a jam, not lost ink', [p.jammed, p.lost], [1, 0]);
  }

  // With nobody listening, nothing is let go of.
  {
    const p = made({});
    p.strike(0x001, 100, 0);
    p.strike(0x001, 100, 5 * 2400);
    eq('no onPage, so every page is still there', [p.count(), p.jammed], [6, 0]);
  }
}

// --- the PDF ------------------------------------------------------------------
//
// Structure only: the deflating is the platform's, so the pages here are given
// a payload straight out rather than made from ink.
{
  const text = (b) => Buffer.from(b).toString('latin1');
  const pdf = new A.Pdf({ dpi: 180 });
  pdf.image(360, 540, new ctx.Uint8Array([1, 2, 3]));
  const early = pdf.fork();
  pdf.image(360, 540, new ctx.Uint8Array([4, 5]));
  const out = text(pdf.finish());

  eq('it says what it is', out.slice(0, 8), '%PDF-1.4');
  eq('and where it ends', out.trim().slice(-5), '%%EOF');
  eq('two pages counted', /\/Type \/Pages \/Count 2/.test(out), true);
  eq('...both of them listed', /\/Kids \[3 0 R 6 0 R\]/.test(out), true);
  eq('a page is 180 dpi turned into points', /\/MediaBox \[0 0 144\.00 216\.00\]/.test(out), true);
  eq('the image is grey and deflated',
     /\/ColorSpace \/DeviceGray \/BitsPerComponent 8\n   \/Filter \/FlateDecode \/Length 3/.test(out), true);
  eq('eight objects, and the free one', /xref\n0 9\n0000000000 65535 f /.test(out), true);

  // Every offset in the table has to land on the object it claims.
  {
    // "xref", the range, the free entry, then one row an object.
    const rows = out.slice(out.indexOf('xref\n')).split('\n').slice(3, 11);
    const bad = rows.map((r, i) => {
      const at = parseInt(r.slice(0, 10), 10);
      return out.slice(at, at + 8).indexOf((i + 1) + ' 0 obj') === 0 ? null : i + 1;
    }).filter(Boolean);
    eq('and the cross-reference table points at all eight', bad, []);
  }
  eq('finishing is not the end of it: the same file again', text(pdf.finish()), out);
  eq('a fork holds the pages it was made with and no later ones',
     [/\/Count 1 /.test(text(early.finish())), pdf.pages], [true, 2]);
}
