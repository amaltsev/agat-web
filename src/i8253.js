// КР580ВИ53 — the Intel 8253 programmable interval timer: three 16-bit down
// counters, each with its own CLK, GATE and OUT pin, behind four addresses.
//
//   0-2  write  a count byte for that counter        read  its count
//   3    write  a control word: SC1 SC0 RL1 RL0 M2 M1 M0 BCD
//
// A counter is not wired to anything here. Whoever owns the chip calls
//
//   counter.tick(n, t)       n CLK pulses have arrived, the first of them at time t
//   counter.setGate(level)
//
// and hears about the OUT pin through `counter.onOut(level, t)`, where t is the
// time of the pulse that moved it, in the caller's own units and assuming the
// pulses are one unit apart. A counter clocked by another's OUT is ticked one
// pulse at a time from that callback, and then t is simply when it happened.
//
// tick() does not walk the pulses. It jumps from one OUT transition to the
// next, so a counter dividing 2 MHz costs nothing between edges.
//
// Modes 0, 2 and 3 are the whole of what a СМ6337 programs and are what is
// here, binary only: a BCD control word or mode 1, 4 or 5 is accepted, counted
// in `unsupported`, and behaves as mode 0. What the modes do is the 8253 data
// sheet's and not the 8254's where they differ — a control word leaves OUT low
// in mode 0 and high in 2 and 3, a count written while a counter runs waits for
// the reload in modes 2 and 3 and restarts the count in mode 0, and the first
// byte of a two-byte write stops a mode 0 count until the second arrives.
(function (AGAT) {
  'use strict';

  function Counter() {
    this.mode = 0;
    this.rl = 3;            // 1 LSB only, 2 MSB only, 3 LSB then MSB
    this.reload = 0;        // the count register, 0 meaning 65536
    this.count = 0;         // what the counting element holds
    this.out = false;       // undefined at power-on on the chip; low here
    this.gate = true;
    this.armed = false;     // a count has been written since the control word
    this.loading = false;   // the written count goes in on the next pulse
    this.halfLow = false;   // mode 3: in the low half
    this.wrHigh = false;    // next write is the MSB
    this.rdHigh = false;
    this.latch = -1;        // a latched count waiting to be read, or -1
    this.wrLow = 0;
    this.onOut = null;
  }

  Counter.prototype.setOut = function (level, t) {
    if (this.out === level) return;
    this.out = level;
    if (this.onOut) this.onOut(level, t);
  };

  Counter.prototype.control = function (rl, mode, t) {
    this.rl = rl;
    this.mode = mode;
    this.armed = false;
    this.loading = false;
    this.halfLow = false;
    this.wrHigh = false;
    this.rdHigh = false;
    this.latch = -1;
    this.setOut(mode !== 0, t);
  };

  Counter.prototype.full = function () { return this.reload === 0 ? 0x10000 : this.reload; };

  Counter.prototype.write = function (v, t) {
    if (this.rl === 3 && !this.wrHigh) {
      this.wrLow = v;
      this.wrHigh = true;
      if (this.mode === 0) this.armed = false;   // counting stops until the MSB
      return;
    }
    if (this.rl === 3) { this.reload = this.wrLow | (v << 8); this.wrHigh = false; }
    else if (this.rl === 2) this.reload = v << 8;
    else this.reload = v;
    if (this.mode === 0) {
      this.setOut(false, t);
      this.armed = true;
      this.loading = true;
    } else if (!this.armed) {
      this.armed = true;
      this.loading = true;
    }
  };

  Counter.prototype.latchCount = function () {
    if (this.latch < 0) this.latch = this.count & 0xffff;
  };

  Counter.prototype.read = function () {
    var v = this.latch >= 0 ? this.latch : this.count & 0xffff, r;
    if (this.rl === 1) r = v & 0xff;
    else if (this.rl === 2) r = v >> 8;
    else { r = this.rdHigh ? v >> 8 : v & 0xff; this.rdHigh = !this.rdHigh; }
    if (this.latch >= 0 && !this.rdHigh) this.latch = -1;
    return r;
  };

  // A rising GATE reloads a mode 2 or 3 counter on the next pulse, and a low
  // one holds their OUT high. Mode 0 only pauses.
  Counter.prototype.setGate = function (level, t) {
    if (level === this.gate) return;
    this.gate = level;
    if (this.mode === 0) return;
    if (!level) { this.setOut(true, t); this.halfLow = false; }
    else if (this.armed) this.loading = true;
  };

  Counter.prototype.tick = function (n, t) {
    var step;
    if (!this.armed) return;
    while (n > 0) {
      if (this.loading) {                 // the pulse that loads counts nothing
        this.loading = false;
        this.count = this.full();
        this.halfLow = false;
        if (this.mode === 3) this.count = (this.count + 1) >> 1;
        n--; t++;
        continue;
      }
      if (!this.gate) return;
      if (this.mode === 0) {
        if (this.out) {                   // past terminal count: just wraps
          this.count = (this.count - n) & 0xffff;
          return;
        }
        if (n < this.count) { this.count -= n; return; }
        n -= this.count; t += this.count;
        this.count = 0;
        this.setOut(true, t - 1);
      } else if (this.mode === 2) {
        // OUT drops for the one pulse on which the count is 1 and the reload
        // happens on the pulse after.
        step = this.out ? this.count - 1 : 1;
        if (n < step) { this.count -= n; return; }
        n -= step; t += step;
        if (this.out) { this.count = 1; this.setOut(false, t - 1); }
        else { this.count = this.full(); this.setOut(true, t - 1); }
      } else {
        // High for the larger half of an odd count, low for the smaller.
        if (n < this.count) { this.count -= n; return; }
        n -= this.count; t += this.count;
        this.halfLow = !this.halfLow;
        this.count = this.halfLow ? this.full() >> 1 : (this.full() + 1) >> 1;
        this.setOut(!this.halfLow, t - 1);
      }
    }
  };

  function I8253() {
    this.counters = [new Counter(), new Counter(), new Counter()];
    this.unsupported = 0;
  }

  I8253.prototype.write = function (a, v, t) {
    var c, rl, mode;
    a &= 3; v &= 0xff;
    if (a < 3) { this.counters[a].write(v, t); return; }
    c = v >> 6;
    if (c === 3) return;                  // the 8254's read-back; nothing on an 8253
    rl = (v >> 4) & 3;
    if (rl === 0) { this.counters[c].latchCount(); return; }
    mode = (v >> 1) & 7;
    if (mode > 5) mode &= 3;              // M2 is a don't-care for modes 2 and 3
    if ((v & 1) || (mode !== 0 && mode !== 2 && mode !== 3)) { this.unsupported++; mode = 0; }
    this.counters[c].control(rl, mode, t);
  };

  I8253.prototype.read = function (a) {
    a &= 3;
    return a < 3 ? this.counters[a].read() : 0xff;
  };

  AGAT.I8253 = I8253;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
