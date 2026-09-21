// Intel 8080 — the КР580ВМ80А, which is what a СМ6337 printer thinks with.
// The full set, the twelve undocumented duplicates included (a КР580 decodes
// them the way Intel's part does: $08-$38 are NOP, $CB is JMP, $D9 is RET and
// $DD/$ED/$FD are CALL), flags as the 8080 and not the 8085 or Z80 has them,
// and cycle counts in T-states, the conditional CALL and RET paying for the
// branch they take.
//
// The bus is anything with
//
//   read(addr) / write(addr, value)     memory
//   input(port) / output(port, value)   the 256 I/O ports
//   inta()                              one byte of an interrupt acknowledge
//
// The 8080 takes an interrupt by fetching an instruction from whoever asked,
// with the program counter held still. One RST byte is the simple answer. A
// КР580ВН59 answers with a CALL, and the two address bytes come on two more
// INTA cycles, so `inta` is called once per byte of whatever the first byte
// turns out to be. Operands of a jammed instruction never come from memory.
//
// `intLine` is the INT pin and is a level: the requester holds it and drops it
// when it is acknowledged. HLT stops the clockwork but not the clock — `cycles`
// keeps counting, which is what lets timers wake it.
(function (AGAT) {
  'use strict';

  var FC = 0x01, FP = 0x04, FA = 0x10, FZ = 0x40, FS = 0x80;

  // Sign, zero and parity of a result byte, with bit 1 set as it always reads.
  var SZP = new Uint8Array(256);
  (function () {
    var i, b, p;
    for (i = 0; i < 256; i++) {
      p = 0;
      for (b = 0; b < 8; b++) p ^= (i >> b) & 1;
      SZP[i] = (i & 0x80 ? FS : 0) | (i === 0 ? FZ : 0) | (p ? 0 : FP) | 0x02;
    }
  })();

  // T-states per opcode. Conditional CALL and RET are listed not taken, 11 and
  // 5; taking one adds 6.
  var T = [
    4, 10, 7, 5, 5, 5, 7, 4, 4, 10, 7, 5, 5, 5, 7, 4,
    4, 10, 7, 5, 5, 5, 7, 4, 4, 10, 7, 5, 5, 5, 7, 4,
    4, 10, 16, 5, 5, 5, 7, 4, 4, 10, 16, 5, 5, 5, 7, 4,
    4, 10, 13, 5, 10, 10, 10, 4, 4, 10, 13, 5, 5, 5, 7, 4,
    5, 5, 5, 5, 5, 5, 7, 5, 5, 5, 5, 5, 5, 5, 7, 5,
    5, 5, 5, 5, 5, 5, 7, 5, 5, 5, 5, 5, 5, 5, 7, 5,
    5, 5, 5, 5, 5, 5, 7, 5, 5, 5, 5, 5, 5, 5, 7, 5,
    7, 7, 7, 7, 7, 7, 7, 7, 5, 5, 5, 5, 5, 5, 7, 5,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    5, 10, 10, 10, 11, 11, 7, 11, 5, 10, 10, 10, 11, 17, 7, 11,
    5, 10, 10, 10, 11, 11, 7, 11, 5, 10, 10, 10, 11, 17, 7, 11,
    5, 10, 10, 18, 11, 11, 7, 11, 5, 5, 10, 4, 11, 17, 7, 11,
    5, 10, 10, 4, 11, 11, 7, 11, 5, 5, 10, 4, 11, 17, 7, 11
  ];

  function CPU(bus) {
    this.bus = bus;
    // B C D E H L (M) A, indexed as the opcodes index them; slot 6 is unused.
    this.r = new Uint8Array(8);
    this.f = 0x02;
    this.sp = 0;
    this.pc = 0;
    this.cycles = 0;
    this.inte = false;
    this.eiDelay = false;   // EI takes effect after the instruction behind it
    this.halted = false;
    this.intLine = false;
    this.jammed = false;    // this instruction's bytes come from inta()
  }

  // RESET clears the program counter and the interrupt enable and nothing
  // else; the registers and the stack pointer are whatever they were.
  CPU.prototype.reset = function () {
    this.pc = 0;
    this.inte = false;
    this.eiDelay = false;
    this.halted = false;
    this.jammed = false;
  };

  // ---- helpers ------------------------------------------------------------

  CPU.prototype.fetch = function () {
    var v;
    if (this.jammed) return this.bus.inta() & 0xff;
    v = this.bus.read(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    return v;
  };
  CPU.prototype.fetch16 = function () {
    var lo = this.fetch();
    return lo | (this.fetch() << 8);
  };

  CPU.prototype.hl = function () { return (this.r[4] << 8) | this.r[5]; };

  CPU.prototype.getReg = function (i) {
    return i === 6 ? this.bus.read(this.hl()) : this.r[i];
  };
  CPU.prototype.setReg = function (i, v) {
    if (i === 6) this.bus.write(this.hl(), v & 0xff);
    else this.r[i] = v;
  };

  // The register pairs of LXI, DAD, INX, DCX: B, D, H, SP.
  CPU.prototype.getPair = function (i) {
    return i === 3 ? this.sp : (this.r[i * 2] << 8) | this.r[i * 2 + 1];
  };
  CPU.prototype.setPair = function (i, v) {
    if (i === 3) this.sp = v & 0xffff;
    else { this.r[i * 2] = (v >> 8) & 0xff; this.r[i * 2 + 1] = v & 0xff; }
  };

  CPU.prototype.push16 = function (v) {
    this.sp = (this.sp - 1) & 0xffff; this.bus.write(this.sp, (v >> 8) & 0xff);
    this.sp = (this.sp - 1) & 0xffff; this.bus.write(this.sp, v & 0xff);
  };
  CPU.prototype.pop16 = function () {
    var lo = this.bus.read(this.sp), hi;
    this.sp = (this.sp + 1) & 0xffff;
    hi = this.bus.read(this.sp);
    this.sp = (this.sp + 1) & 0xffff;
    return lo | (hi << 8);
  };

  // NZ Z NC C PO PE P M
  CPU.prototype.cond = function (i) {
    var f = this.f;
    switch (i) {
      case 0: return !(f & FZ);
      case 1: return !!(f & FZ);
      case 2: return !(f & FC);
      case 3: return !!(f & FC);
      case 4: return !(f & FP);
      case 5: return !!(f & FP);
      case 6: return !(f & FS);
      default: return !!(f & FS);
    }
  };

  // ADD ADC SUB SBB ANA XRA ORA CMP. Subtraction is the adder fed the
  // complement, and the auxiliary carry is that adder's carry out of bit 3 —
  // so SUB sets it where a borrow did *not* happen. ANA's is the OR of the
  // operands' bit 3, which is the 8080's own and not the 8085's.
  CPU.prototype.alu = function (op, v) {
    var a = this.r[7], c = this.f & FC, res;
    switch (op) {
      case 0: case 1:
        if (op === 0) c = 0;
        res = a + v + c;
        this.f = SZP[res & 0xff] | (res > 0xff ? FC : 0) | (((a & 15) + (v & 15) + c) > 15 ? FA : 0);
        this.r[7] = res & 0xff;
        return;
      case 2: case 3: case 7:
        if (op !== 3) c = 0;
        res = a - v - c;
        this.f = SZP[res & 0xff] | (res < 0 ? FC : 0) | (((a & 15) + ((~v) & 15) + (1 - c)) > 15 ? FA : 0);
        if (op !== 7) this.r[7] = res & 0xff;
        return;
      case 4:
        res = a & v;
        this.f = SZP[res] | (((a | v) & 8) ? FA : 0);
        this.r[7] = res;
        return;
      case 5:
        res = a ^ v;
        this.f = SZP[res];
        this.r[7] = res;
        return;
      default:
        res = a | v;
        this.f = SZP[res];
        this.r[7] = res;
        return;
    }
  };

  // ---- one instruction ----------------------------------------------------

  CPU.prototype.step = function () {
    var start = this.cycles;
    var op, x, y, z, v, t, a, lo, c;

    if (this.bus.pollInterrupts) this.bus.pollInterrupts(this.cycles);

    if (this.intLine && this.inte && !this.eiDelay) {
      this.inte = false;
      this.halted = false;
      this.jammed = true;
    } else if (this.halted) {
      this.cycles += 4;
      return 4;
    }
    this.eiDelay = false;

    op = this.fetch();
    this.cycles += T[op];
    x = op >> 6; y = (op >> 3) & 7; z = op & 7;

    if (x === 1) {
      if (op === 0x76) this.halted = true;
      else this.setReg(y, this.getReg(z));
    } else if (x === 2) {
      this.alu(y, this.getReg(z));
    } else if (x === 0) {
      switch (z) {
        case 0: break;                                   // NOP and its seven doubles
        case 1:
          if (y & 1) {                                   // DAD
            t = this.hl() + this.getPair(y >> 1);
            this.f = (this.f & ~FC) | (t > 0xffff ? FC : 0);
            this.setPair(2, t);
          } else this.setPair(y >> 1, this.fetch16());   // LXI
          break;
        case 2:
          switch (y) {
            case 0: this.bus.write(this.getPair(0), this.r[7]); break;        // STAX B
            case 1: this.r[7] = this.bus.read(this.getPair(0)); break;        // LDAX B
            case 2: this.bus.write(this.getPair(1), this.r[7]); break;        // STAX D
            case 3: this.r[7] = this.bus.read(this.getPair(1)); break;        // LDAX D
            case 4:                                                           // SHLD
              a = this.fetch16();
              this.bus.write(a, this.r[5]);
              this.bus.write((a + 1) & 0xffff, this.r[4]);
              break;
            case 5:                                                           // LHLD
              a = this.fetch16();
              this.r[5] = this.bus.read(a);
              this.r[4] = this.bus.read((a + 1) & 0xffff);
              break;
            case 6: this.bus.write(this.fetch16(), this.r[7]); break;         // STA
            default: this.r[7] = this.bus.read(this.fetch16()); break;        // LDA
          }
          break;
        case 3:                                          // INX, DCX: no flags
          this.setPair(y >> 1, this.getPair(y >> 1) + ((y & 1) ? 0xffff : 1));
          break;
        case 4:                                          // INR: all but carry
          v = (this.getReg(y) + 1) & 0xff;
          this.f = (this.f & FC) | SZP[v] | ((v & 15) === 0 ? FA : 0);
          this.setReg(y, v);
          break;
        case 5:                                          // DCR
          v = (this.getReg(y) - 1) & 0xff;
          this.f = (this.f & FC) | SZP[v] | ((v & 15) !== 15 ? FA : 0);
          this.setReg(y, v);
          break;
        case 6: this.setReg(y, this.fetch()); break;     // MVI
        default:
          a = this.r[7];
          switch (y) {
            case 0:                                      // RLC
              c = a >> 7;
              this.r[7] = ((a << 1) | c) & 0xff;
              this.f = (this.f & ~FC) | c;
              break;
            case 1:                                      // RRC
              c = a & 1;
              this.r[7] = (a >> 1) | (c << 7);
              this.f = (this.f & ~FC) | c;
              break;
            case 2:                                      // RAL
              c = a >> 7;
              this.r[7] = ((a << 1) | (this.f & FC)) & 0xff;
              this.f = (this.f & ~FC) | c;
              break;
            case 3:                                      // RAR
              c = a & 1;
              this.r[7] = (a >> 1) | ((this.f & FC) << 7);
              this.f = (this.f & ~FC) | c;
              break;
            case 4:                                      // DAA
              c = this.f & FC; t = 0; lo = a & 15;
              if (lo > 9 || (this.f & FA)) t = 6;
              if ((a >> 4) > 9 || c || ((a >> 4) >= 9 && lo > 9)) { t |= 0x60; c = 1; }
              v = (a + t) & 0xff;
              this.f = SZP[v] | c | ((lo + (t & 15)) > 15 ? FA : 0);
              this.r[7] = v;
              break;
            case 5: this.r[7] = a ^ 0xff; break;         // CMA
            case 6: this.f |= FC; break;                 // STC
            default: this.f ^= FC; break;                // CMC
          }
      }
    } else {
      switch (z) {
        case 0:                                          // Rcc
          if (this.cond(y)) { this.pc = this.pop16(); this.cycles += 6; }
          break;
        case 1:
          if (!(y & 1)) {                                // POP
            t = this.pop16();
            if (y === 6) { this.r[7] = t >> 8; this.f = (t & 0xd5) | 0x02; }
            else this.setPair(y >> 1, t);
          } else if (y === 5) this.pc = this.hl();       // PCHL
          else if (y === 7) this.sp = this.hl();         // SPHL
          else this.pc = this.pop16();                   // RET, and $D9
          break;
        case 2:                                          // Jcc
          a = this.fetch16();
          if (this.cond(y)) this.pc = a;
          break;
        case 3:
          switch (y) {
            case 0: case 1: this.pc = this.fetch16(); break;                  // JMP, and $CB
            case 2: this.bus.output(this.fetch(), this.r[7]); break;          // OUT
            case 3: this.r[7] = this.bus.input(this.fetch()) & 0xff; break;   // IN
            case 4:                                                           // XTHL
              t = this.bus.read(this.sp) | (this.bus.read((this.sp + 1) & 0xffff) << 8);
              this.bus.write(this.sp, this.r[5]);
              this.bus.write((this.sp + 1) & 0xffff, this.r[4]);
              this.setPair(2, t);
              break;
            case 5:                                                           // XCHG
              t = this.r[2]; this.r[2] = this.r[4]; this.r[4] = t;
              t = this.r[3]; this.r[3] = this.r[5]; this.r[5] = t;
              break;
            case 6: this.inte = false; break;                                 // DI
            default: this.inte = true; this.eiDelay = true; break;            // EI
          }
          break;
        case 4:                                          // Ccc
          a = this.fetch16();
          if (this.cond(y)) { this.push16(this.pc); this.pc = a; this.cycles += 6; }
          break;
        case 5:
          if (!(y & 1)) {                                // PUSH
            this.push16(y === 6 ? (this.r[7] << 8) | this.f : this.getPair(y >> 1));
          } else {                                       // CALL, and $DD $ED $FD
            a = this.fetch16();
            this.push16(this.pc);
            this.pc = a;
          }
          break;
        case 6: this.alu(y, this.fetch()); break;        // ADI … CPI
        default:                                         // RST
          this.push16(this.pc);
          this.pc = y * 8;
      }
    }

    this.jammed = false;
    return this.cycles - start;
  };

  CPU.prototype.run = function (n) {
    var end = this.cycles + n;
    while (this.cycles < end) this.step();
  };

  AGAT.CPU8080 = CPU;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
