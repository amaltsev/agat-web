// СМ6337 — the printer itself, as a machine of its own: the БЦУ-1 control
// board running the factory firmware, and as much of the БУМП-1 mechanism board
// and the mechanism behind it as turns the board's outputs into a carriage
// position, a paper position and needles struck.
//
// Sources, and what is cited as what below:
//
//   РЭ      Дб3.043.005 РЭ, the СМ6337 / СМ6337.06 manual (oldpc.su). §8.1 is
//           the board, рис. 8.1 its schematic, рис. 8.2 the address decoders,
//           табл. 8.1 the ports, §8.4 the mechanism board.
//   the firmware   SM6337.D27/.D28/.D29, three К573РФ6А of 8K. Addresses are
//           the firmware's own, D27 at $0000.
//
// ---- the board ----------------------------------------------------------------
//
// КР580ВМ80А (D9) at 2 MHz from a КР580ГФ24, whose Ф2ТТЛ also clocks the
// timers: one T-state is one timer clock, and `cpu.cycles` is the time base for
// everything here, 0.5 µs a unit.
//
//   $0000-$5FFF  ROM, D27 D28 D29
//   $6000-$77FF  RAM, three К537РУ10 (D32-D34). The firmware keeps the receive
//                buffer at $6000 (1K or 4K, S6), tables at $7000 and its
//                variables at $7400 under a stack from $7800
//
//   $40      w   D35, a КР580ИР82: needles 1-8. The write is also СТР.ПЕЧ, the
//                strobe that fires them (РЭ §8.1)
//   $41      w   the same, and the address line is needle 9: D30.1 latches A0
//   $48 $49      D18, КР580ВВ51А, the Стык С2 serial port: data, control
//   $50-$53      D17, КР580ВИ53: carriage and head timing, below
//   $58-$5B      D24, КР580ВИ53: 0 the baud rate, 1 the bell's pitch, 2 its length
//   $78 $79      D11, КР580ВН59
//   $80      r   D6.1, four status lines, below
//   $80-$83  w   direction: D25 latches the address, A0 as ВМА0, A1 as ВМА1
//   $84-$87  r   the DIP switches: A0 selects S6, A1 selects S5
//   $84      w   ШАГ2, one step of the paper motor
//   $88      r   D4, the ИРПР-М data latch; the read is also the acknowledge
//   $88      w   СБР.АВР, clears the head-fault latch on the БУМП-1
//   $8C      r   the four keys, low when pressed
//   $8C      w   "управление длинной строки" (табл. 8.1); see `longLine`
//   $9C-$9F  w   "резерв" in the РЭ, a wire to the БУМП-1 all the same; the
//                firmware writes $9D as the carriage starts and $9C as it stops
//   $AC-$AF  w   the lamps, latched from the address: A0 low lights АВР, A1
//                low lights КР
//   $BC-$BF  w   D30.2, latched from A0: whether D17's OUT2 reaches ШАГ1
//
// Five of those groups latch **address** lines and ignore the data bus — D25 is
// a К155ТМ7 with MA0, MA1 and their I/O mirrors MA8, MA9 on its D inputs — which
// is why the firmware's OUTs to them never load A first.
//
// D17, рис. 8.1: CLK1 and CLK2 are Ф2ТТЛ; **CLK0 is OUT2**.
//
//   counter 2  mode 2, the step rate. Each low pulse on OUT2 is one ШАГ1 while
//              D30.2 lets it through
//   counter 0  mode 0, counts those pulses. Terminal count is IR2, where the
//              firmware loads the next stage of the ramp or the next stretch
//              of the line. A stage loaded with N is N+1 pulses long and N
//              steps: the pulse that loads the count does not move the
//              carriage. Why is not known; see the OUT2 handler below
//   counter 1  mode 3, the dot clock. IR3 is OUT1 through the inverter D7.3, so
//              its **falling** edge, where the firmware writes the next column
//              to $40
//
// The inverter is what makes the firmware's timing work. Its IR3 handler stops
// the dot clock itself, by writing counter 1's control word again after the last
// column of the last character ($1E22), and a control word leaves OUT1 high:
// on the rising edge that would be one more IR3, taken with the "fetch a
// character" state at $7419 already reset, and every line after the first would
// start with a stray glyph and lose its last. On the falling edge the stop is
// 0.2 ms clear of the next request and of IR2, the step count running out, on
// the other side. Setting mode 3 at power-on is quiet for the same reason.
//
// РЭ §8.1's prose gives counter 0 to IR3 and counter 1 to IR2. The schematic
// takes OUT0 to the ВН59 on bus wire 15, which is IR2, and the firmware's IR2
// handler is the one that loads counters 0 and 2 while its IR3 handler is the
// one that writes $40; the prose has the two the wrong way round.
//
//   IR0  АВР.ПГ, a head fault from the БУМП-1
//   IR1  SD1, the "датчик начала печати" at the left end of the carriage's run
//   IR2  D17 OUT0        IR3  D17 OUT1
//   IR4  a key           IR5  an ИРПР-М byte          IR6  a serial byte
//
// The ВН59 is programmed edge-triggered with its CALL table at $2E00.
//
// D6.1 at $80: bit 0 is a jumper, high on the A3 machine — the firmware picks a
// line of $0750 steps with it and $03C0 without. Bit 1 is SD2, the paper sensor,
// high with paper in. Bit 2 is SD1, which nothing reads. Bit 3 is the /STROBE
// line itself, high while the host holds it low: the IR5 handler at $2E63 waits
// there for the pulse to end before it reads $88, so the data is only trusted
// once the host has let go. D5.1, which the strobe sets and that read clears, is
// BUSY and IR5 and is not readable.
//
// ---- the mechanism ------------------------------------------------------------
//
// Both motors are four-phase 1.8° steppers, ДШИ-200-1-2 (РЭ §8.4.3), and the
// phases are none of the firmware's business: on the БУМП-1 a counter and a PROM
// per motor turn a step pulse and a direction level into the four windings
// (§8.4.4, §8.4.6). So a motor here is a position that a pulse moves by one.
//
//   carriage  ШАГ1 with ВМА0 high steps right. A step is 1/120": the firmware's
//             line is 960 steps on the 8" machine, and a character at 2.54 mm
//             is 12 of them. 400 to 2200 steps a second up a table at $2C0D
//   paper     ШАГ2 with ВМА1 low feeds forward. A step is 1/240": the 4,23 mm line
//             is 40 of them, and АР2 A n, "n x 0,353 mm", feeds 20 for n = 6
//   SD1       covered while the carriage is at or left of step 0. IR1 is its
//             leading edge
//   head      a write to $40/$41 strikes every needle whose bit is **low**, for
//             the 290 µs of one-shot D9.1 on the БУМП-1 (§8.4.2). D7 is the top
//             needle and D0 the eighth; the ninth, below them, is $40 against
//             $41
//
// A needle does not touch the paper at the instant it is fired: the current has
// to rise (D9.2, 100-300 µs, §8.4.2) and the needle has to cross the 0,30-0,45 mm
// gap to the platen (РЭ.06 п.12, прим.3). The carriage does not stop for it, so
// the dot lands downstream of the firing point, and on the return pass it lands
// downstream the other way — twice the offset between one line and the next.
// `flight`, in microseconds, is how long that takes; `onStrike` is given the
// carriage position the needle actually reaches. The manual times the energizing
// pulse and the current rise but never the flight itself, so the default is 0 —
// what can be shown — and the 290 µs pulse is its upper bound, since a needle
// that has not struck by then is not going to. What the firmware does about it
// is nothing: §4.3 prints graphics in one direction only, and АР2 U 1 offers the
// same for text, which is the design's answer instead of a trim.
//
// Whoever wants the print listens:
//
//   onStrike(needles, x, y, t)   needles: bit 0 is needle 1 … bit 8 is needle 9,
//                                set for a needle that struck; x in carriage
//                                steps, y in paper steps, t in T-states
//   onCarriage(x, t)  onPaper(y, t)  onLamp(name, lit)  onBell(on)
//
// Not here yet: the serial port is a stub that is always ready to send and never
// receives, so S5 has to say ИРПР-М; the head-fault line never rises.
(function (AGAT) {
  'use strict';

  var HZ = 2000000;
  var KEYS = { 'ПС': 0x01, 'ПФ': 0x02, 'ТЕСТ': 0x04, 'КР': 0x08 };

  // roms: the decoded bundle, for `sm6337d27`, `sm6337d28` and `sm6337d29`.
  // opts: wide (the A3 jumper), s5, s6 (the switches as the firmware reads
  // them), home (where the carriage is found at power-on, in steps), flight.
  function SM6337(roms, opts) {
    var self = this, i, part;
    opts = opts || {};
    this.rom = new Uint8Array(0x6000);
    for (i = 0; i < 3; i++) {
      part = roms['sm6337d' + (27 + i)];
      if (!part || part.length !== 0x2000) {
        throw new Error('sm6337: roms.sm6337d' + (27 + i) + ' is not an 8K ROM');
      }
      this.rom.set(part, i * 0x2000);
    }
    this.ram = new Uint8Array(0x1800);
    this.cpu = new AGAT.CPU8080(this);
    this.pic = new AGAT.I8259();
    this.d17 = new AGAT.I8253();
    this.d24 = new AGAT.I8253();

    this.wide = !!opts.wide;
    this.s5 = opts.s5 === undefined ? 0x0e : opts.s5;     // as the factory sets them,
    this.s6 = opts.s6 === undefined ? 0x3e : opts.s6;     // РЭ табл. 7.4 and 7.5
    this.paperIn = true;
    this.keys = 0;

    this.flight = opts.flight === undefined ? 0 : opts.flight;
    this.x = opts.home === undefined ? 40 : opts.home;
    this.y = 0;
    this.vma0 = false; this.vma1 = false;
    this.step1 = false;
    this.reserve = false;
    this.lampAvr = false; this.lampKr = false;
    this.longLine = 0;

    this.latch = 0;           // D4
    this.strobed = false;     // D5.1
    this.strobeEnd = 0;       // /STROBE is low until then
    this.usartMode = true;    // the ВВ51's next control write is a mode word

    this.stepAt = 0;          // when the carriage last moved, and how long it
    this.stepPeriod = 0;      // had taken to get there; a strike lands between two
    this.stepDir = 1;
    this.last = 0;            // cpu.cycles the timers have been brought up to
    this.onStrike = null; this.onCarriage = null; this.onPaper = null;
    this.onLamp = null; this.onPort = null;

    // The pulse that loads a count into counter 0 is not a step. Nothing on
    // рис. 8.1 says so — OUT2 is CLK0, and ШАГ1 is OUT2 through D26.1, D26.4
    // and D36 with D30.2 as the enable — but the firmware plans every move on
    // it. It crosses six spaces as one stage of 72 and the same cells
    // backwards as a skip of 60 and a glyph of 12, and a line shorter than the
    // one before comes back as a skip of 48 and a glyph of 12. At N+1 steps a
    // stage the two-stage pass is a step longer than the one-stage one and the
    // head comes home a step further left every such line: TOR's boxes printed
    // as a ladder, and an 81-column line lost its last character. At N steps
    // and N+1 pulses both close and every line starts in the same column. N
    // pulses as well moves IR2 a step earlier against the dot clock, and
    // whichever edge IR3 takes, lines lose glyphs or grow stray ones. The
    // cause is most likely in how the ВИ53 loads a count, where the 8254 data
    // sheet's N+1 is the only statement there is.
    this.d17.counters[2].onOut = function (level, t) {
      var c0 = self.d17.counters[0], loading;
      if (level) return;
      loading = c0.armed && c0.loading;
      c0.tick(1, t);
      if (self.step1 && !loading) self.moveCarriage(t);
    };
    this.d17.counters[0].onOut = function (level) { self.pic.setIR(2, level); };
    this.d17.counters[1].onOut = function (level) { self.pic.setIR(3, !level); };
  }

  SM6337.HZ = HZ;
  SM6337.KEYS = KEYS;

  // Whether a ROM bundle has the firmware in it.
  SM6337.hasRoms = function (roms) {
    for (var i = 27; i <= 29; i++) {
      if (!roms || !roms['sm6337d' + i] || roms['sm6337d' + i].length !== 0x2000) return false;
    }
    return true;
  };

  SM6337.prototype.reset = function () {
    this.pic = new AGAT.I8259();
    this.strobed = false;
    this.usartMode = true;
    this.cpu.reset();
  };

  // ---- the mechanism ------------------------------------------------------

  SM6337.prototype.moveCarriage = function (t) {
    var was = this.x <= 0;
    this.stepPeriod = t - this.stepAt;
    this.stepAt = t;
    this.stepDir = this.vma0 ? 1 : -1;
    this.x += this.vma0 ? 1 : -1;
    if (this.onCarriage) this.onCarriage(this.x, t);
    if ((this.x <= 0) !== was) this.pic.setIR(1, this.x <= 0);
  };

  SM6337.prototype.movePaper = function (t) {
    this.y += this.vma1 ? -1 : 1;
    if (this.onPaper) this.onPaper(this.y, t);
  };

  // Where the needle fired at `t` comes down, in carriage steps. The carriage
  // does not wait on the step it is standing on: the dot clock is the head's
  // own and the two are not locked, so a strike falls between steps, and
  // `landing` says where by interpolating from the last step at the speed that
  // step was taken. Rounding this to the step would be lossy rather than
  // simply coarse — quality print (§4.9's 18x23 matrix) runs the dot clock at
  // twice the step rate, and two of its columns to a step become one.
  SM6337.prototype.landing = function (t) {
    if (!this.stepPeriod) return this.x;
    return this.x + this.stepDir * (t - this.stepAt + this.flight * 2) / this.stepPeriod;
  };

  SM6337.prototype.lamps = function (avr, kr) {
    if (avr !== this.lampAvr) { this.lampAvr = avr; if (this.onLamp) this.onLamp('АВР', avr); }
    if (kr !== this.lampKr) { this.lampKr = kr; if (this.onLamp) this.onLamp('КР', kr); }
  };

  // ---- the panel and the cable ---------------------------------------------

  // Any key going down is INT1, and IR4.
  SM6337.prototype.key = function (name, down) {
    var bit = KEYS[name], was = this.keys;
    if (!bit) throw new Error('no such key: ' + name);
    this.keys = down ? was | bit : was & ~bit;
    this.pic.setIR(4, this.keys !== 0);
  };

  // BUSY as the cable sees it: a byte is waiting in D4.
  SM6337.prototype.busy = function () { return this.strobed; };

  // A byte on the data lines and a /STROBE pulse of `width` T-states, 2 µs if
  // not said. False, and nothing taken, while the last one has not been read.
  SM6337.prototype.send = function (v, width) {
    if (this.strobed) return false;
    this.strobe(true, v);
    this.strobeEnd = this.cpu.cycles + (width || 4);
    return true;
  };

  // /STROBE as a level, for a host that holds it as long as it likes: going low
  // latches `v` into D4 and sets D5.1, going high ends the pulse the IR5
  // handler waits out. A byte strobed over one not yet read overwrites it, as
  // D4 would, and raises no second IR5 — the line is already up.
  SM6337.prototype.strobe = function (low, v) {
    if (low) {
      this.latch = v & 0xff;
      this.strobed = true;
      this.strobeEnd = Infinity;
      this.pic.setIR(5, true);
    } else if (this.strobeEnd > this.cpu.cycles) {
      this.strobeEnd = this.cpu.cycles;
    }
  };

  // ---- the bus --------------------------------------------------------------

  SM6337.prototype.read = function (a) {
    if (a < 0x6000) return this.rom[a];
    if (a < 0x7800) return this.ram[a - 0x6000];
    return 0xff;
  };

  SM6337.prototype.write = function (a, v) {
    if (a >= 0x6000 && a < 0x7800) this.ram[a - 0x6000] = v;
  };

  SM6337.prototype.inta = function () { return this.pic.inta(); };

  SM6337.prototype.input = function (p) {
    var v = 0xff;
    this.sync();
    switch (p & 0xfc) {
      case 0x48: v = (p & 1) ? 0x05 : 0x00; break;      // ВВ51: TxRDY, TxE
      case 0x50: v = this.d17.read(p); break;
      case 0x58: v = this.d24.read(p); break;
      case 0x78: v = this.pic.read(p); break;
      case 0x80:
        v = 0xf0 | (this.wide ? 1 : 0) | (this.paperIn ? 2 : 0) |
            (this.x <= 0 ? 4 : 0) | (this.cpu.cycles < this.strobeEnd ? 8 : 0);
        break;
      case 0x84:
        if (p & 1) v &= this.s6;
        if (p & 2) v &= this.s5;
        break;
      case 0x88:
        v = this.latch;
        this.strobed = false;
        this.pic.setIR(5, false);
        break;
      case 0x8c: v = ~this.keys & 0xff; break;
    }
    if (this.onPort) this.onPort('r', p, v, this.cpu.cycles);
    return v;
  };

  SM6337.prototype.output = function (p, v) {
    var t = this.cpu.cycles, n, i;
    this.sync();
    if (this.onPort) this.onPort('w', p, v, t);
    switch (p & 0xfc) {
      case 0x40:
        for (n = 0, i = 0; i < 8; i++) if (!(v & (0x80 >> i))) n |= 1 << i;
        if (!(p & 1)) n |= 0x100;
        if (n && this.onStrike) this.onStrike(n, this.landing(t), this.y, t);
        break;
      case 0x48:
        if (!(p & 1)) break;
        if (this.usartMode) this.usartMode = false;
        else if (v & 0x40) this.usartMode = true;       // internal reset
        break;
      case 0x50: this.d17.write(p, v, t); break;
      case 0x58: this.d24.write(p, v, t); break;
      case 0x78: this.pic.write(p, v); break;
      case 0x80: this.vma0 = !!(p & 1); this.vma1 = !!(p & 2); break;
      case 0x84: this.movePaper(t); break;
      case 0x88: break;
      case 0x8c: this.longLine++; break;
      case 0x9c: this.reserve = !!(p & 1); break;
      case 0xac: this.lamps(!(p & 1), !(p & 2)); break;
      case 0xbc: this.step1 = !!(p & 1); break;
    }
  };

  // Bring the timers up to now. Counter 0 is ticked from counter 2's callback.
  SM6337.prototype.sync = function () {
    var now = this.cpu.cycles, n = now - this.last;
    if (n <= 0) return;
    this.d17.counters[1].tick(n, this.last);
    this.d17.counters[2].tick(n, this.last);
    this.d24.counters[0].tick(n, this.last);
    this.d24.counters[1].tick(n, this.last);
    this.d24.counters[2].tick(n, this.last);
    this.last = now;
  };

  SM6337.prototype.pollInterrupts = function () {
    this.sync();
    this.cpu.intLine = this.pic.intLine();
  };

  // Run for so many seconds of the printer's own time.
  SM6337.prototype.run = function (seconds) {
    this.cpu.run(Math.round(seconds * HZ));
  };

  // Run until the printer's own clock reads `t`.
  SM6337.prototype.runTo = function (t) {
    if (t > this.cpu.cycles) this.cpu.run(t - this.cpu.cycles);
  };

  // ---- on the end of an Agat's cable --------------------------------------
  //
  // The printer card's cable with this printer on it, which is what
  // `printer-sm6337` fits when the bundle has the firmware. It is the capture
  // cable of src/printer.js — every line change is still written down, and
  // Save: Data is still the bytes — with BUSY answered by the firmware instead
  // of by a setting, and whatever the needles strike landing on `paper`.
  //
  // It is always the wide machine, the A3 jumper fitted. What is in it is
  // `paper`'s business: an A4 sheet in the wide machine takes a long line's
  // tail on the platen, as the real one would, and `paper.lost` counts it.
  //
  // ---- one clock ----------------------------------------------------------
  //
  // The Agat's cycles are the time base. The printer is run up to the Agat's
  // `now`, at 2 MHz against CPU_HZ, before anything the card does reaches it
  // and before anything it answers is read, so it is never ahead of the
  // machine and never behind anything the machine can see. Between those,
  // `sync` is the frame loop's, to keep the head moving while the program is
  // busy with something else; whether it is called changes when a strike is
  // reported and nothing else.
  //
  // `base` is where the two clocks were lined up: at the first call, and again
  // after the machine's clock has jumped — a snapshot restored, the cable moved
  // into a rebuilt machine. The printer is a machine on the table and is not
  // rewound with the one it is plugged into.
  //
  // ---- the lines ----------------------------------------------------------
  //
  // /STROBE falling is a byte exactly when the capture counts one
  // (Printer.takes): these cables carry no INIT, so what a real СМ6337 made of
  // RESET dropping the strobe line is not known, and a byte the capture does
  // not have is a byte Save: Data would not have either. The rise ends the
  // pulse. Complemented data is put back, as Printer.bytes does: the jumper
  // says the printer's inputs invert.
  //
  // The firmware's BUSY is D5.1, set by the strobe and cleared when the IR5
  // handler reads the latch; a full buffer holds it by not reading.
  //
  // ---- the paper ----------------------------------------------------------
  //
  // Pages that are finished go to `pdf` compressed and let go of, as the CLI
  // does it; `document()` is those and the pages still on the paper, as a
  // file, without disturbing either. `fired` is every strike since the last
  // `drain()`, for whoever draws the head.
  var MAX_FIRED = 20000;

  function Cable(roms, opts) {
    var self = this;
    opts = opts || {};
    AGAT.Printer.Capture.call(this, opts);
    this.dpi = opts.dpi || 180;
    this.printer = new SM6337(roms, { wide: true });
    this.printer.cpu.reset();
    this.ratio = HZ / AGAT.CPU_HZ;
    this.base = null;
    this.fired = [];
    this.overflow = false;
    this.printer.onStrike = function (n, x, y) {
      self.paper.strike(n, x, y);
      if (self.fired.length >= MAX_FIRED) { self.fired.length = 0; self.overflow = true; }
      self.fired.push(n, x, y);
    };
    this.paper = null;
    this.pdf = null;
    this.chain = null;
    this.load(opts.paper || 'A4', false);
  }

  if (AGAT.Printer) Cable.prototype = Object.create(AGAT.Printer.Capture.prototype);
  Cable.prototype.constructor = Cable;

  Cable.prototype.sync = function (now) {
    var b = this.base, p = this.printer;
    if (!b || now < b[0]) b = this.base = [now, p.cpu.cycles];
    p.runTo(b[1] + Math.floor((now - b[0]) * this.ratio));
  };

  Cable.prototype.control = function (v, now) {
    var was = this.ctl, p = this.printer;
    this.sync(now);
    if (v === was) return;
    AGAT.Printer.Capture.prototype.control.call(this, v, now);
    if (AGAT.Printer.takes(was, v)) {
      p.strobe(true, this.dat ^ (this.jumpers & 0x10 ? 0xff : 0));
    } else if (!(was & 0x80) && (v & 0x80)) {
      p.strobe(false);
    }
  };

  Cable.prototype.data = function (v, now) {
    this.sync(now);
    AGAT.Printer.Capture.prototype.data.call(this, v, now);
  };

  Cable.prototype.reset = function (now) {
    this.sync(now);
    AGAT.Printer.Capture.prototype.reset.call(this, now);
  };

  // Bit 7 is BUSY, bit 6 the jumper that turns it over; `ready` false is the
  // printer switched off, as it is on the capture cable.
  Cable.prototype.status = function (now) {
    var busy;
    this.sync(now);
    busy = !this.ready || this.printer.busy();
    if (this.jumpers & 0x40) busy = !busy;
    return this.jumpers | (busy ? 0x80 : 0);
  };

  Cable.prototype.loadState = function (s) {
    AGAT.Printer.Capture.prototype.loadState.call(this, s);
    this.base = null;
  };

  // Into a machine that is not the one the clock was lined up against, and
  // starting a new capture there, as a restored machine does.
  Cable.prototype.replug = function () {
    this.base = null;
    this.clear();
  };

  // A fresh sheet of `size`, loaded with its top edge at the head, as the
  // first one is at power-on. `keep` sends what was printed on the old paper
  // to the PDF first; without it the stack is torn off and thrown away.
  //
  // The firmware is not told. Its form feed counts from where it has always
  // counted, so on a sheet loaded partway down a form the next page break is
  // not at the sheet's foot — on a real machine, the operator lining up the
  // top of form by hand.
  Cable.prototype.load = function (size, keep) {
    var self = this, old = this.paper;
    var pdf;
    if (old && keep) old.finish();
    if (!keep || !this.pdf) {
      this.pdf = new AGAT.Pdf({ dpi: this.dpi });
      this.chain = Promise.resolve();
    }
    pdf = this.pdf;
    this.paper = new AGAT.Paper({
      size: size, dpi: this.dpi, top: this.printer.y,
      onPage: function (i, page) {
        self.chain = self.chain.then(function () { return pdf.add(page); });
      }
    });
    this.fired.length = 0;
    this.overflow = true;
  };

  // A new capture and a clean sheet: Clear, from the page.
  Cable.prototype.tearOff = function () {
    this.clear();
    if (this.paper) this.load(this.paper.size, false);
  };

  // Every page printed, as PDF bytes, through a promise. The pages still on
  // the paper are copied rather than handed over, so printing goes on.
  Cable.prototype.document = function () {
    var self = this;
    return this.chain.then(function () {
      var doc = self.pdf.fork(), paper = self.paper, next = Promise.resolve(), i;
      function add(page) { next = next.then(function () { return doc.add(page, true); }); }
      for (i = paper.gone + 1; i <= paper.high; i++) add(paper.page(i));
      return next.then(function () { return doc.finish(); });
    });
  };

  // The strikes since the last call, as a flat list of needles, x, y; and
  // whether some were dropped, in which case the whole of the paper wants
  // drawing again.
  Cable.prototype.drain = function () {
    var out = { strikes: this.fired, all: this.overflow };
    this.fired = [];
    this.overflow = false;
    return out;
  };

  SM6337.Cable = Cable;
  AGAT.SM6337 = SM6337;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
