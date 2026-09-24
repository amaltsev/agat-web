// The printer controller, Фг3.089.174, and what is on the end of its cable.
//
// The card is three registers and a ROM, and none of it is a programmable chip:
// a К555ИР27 latch for the data lines, a К555ТМ8 for four control lines, a
// К555АП5 buffer for eight status lines (agatcomp.ru, Hardware/IO/io9.shtml,
// the schematic redrawn in two parts; Фг3.089.174 ТО §4.2-4.4 is the factory's
// own account and agrees with it).
//
//   $C0n0  write  the data byte, row A of the connector
//   $C0n1  write  control, D4-D7 only — the ТМ8 has four flip-flops, each out
//                 on a direct and an inverted pin of row B
//   $C0n2  read   status, row C through pull-ups
//   $C0n3  write  any byte: enables the expansion ROM, see below
//
// Reads of the three write-only addresses are decoded by nothing and float,
// which is $FF here as it is for an empty slot.
//
// The ППИ card of the Agat-7 (Фг3.089.106) puts a КР580ВВ55 at the same four
// addresses with port A, B and C on the same three connector rows, and the
// $89 this card's ROM writes to $C0n3 is that chip's mode word for "A out, B
// out, C in". So one driver and one cable serve both cards, and a program that
// drives the ports itself does not care which it has found.
//
// ---- the ROM ----------------------------------------------------------------
//
// A 2K К573РФ2, `cm6337.rom`, in two places. Its last page is the card's
// $Cn00 page. All of it appears at $C800-$CFFF while two flip-flops are both
// set (ТО §4.3, and agat-emulator's printer9.c `rom_mode` is the same two):
//
//   bit 0  set by a write to $C0n3, cleared by RESET
//   bit 1  set by a read of $Cn00-$CnFF, cleared by any access to $CFxx
//
// The $Cn00 stub finds its slot, stores to $CFFF to put every other card's
// window away, stores $89 to $C0n3 and jumps to $C800 — by which time the
// fetches of its own next instructions have set bit 1 again.
//
// The release is decoded from the address alone (D6.1: f1, A8, A9, A10 and
// I/O STR, with no R/W), so a store counts, and it reaches every card on the
// bus and not only the one whose window is open: Machine hands each $C800
// access to all of them. printer9.c installs its $C800 handlers only while
// the window is enabled and so releases only then; the difference shows with
// two such cards and the hardware's way is the one that arbitrates them.
//
// The ТО gives the window as $C800-$CEFF. printer9.c answers $CFxx from the
// ROM as well, and that is what is done here.
//
// ---- the cable --------------------------------------------------------------
//
// What the control lines and the status lines *mean* is not the card's
// business. A cable is whatever is plugged into the connector:
//
//   data(v, now)      the data latch was written
//   control(v, now)   the control latch was written — the byte as written
//   status(now)       what the eight status pins read
//   reset(now)        RESET reached the card: the ТМ8's R input is the bus
//                     RESET, so all four control lines drop, INIT among them,
//                     and resetting the machine resets the printer
//
// which is agat-emulator's PRINTER_CABLE (printer_cable.h) less the parts that
// are about its windows.
//
// The driver in the ROM uses the lines this way, and printer_emu.c reads them
// the same:
//
//   control bit 7  strobe, idle high. A byte is sent as $4B then $C3, or as
//                  $6x then $Cx; the pulse is low, which on the direct pin B9
//                  is Centronics' /STROBE
//   control bit 6  INIT, low to reset the printer: $87, a delay, $C3
//   control 0-1    a parity count of the data byte. The ТМ8 drops it; the
//                  ППИ's port B would not
//
// and reads the status pins before every byte. Bit 7 is BUSY from the printer.
// The rest are **jumpers in the cable**, tied low or left to the pull-ups, by
// which one ROM serves four printers:
//
//   bit 6     BUSY is inverted on this printer
//   bit 5, 2  the code table Russian letters are recoded into:
//             00 КОИ, 01 ГОСТ, 10 CPA-80, 11 FX-85
//   bit 4     send every byte complemented
//   bit 3     full handshake: hold the strobe until BUSY has risen
//   bit 1     the printer is a D100 (printer9.c's PRINTER_D100)
//
// Bit 4 is pin C6. agatcomp's drawing labels C5 «инв Data»; the ROM tests bit
// 4 ($CA95, the sign of the status shifted left three times), printer9.c's
// DATA_INVERSE is $10, and a capture made with $14 on the pins arrives
// complemented.
(function (AGAT) {
  'use strict';

  var STROBE = 0x80, INIT = 0x40;       // control
  var BUSY = 0x80, BUSY_INVERTED = 0x40, COMPLEMENT = 0x10;   // status

  // ---- which printer ---------------------------------------------------------
  //
  // A printer is chosen by its cable, because the factory made one cable to a
  // printer — Фг4.863.566-02 and -04 for the СМ6337, -01 for the FX-85 — and
  // the links soldered into its plug are what the ROM reads the printer off.
  // A fitting is named `printer-<kind>`, as a mouse is; bare `printer` is the
  // card with whatever cable the slot map spells out, which is a tool's way in.
  //
  // The СМ6337's cables tie C4 to +5 and every other status pin to ground
  // (agatcomp.ru, Hardware/Printers.shtml, the table of cables): $04, which is
  // also what agat-emulator presents. They carry data, strobe, BUSY and
  // ground, and no INIT.
  //
  // `printer` names the machine on the other end, when there is one to run:
  // src/sm6337.js's cable, which needs the firmware in the ROM bundle. Without
  // it the cable is the capture alone, with the same jumpers.
  var KINDS = {
    sm6337: { name: 'СМ6337', jumpers: 0x04, printer: 'SM6337' }
  };

  // The kind a card name asks for: null for a name that is not a printer's,
  // and for a printer nobody here has heard of.
  function kindOf(card) {
    if (card === 'printer') return { name: 'printer', jumpers: 0x04 };
    if (String(card).indexOf('printer-') !== 0) return null;
    return KINDS[card.slice(8)] || null;
  }

  // ---- the card -------------------------------------------------------------

  function Printer(opts) {
    opts = opts || {};
    this.isPrinter = true;
    this.name = opts.name || 'printer';
    // Not `rom`: Machine.addCard copies a card's `rom` into the $Cn00 page as
    // 256 bytes, and this is 2K whose page has a side effect on the way out.
    this.eprom = opts.rom && opts.rom.length >= 0x800 ? opts.rom : null;
    this.cable = opts.cable || new Capture(opts);
    this.model = opts.model || 0;
    this.romMode = 0;
    this.data = 0;
    this.control = 0;
    this.slot = -1;
  }

  // RESET clears the first ROM flip-flop and leaves the second, which is why
  // the ТО says a window lost to УПР-СБР comes back with a store to $C0n3
  // alone.
  Printer.prototype.reset = function (now) {
    this.romMode &= ~1;
    this.control = 0;
    this.cable.reset(now || 0);
  };

  Printer.prototype.read = function (reg, now) {
    return (reg & 3) === 2 ? this.cable.status(now || 0) & 0xff : 0xff;
  };

  Printer.prototype.write = function (reg, v, now) {
    switch (reg & 3) {
      case 0: this.data = v & 0xff; this.cable.data(this.data, now || 0); break;
      case 1: this.control = v & 0xff; this.cable.control(this.control, now || 0); break;
      case 3: if (this.eprom) this.romMode |= 1; break;
      default: break;
    }
  };

  // $Cn00-$CnFF, which Machine asks of a card that has a readReg before it
  // looks in its own copy of the slot pages.
  Printer.prototype.readReg = function (a) {
    if (!this.eprom) return 0xff;
    this.romMode |= 2;
    return this.eprom[0x700 | (a & 0xff)];
  };

  // $C800-$CFFF. -1 is "not mine": the window is closed, and whoever else has
  // one open, or nobody, answers.
  Printer.prototype.readExp = function (a) {
    var v = this.romMode === 3 ? this.eprom[a & 0x7ff] : -1;
    if ((a & 0xf00) === 0xf00) this.romMode &= ~2;
    return v;
  };

  Printer.prototype.writeExp = function (a) {
    if ((a & 0xf00) === 0xf00) this.romMode &= ~2;
  };

  // The two latches, the two flip-flops, and whatever the cable is in the
  // middle of. Not the capture: that is what the machine has put out, not a
  // state it is in, and a restored machine starts a new one.
  Printer.prototype.saveState = function () {
    var out = { romMode: this.romMode, data: this.data, control: this.control };
    if (this.cable.saveState) out.cable = this.cable.saveState();
    return out;
  };

  Printer.prototype.loadState = function (s) {
    this.romMode = this.eprom ? (s.romMode & 3) : 0;
    this.data = s.data & 0xff;
    this.control = s.control & 0xff;
    if (s.cable && this.cable.loadState) this.cable.loadState(s.cable);
  };

  // For the page's lamp: 2 while bytes are going out, 0 otherwise — a quarter
  // of a second of machine time after the last one, so a line of text is one
  // steady light and not a flicker. And how many have gone since the capture
  // began, which is cheaper asked of the cable than worked out of its events
  // ten times a second.
  Printer.prototype.lamp = function (now) {
    var at = this.cable.takenAt;
    return at >= 0 && now - at < AGAT.CPU_HZ / 4 ? 2 : 0;
  };

  Printer.prototype.count = function () { return this.cable.taken || 0; };

  // What has gone down the cable, as a document that stands by itself: the
  // card cannot say which machine it is in or what a cycle is worth, and
  // whoever reads the capture has nothing else to ask.
  Printer.prototype.capture = function () {
    var out = this.cable.capture ? this.cable.capture() : null;
    if (!out) return null;
    out.model = this.model;
    out.slot = this.slot;
    out.hz = AGAT.CPU_HZ;
    return out;
  };

  // ---- the capture cable ----------------------------------------------------
  //
  // Nothing is plugged in: the cable ends in a recorder. It writes down what
  // the card did to the lines and when, in the units record.js uses for the
  // other direction —
  //
  //   [dcycles, 'd', byte]   the data latch
  //   [dcycles, 'c', byte]   the control latch changed: the whole byte written
  //   [dcycles, 'r']         RESET dropped whichever control lines were up
  //
  // — `dcycles` being the cycles since the event before it, and `latches` in
  // the header the two as they stood before the first. `s`, the status
  // pins changing, is the fourth kind and belongs to a cable with a printer
  // on it; this one's pins are a function of what is already in the header
  // and the events, so it writes none.
  //
  // Reads of the status are not events. The driver polls in a loop and the
  // answer is in the header.
  //
  // What it answers on the status pins is parameters, not a printer:
  //
  //   jumpers   bits 0-6, the cable's wiring. $04 is what agat-emulator's
  //             printer_emu.c presents: ГОСТ, nothing inverted, no handshake
  //   busy      cycles BUSY stays up after a byte is taken. 0 is a printer
  //             that is never the slow side, which is the capture that says
  //             how fast the program can send
  //   ready     false is a printer switched off: BUSY and nothing else, which
  //             is the ROM's timeout at $CAD4 — a click on the speaker, a look
  //             at the keyboard, and INIT ($90) if a key was down
  //
  // BUSY is also up for as long as the strobe is held low, as printer_emu.c
  // has it. That is a printer's own behavior rather than a setting, and it is
  // what the handshake of jumper bit 3 waits to see.
  function Capture(opts) {
    opts = opts || {};
    this.jumpers = (opts.jumpers === undefined ? 0x04 : opts.jumpers) & 0x7f;
    this.busy = opts.busy > 0 ? Math.floor(opts.busy) : 0;
    this.ready = opts.ready !== false;
    this.events = [];
    this.last = 0;                     // the cycle the last event landed on,
                                       // or -1: the next one starts the count
    this.dat = 0;                      // the two latches as they stand,
    this.ctl = 0;                      // and as they stood when `events` began
    this.from = [0, 0];
    this.busyUntil = 0;
    this.taken = 0;                    // bytes since `events` began,
    this.takenAt = -1;                 // and the cycle of the last
  }

  Capture.VERSION = 1;

  Capture.prototype.note = function (now, kind, v) {
    var e = [this.last < 0 ? 0 : now - this.last, kind];
    if (v !== undefined) e.push(v);
    this.events.push(e);
    this.last = now;
  };

  Capture.prototype.data = function (v, now) {
    this.dat = v;
    this.note(now, 'd', v);
  };

  // A store of what the latch already holds moves no line, and is not an
  // event: the ROM waiting on a printer that is off stores $C0 every time its
  // timeout runs out, for as long as it is left to.
  Capture.prototype.control = function (v, now) {
    if (v === this.ctl) return;
    if (takes(this.ctl, v)) {
      this.busyUntil = now + this.busy;
      if (this.ready) { this.taken++; this.takenAt = now; }
    }
    this.ctl = v;
    this.note(now, 'c', v);
  };

  Capture.prototype.reset = function (now) {
    this.busyUntil = 0;
    if (this.ctl === 0) return;
    this.ctl = 0;
    this.note(now, 'r');
  };

  Capture.prototype.status = function (now) {
    var busy = !this.ready || !(this.ctl & STROBE) || now < this.busyUntil;
    if (this.jumpers & BUSY_INVERTED) busy = !busy;
    return this.jumpers | (busy ? BUSY : 0);
  };

  // A capture that begins in the middle of a session begins with the strobe
  // already high, and the first byte of it is an edge from there.
  Capture.prototype.clear = function () {
    this.events = [];
    this.last = -1;
    this.from = [this.dat, this.ctl];
    this.taken = 0;
    this.takenAt = -1;
  };

  Capture.prototype.saveState = function () {
    return { dat: this.dat, ctl: this.ctl, busyUntil: this.busyUntil };
  };

  // A restored machine is at whatever cycle the snapshot was taken on, which
  // is no later event of the capture that was running — so that one ends here.
  Capture.prototype.loadState = function (s) {
    this.dat = s.dat & 0xff;
    this.ctl = s.ctl & 0xff;
    this.busyUntil = s.busyUntil || 0;
    this.clear();
  };

  Capture.prototype.capture = function () {
    return {
      version: Capture.VERSION,
      card: 'printer',
      jumpers: this.jumpers,
      busy: this.busy,
      ready: this.ready,
      latches: this.from.slice(),
      events: this.events.slice()
    };
  };

  // ---- reading a capture ----------------------------------------------------

  // Is this control write the moment a printer takes the byte? The leading
  // edge of the strobe, bit 7 falling, with INIT not held — Centronics latches
  // on it, and a printer in reset latches nothing, which is what keeps RESET
  // dropping both lines at once from counting as a byte. printer_emu.c takes
  // the trailing edge; the data latch does not change in between, so it is the
  // same byte.
  function takes(was, v) {
    return (was & STROBE) !== 0 && (v & STROBE) === 0 && (v & INIT) !== 0;
  }

  // The bytes a printer on this cable would have been given, in order — the
  // `spool001.bin` of agat-emulator's raw_file_printer.c. Complemented data is
  // put back, because the jumper that asks for it says the printer's inputs
  // are inverting and the byte is what comes out the other side of them.
  //
  // A printer that is off is given nothing, whatever is strobed at it — and
  // the ROM does strobe at it, once, after its timeout is cut short by a key.
  // A byte strobed at a printer that is merely busy is counted: what becomes
  // of it is the printer's business, and no driver here has been seen to try.
  function bytes(capture) {
    if (capture.ready === false) return new Uint8Array(0);
    var from = capture.latches || [0, 0];
    var out = [], data = from[0], ctl = from[1], i, e;
    var flip = (capture.jumpers & COMPLEMENT) ? 0xff : 0;
    for (i = 0; i < capture.events.length; i++) {
      e = capture.events[i];
      if (e[1] === 'd') data = e[2];
      else if (e[1] === 'r') ctl = 0;
      else if (e[1] === 'c') {
        if (takes(ctl, e[2])) out.push(data ^ flip);
        ctl = e[2];
      }
    }
    return Uint8Array.from(out);
  }

  // ---- reading the bytes ----------------------------------------------------
  //
  // The four code tables of the cable's bits 5 and 2, read backwards: a byte
  // the ROM would have sent under that table, as the letter it stood for. They
  // are the ROM's tables as `check.js printer` has them out of it — the Agat's
  // letters in alphabetical order from a base, with a gap where a table keeps
  // Ё, which the Agat has not got and never sends.
  //
  //   КОИ     КОИ-8, which is not alphabetical and is spelled out
  //   ГОСТ    А at $B0 and а at $D0, no gap — ГОСТ 19768-74's main table
  //   CPA-80  Б at $80, Ё after Е; а at $A0. А itself is sent as Latin `A`
  //   FX-85   А at $A1 and а at $D1, Ё after Е in both
  var KOI8 = 'юабцдефгхийклмнопярстужвьызшэщчъЮАБЦДЕФГХИЙКЛМНОПЯРСТУЖВЬЫЗШЭЩЧЪ';
  var ABC = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';

  // `base` is where `first` sits, and `gap` the index a table skips a code
  // after: 6 where Ё follows Е counted from А, 5 where the count begins at Б.
  function run(out, letters, first, base, gap) {
    for (var i = first; i < letters.length; i++) {
      out[base + (i - first) + (gap >= 0 && i - first >= gap ? 1 : 0)] = letters[i];
    }
  }

  var DECODE = [0x00, 0x04, 0x20, 0x24].reduce(function (all, j) {
    var t = {}, i;
    if (j === 0x00) for (i = 0; i < 64; i++) t[0xc0 + i] = KOI8[i];
    if (j === 0x04) { run(t, ABC, 0, 0xb0, -1); run(t, ABC.toLowerCase(), 0, 0xd0, -1); }
    if (j === 0x20) { run(t, ABC, 1, 0x80, 5); run(t, ABC.toLowerCase(), 0, 0xa0, 6); }
    if (j === 0x24) { run(t, ABC, 0, 0xa1, 6); run(t, ABC.toLowerCase(), 0, 0xd1, 6); }
    all[j] = t;
    return all;
  }, {});

  // The bytes as text, for somebody to look at: letters through the cable's
  // table, LF as the end of a line, and everything that is an instruction to
  // the printer rather than a mark on the paper as its control picture or a
  // dot. It reads nothing — an ESC sequence comes out as ␛ and the bytes after
  // it — because what a sequence means is the printer's to say.
  function text(capture) {
    var b = bytes(capture), t = DECODE[capture.jumpers & 0x24], out = '', i, v;
    for (i = 0; i < b.length; i++) {
      v = b[i];
      if (v === 0x0a) out += '\n';
      else if (v < 0x20) out += String.fromCharCode(0x2400 + v);
      else if (v < 0x7f) out += String.fromCharCode(v);
      else if (v === 0x7f) out += '\u2421';
      else out += t[v] || '\u00b7';
    }
    return out;
  }

  Printer.KINDS = KINDS;
  Printer.kindOf = kindOf;
  Printer.Capture = Capture;
  Printer.takes = takes;
  Printer.bytes = bytes;
  Printer.text = text;
  AGAT.Printer = Printer;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
