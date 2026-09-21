// КР580ВН59 — the Intel 8259 interrupt controller, as an 8080 has it: eight
// request inputs, fully nested priority with IR0 highest, and an acknowledge
// that puts a three-byte CALL on the bus, to a table of eight entries four or
// eight bytes apart.
//
//   A0=0  write  ICW1 when D4 is set, else OCW2 (D3=0) or OCW3 (D3=1)
//   A0=1  write  ICW2, ICW3 and ICW4 in the sequence ICW1 opened, else OCW1,
//                the mask
//   A0=0  read   IRR or ISR, as OCW3 last chose; A0=1 reads the mask
//
// `setIR(n, level)` is the request pin. In edge mode, which is ICW1's LTIM
// clear, a request is a rising edge and is remembered until acknowledged; the
// pin has to fall before it can ask again. In level mode the pin is the request.
//
// `intLine()` is the INT pin, and `inta()` is one INTA cycle: the owner's bus
// calls it once per byte the CPU fetches, which for the $CD it returns first is
// three times. A request that has gone away by the time it is acknowledged is
// answered as IR7, as the chip does.
//
// A single chip only. ICW3 is swallowed, and of ICW4 only AEOI is kept; the
// rotation and special-mask forms of OCW2 and OCW3 are counted in `unsupported`
// and otherwise ignored.
(function (AGAT) {
  'use strict';

  function I8259() {
    this.irr = 0;
    this.isr = 0;
    this.imr = 0;
    this.pins = 0;
    this.level = false;
    this.base = 0;          // the CALL table's address
    this.interval = 8;
    this.aeoi = false;
    this.icw = 0;           // which ICW the next A0=1 write is, 0 for none
    this.needIcw4 = false;
    this.single = true;
    this.readIsr = false;
    this.ackPhase = 0;
    this.ackTarget = 0;
    this.unsupported = 0;
  }

  I8259.prototype.setIR = function (n, level) {
    var bit = 1 << n;
    if (level) {
      if (!(this.pins & bit)) this.irr |= bit;
      this.pins |= bit;
    } else {
      this.pins &= ~bit;
      if (this.level) this.irr &= ~bit;
    }
    if (this.level && level) this.irr |= bit;
  };

  // The highest request that is unmasked and above everything in service,
  // or -1.
  I8259.prototype.pending = function () {
    var req = this.irr & ~this.imr, n, bit;
    for (n = 0; n < 8; n++) {
      bit = 1 << n;
      if (this.isr & bit) return -1;
      if (req & bit) return n;
    }
    return -1;
  };

  I8259.prototype.intLine = function () { return this.pending() >= 0; };

  I8259.prototype.inta = function () {
    var n, r;
    if (this.ackPhase === 0) {
      n = this.pending();
      if (n < 0) n = 7;
      else {
        if (!this.level) this.irr &= ~(1 << n);
        if (!this.aeoi) this.isr |= 1 << n;
      }
      this.ackTarget = (this.base + n * this.interval) & 0xffff;
      this.ackPhase = 1;
      return 0xcd;
    }
    r = this.ackPhase === 1 ? this.ackTarget & 0xff : this.ackTarget >> 8;
    this.ackPhase = this.ackPhase === 1 ? 2 : 0;
    return r;
  };

  I8259.prototype.write = function (a, v) {
    var n;
    v &= 0xff;
    if (!(a & 1)) {
      if (v & 0x10) {                           // ICW1
        this.level = !!(v & 0x08);
        this.interval = (v & 0x04) ? 4 : 8;
        this.single = !!(v & 0x02);
        this.needIcw4 = !!(v & 0x01);
        // A7-A5 of the table. With an interval of 8, A5 is the counter's.
        this.base = (this.base & 0xff00) | (v & (this.interval === 4 ? 0xe0 : 0xc0));
        this.imr = 0; this.isr = 0; this.irr = 0;
        this.aeoi = false; this.readIsr = false;
        this.icw = 2;
      } else if (v & 0x08) {                    // OCW3
        if (v & 0x02) this.readIsr = !!(v & 0x01);
        if (v & 0x64) this.unsupported++;
      } else {                                  // OCW2
        if ((v & 0xe0) === 0x20) {              // non-specific EOI
          for (n = 0; n < 8; n++) if (this.isr & (1 << n)) { this.isr &= ~(1 << n); break; }
        } else if ((v & 0xe0) === 0x60) this.isr &= ~(1 << (v & 7));
        else this.unsupported++;
      }
      return;
    }
    if (this.icw === 2) {
      this.base = (this.base & 0x00ff) | (v << 8);
      this.icw = this.single ? (this.needIcw4 ? 4 : 0) : 3;
    } else if (this.icw === 3) {
      this.icw = this.needIcw4 ? 4 : 0;
    } else if (this.icw === 4) {
      this.aeoi = !!(v & 0x02);
      this.icw = 0;
    } else this.imr = v;
  };

  I8259.prototype.read = function (a) {
    if (a & 1) return this.imr;
    return this.readIsr ? this.isr : this.irr;
  };

  AGAT.I8259 = I8259;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
