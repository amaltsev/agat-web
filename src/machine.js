// The Agat as the MS_* disks see it. Two machines, selected by `model`:
//
// Agat-7 — 64K of base RAM and the 2K monitor at $F800-$FFFF, plus the two
//   cards that make up the standard machine: a ЭмПЗУ in slot 2 behind
//   $D000-$FFFF and an ОЗУ expansion in slot 4 that can take $8000-$BFFF over
//   from base RAM, 32K each. The 64K and 128K fittings of base RAM bank
//   $8000-$BFFF (and, at 128K, $4000-$7FFF) through $C0F0-$C0FF; the 32K
//   fitting has no bank register on the board at all, and Mem7 is a no-op above
//   $7FFF. Machine.PROFILES has the whole complement.
//
// Agat-9 — 128K in sixteen 8K banks. The 64K the CPU sees is eight windows,
//   each pointed at a bank by a mapping register; the register file lives at
//   $C100-$C1FF and is addressed rather than written: a store to $C1nv sets
//   window n to bank v (the value rides in the address). At reset the windows
//   are the identity map 0-7. $D000-$FFFF is switched by $C080-$C08F, and the
//   2K monitor is mapped as 4K, mirrored, covering $F000-$FFFF.
//
// All of that is from agatemulator's baseram.c/baserom.c (GPLv2), which is the
// emulator these disks are known to run under. It matters: the MS_10..MS_18
// loader jumps to $F056, which on the Agat-9 aliases to $F856 = `STA $C110,Y /
// RTS`. That is not a trampoline, it is the monitor's set-mapping helper — with
// Y=0 it points the $2000-$3FFF window at bank 0, so the loader's next reads at
// $2010/$2025/$2026 are really zero page $10/$25/$26.
//
// Anything unproven is logged rather than guessed at: `machine.trace` receives
// every $C0xx access with the PC that made it.
(function (AGAT) {
  'use strict';

  var BANK_SHIFT = 13;                 // 8K banks
  var BANK_SIZE = 1 << BANK_SHIFT;
  var STARTUP_MAP = [0, 1, 2, 3, 4, 5, 6, 7];

  // The raster, as measured on real boards and traced through both schematics.
  // A frame is 312 lines of 672 clocks of the 10.5 MHz video crystal: 15625 Hz
  // line rate, 50.08 Hz frame, 256 lines displayed and 56 blanked. Used by the
  // `raster` interrupt model; see HARDWARE.md.
  var LINES = 312;
  var DISPLAYED = 256;

  // Is the sub-frame interrupt asserted on this line?
  // Agat-7: bit 4 of the counter, low for 16 lines out of 32. Because the count
  // runs 0..255 and then 0..55, the release that begins at line 304 is half
  // length — the one-of-ten short pulse the scope traces show.
  // Agat-9: the timing PROM's one line in eight, the last of each character row.
  function irqAtLine(model, line) {
    return model === 7 ? (line & 16) === 0 : (line & 7) === 7;
  }

  function Machine(opts) {
    opts = opts || {};
    this.rom = opts.sysmon || new Uint8Array(0x800);
    // $C000-$C7FF window. An empty slot's page is open bus and reads $FF
    // (agat-emulator fills io_sel with empty_read, apple2.c:22) — not $00,
    // which is a value the memory cards' state registers can legitimately hold
    // and so would make every empty slot look like an ОЗУ card to a program
    // scanning for one.
    this.slotRom = new Uint8Array(0x800);
    for (var i = 0; i < this.slotRom.length; i++) this.slotRom[i] = 0xff;

    // Agat-7 puts its 2K monitor at $F800-$FFFF and leaves $D000-$F7FF open;
    // Agat-9 maps the same 2K as 4K, mirrored, covering $F000-$FFFF. See the
    // header for why that mirror matters.
    this.model = opts.model === 7 ? 7 : 9;
    this.romBase = this.model === 9 ? 0xf000 : 0xf800;

    // Base RAM, which is not all the RAM: the Agat-7's cards bring their own and
    // this counts none of it. The Agat-9 is always 128K. The Agat-7 has 64K as
    // standard and takes 32K or 128K, and the amount is visible to software —
    // the video mode register's page field is masked by it.
    this.ramSize = this.model === 9 ? 0x20000
                 : (opts.ramSize || Machine.PROFILES[7].ram);
    this.ram = new Uint8Array(this.ramSize);
    this.map = Uint8Array.from(STARTUP_MAP);          // Agat-9 8K windows
    this.mem7 = this.model === 7 ? new AGAT.Mem7(this.ramSize) : null;

    // $D000-$FFFF paging. The Agat-9 calls it ПЗУ mode and sets it directly
    // from the address; mode&3 picks RAM-read / RAM-write, mode&8 picks which
    // half of the window's bank backs $D000-$DFFF. Reset state is mode 1:
    // ROM readable, RAM writable, which is how these disks find it.
    this.psromMode = 1;
    this.psromOfs = 0;

    this.cards = [];                       // cards[slot], see addCard()
    this.slots = {};                       // the resolved map fit() was given
    this.psrom = null;                     // Agat-7 ЭмПЗУ, if fitted
    this.xram = null;                      // Agat-7 ОЗУ expansion, if fitted
    this.xram9 = null;                     // Agat-9 ОЗУ expansion, if fitted

    // Video. `mode` is the $C7xx register; `appleVideo` says whether the
    // Apple-compatible switches have taken over the display, which only ever
    // happens on the Agat-9 — the Agat-7 has no Apple modes and wires that
    // address range to interrupt control instead.
    this.mode = 0;
    this.prevMode = 0;
    this.appleVideo = false;
    this.palette = new AGAT.Palette();
    this.text = true;
    this.mixed = false;
    this.page2 = false;
    this.hires = false;
    // Video interrupts. Software arms both at $C04x and disarms them at $C05x
    // on the Agat-7 or $C02x on the Agat-9 — different addresses on the two
    // machines, and swapping them hangs software that otherwise runs.
    //
    // One 312-line counter drives both, as on the boards. The Agat-7 buffers
    // bit 4 of it onto the IRQ line, so the line is asserted for 16 lines and
    // released for 16 — 488 Hz, ten assertions a frame, with the last release
    // cut to 8 lines by the counter's reload. The Agat-9's timing PROM pulses
    // the line low for one line in every eight: 1953 Hz, 39 a frame. NMI is the
    // same counter's blanking edge, which the two machines buffer in opposite
    // senses.
    //
    // The sub-frame interrupt is a LEVEL, and that matters more than the rate
    // does: a 6502 whose IRQ line is still low re-enters the handler as soon as
    // RTI restores I, so a short handler runs many times per assertion —
    // roughly the assertion's length over its own.
    this.videoInts = false;
    var us = AGAT.CPU_HZ / 1000000;
    this.inVblank = false;
    // The free-running line counter and the level it produces, which the arming
    // latch gates but does not stop.
    this.linePeriod = 20000 * us / LINES;
    this.rasterLine = 0;
    this.nextLine = 0;
    this.irqRaw = false;
    this.speaker = 0;           // toggles; the audio layer samples the edges
    this.speakerEdges = [];
    this.kbdLatch = 0;

    // Keyboard layout indicator: $FF Latin, $7F Cyrillic, masked $C0 on Agat-9.
    this.cyrillic = false;

    this.trace = null;
    this.ioSeen = Object.create(null);

    this.cpu = new AGAT.CPU(this);
    var self = this;
    this.cpu.reset = AGAT.CPU.prototype.reset;
    this.clock = function () { return self.cpu.cycles; };
  }

  // The two machines in their standard configuration: how much base RAM, and
  // what is in every slot. One table, so App and tools/harness build the same
  // machine instead of each keeping its own card list.
  //
  // The Agat-7 is 64K on the motherboard plus two 32K cards — a ЭмПЗУ in slot 2
  // behind $D000-$FFFF and an ОЗУ expansion in slot 4 that can take
  // $8000-$BFFF over from base RAM. That is 128K, in three separate devices
  // rather than one setting.
  //
  // 64K is the base RAM of the delivered machine: ФгЗ.032.002 ТО4 табл.1 gives
  // блок системный ФгЗ.038.650 as "ОЗУ — 64К байт", §2.1 gives 32K as the
  // minimum rather than the standard, and табл.8 enumerates screen pages ЭС 0-7,
  // of which ЭС 4-7 exist only on a board with the two switchable arrays. The
  // 32K default agat-emulator starts from (sysconf.c:303-306) is a choice in its
  // configuration dialog, not a fitting the manual describes; its card
  // complement (sysconf.c:72-77, 143-150) is what we follow here.
  //
  // `ram` is base RAM only, which is also all the video controller can ever
  // scan.
  Machine.PROFILES = {
    7: {
      ram: 0x10000,
      slots: {
        2: { card: 'psrom', ram: 0x8000 },
        3: { card: 'fdd140' },
        4: { card: 'xram', ram: 0x8000 },
        5: { card: 'fdd840' },
      },
    },
    9: {
      ram: 0x20000,
      slots: {
        2: { card: 'xram9', ram: 0x20000 },
        5: { card: 'fdd840' },
        6: { card: 'fdd140' },
      },
    },
  };

  // Which slot holds which card, by name — what everything that wants "the 140K
  // drive" asks. Derived from the profiles so there is nothing to keep in step.
  Machine.SLOTS = (function () {
    var out = {}, model, slots, n;
    for (model in Machine.PROFILES) {
      out[model] = {};
      slots = Machine.PROFILES[model].slots;
      for (n in slots) out[model][slots[n].card] = Number(n);
    }
    return out;
  })();

  // Where a mouse goes when one is asked for. Never stock — a mouse was bought
  // separately, and nothing that came with the machine expects one — so it is
  // an override like any other, and this is only the slot the gear popup and
  // the tools reach for by default.
  //
  // Slot 6 on the Agat-7 and slot 4 on the Agat-9 are what the stock complement
  // leaves free, and each is a slot the software of its machine looks in:
  // MouseGraf 1.6 probes exactly slots 1 and 6 for a parallel mouse, and 4.4
  // sweeps 6 down to 1.
  Machine.MOUSE_SLOTS = { 7: 6, 9: 4 };

  // Where a printer card goes when one is asked for, which is never stock
  // either, and for a reason of its own: the card's $Cn00 page begins with the
  // same $18 a parallel mouse is looked for by — Klondike takes the first such
  // slot from 2 up and MouseGraf 4.4 the first from 7 down — so a machine with
  // both has one program or the other polling the printer for its mouse.
  //
  // Slot 3 is the Agat-9's other free one. The Agat-7 has 1 and 6 free and the
  // mouse has 6 too; a machine asked for both gives the printer slot 1 — see
  // slotsFor. Neither is where every program looks: Word Master 1.0
  // (examples/word-master.agc) drives $C0D0-$C0D3 and nothing else, which is
  // slot 5, the stock Agat-7's 840K controller. That is for a container or an
  // address to say — `printer=sm6337:5`.
  Machine.PRINTER_SLOTS = { 7: 6, 9: 3 };

  // A profile's slots with overrides merged over them. An override may name a
  // different card, a different size, a second drive, or all of them; `null`
  // empties the slot. Keys are slot numbers, and sizes are bytes — the .agc
  // that carries them speaks kilobytes and converts on the way in.
  //
  // A machine has one card of a class — that is what a class is, and what the
  // menus and the address are written against — so an override that names one
  // somewhere is that card moved, not a second one beside the stock machine's.
  // The profile's copy goes before anything is merged, or a container that puts
  // the 840K controller in slot 6 gets the stock one at slot 5 as well, and
  // whatever asks which slot holds it is answered 5.
  Machine.resolveSlots = function (model, overrides) {
    var base = Machine.PROFILES[model === 7 ? 7 : 9].slots, out = {}, n, o, was, b;
    for (n in base) {
      out[n] = { card: base[n].card };
      if (base[n].ram) out[n].ram = base[n].ram;
    }
    for (n in (overrides || {})) {
      o = overrides[n];
      if (!o || !o.card) continue;
      for (b in out) {
        if (Number(b) !== Number(n) &&
            Machine.classOf(out[b].card) === Machine.classOf(o.card)) delete out[b];
      }
    }
    for (n in (overrides || {})) {
      o = overrides[n];
      was = out[n];
      if (!o) { delete out[n]; continue; }
      if (!o.card && !was) continue;                 // a size for an empty slot
      out[n] = { card: o.card || was.card };
      // A size survives a slot being re-sized but not re-carded: 32K of ЭмПЗУ
      // says nothing about the drive someone puts there instead. The drive
      // count goes the same way, and a controller says nothing about how many
      // drives hang off the card that replaced it.
      if (o.ram) out[n].ram = o.ram;
      else if (was && out[n].card === was.card && was.ram) out[n].ram = was.ram;
      if (o.drives > 1) out[n].drives = o.drives;
      else if (was && out[n].card === was.card && was.drives) {
        out[n].drives = was.drives;
      }
      // What is on the end of a printer card's cable; see printer.js. The
      // paper is the sheet loaded into the printer there.
      if (o.paper) out[n].paper = o.paper;
      if (o.jumpers !== undefined) out[n].jumpers = o.jumpers;
      if (o.busy !== undefined) out[n].busy = o.busy;
      if (o.ready !== undefined) out[n].ready = o.ready;
    }
    return out;
  };

  // Which slot holds the named card in a resolved map, or -1.
  Machine.slotOf = function (slots, card) {
    for (var n in slots) if (slots[n].card === card) return Number(n);
    return -1;
  };

  // ---- cards, as against slots ----------------------------------------------
  //
  // A slot number belongs to a model: the 140K drive is slot 3 on the Agat-7
  // and slot 6 on the Agat-9, and the slot each machine leaves free for a mouse
  // is not the same one either. So anything that has to outlive a change of
  // model — a container's machine carried across to the other one, the gear
  // popup's menus, the address — travels as cards rather than as a slot map,
  // and the slots are worked out for whichever machine is being built.
  //
  // A card's class is what the menus and the address name it by. It is the card
  // itself for everything except the mice, which share one: a machine has at
  // most one mouse, and swapping a «Марсианка» for a Ниппель is one choice,
  // not a card added beside another. The printers are a class the same way —
  // one card, and which printer its cable goes to.
  Machine.classOf = function (card) {
    if (card.indexOf('mouse-') === 0) return 'mouse';
    return card === 'printer' || card.indexOf('printer-') === 0 ? 'printer' : card;
  };

  // Where this model puts a card of that class of its own accord, or -1 for a
  // class it does not take at all — which is how an Agat-7's ЭмПЗУ is dropped
  // on the way to an Agat-9 rather than landing on whatever sits at slot 2.
  Machine.stockSlot = function (model, cls) {
    if (cls === 'mouse') return Machine.MOUSE_SLOTS[model === 7 ? 7 : 9];
    if (cls === 'printer') {
      return Machine.PRINTER_SLOTS[model] === undefined ? -1 : Machine.PRINTER_SLOTS[model];
    }
    var n = Machine.SLOTS[model === 7 ? 7 : 9][cls];
    return n === undefined ? -1 : n;
  };

  // Which slot holds a card of this class in a resolved map, or -1.
  Machine.slotOfClass = function (slots, cls) {
    for (var n in slots) {
      if (Machine.classOf(slots[n].card) === cls) return Number(n);
    }
    return -1;
  };

  // An override map read as cards: class -> {card, ram, slot}, or null for a
  // class deliberately absent. A container's `null` slot is the card that
  // model keeps there being taken away, which is a statement about the card
  // and not about the number.
  Machine.cardsOf = function (model, overrides) {
    var stock = Machine.PROFILES[model === 7 ? 7 : 9].slots, out = {}, n, o;
    for (n in (overrides || {})) {
      o = overrides[n];
      if (!o) {
        // An emptied slot is the class taken away, but a container may empty
        // the slot its model keeps a card in and name that same card in
        // another — «the 840K controller lives at 6» said in two entries. The
        // card it names wins whichever entry is read first, so a slot number
        // never decides which of the two the machine gets.
        if (stock[n] && !(Machine.classOf(stock[n].card) in out)) {
          out[Machine.classOf(stock[n].card)] = null;
        }
        continue;
      }
      out[Machine.classOf(o.card)] = { card: o.card, ram: o.ram || 0,
                                       slot: Number(n) };
      // Said only where there is something to say: one drive is what a card
      // means on its own, and a `drives` on every entry would be noise in
      // every container and every address.
      if (o.drives > 1) out[Machine.classOf(o.card)].drives = o.drives;
      if (o.paper) out[Machine.classOf(o.card)].paper = o.paper;
    }
    return out;
  };

  // Cards back to an override map for the model being built. `from` is the
  // model they were described for: a slot named for that model is where the
  // card stays, and on any other model each card goes where that model puts
  // one. Null when there is nothing to say, which is what resolveSlots and the
  // .agc writer both read as a stock machine.
  //
  // Two cards asked for can want the same slot — a mouse and a printer on an
  // Agat-7 are both put in 6 — and a slot map holds one. The printer gives way,
  // whichever was named first, to the lowest slot neither the stock machine
  // nor anything else asked for is using. A card given a slot of its own is
  // where it was put, and whoever put two there meant the second.
  Machine.slotsFor = function (model, cards, from) {
    var stock = Machine.PROFILES[model === 7 ? 7 : 9].slots;
    var out = {}, any = false, order = [], cls, e, n, own, i;
    for (cls in (cards || {})) if (cls !== 'printer') order.push(cls);
    if (cards && 'printer' in cards) order.push('printer');
    for (i = 0; i < order.length; i++) {
      cls = order[i];
      e = cards[cls];
      own = e && e.slot !== undefined && model === from;
      n = own ? e.slot : Machine.stockSlot(model, cls);
      if (n < 0) continue;
      // A class taken away empties the slot its card would have had, and not
      // the card of another class that has been put there.
      if (!e && out[n]) continue;
      if (e && !own && out[n]) {
        for (n = 1; n < 7 && (stock[n] || n in out); n++) {}
        if (n > 6) continue;
      }
      out[n] = e ? { card: e.card, ram: e.ram || 0 } : null;
      if (e && e.drives > 1) out[n].drives = e.drives;
      if (e && e.paper) out[n].paper = e.paper;
      any = true;
    }
    return any ? out : null;
  };

  // Two layers of cards, the second winning class by class — a container says
  // what the program wants, and the menus say what was asked for on top of it.
  // A class the second layer does not mention is silence rather than absence:
  // only an explicit null takes a card away.
  Machine.mergeCards = function (base, over) {
    var out = {}, cls;
    for (cls in (base || {})) out[cls] = base[cls];
    for (cls in (over || {})) out[cls] = over[cls];
    return out;
  };

  function mouseRom(roms) {
    return roms.mouse && roms.mouse.length >= 0x800
      ? roms.mouse.subarray(0x700, 0x800) : null;
  }

  // Populate the slots from a resolved map. `roms` carries the two floppy ROMs;
  // the memory cards have none, their $Cn00 page being the register itself.
  Machine.prototype.fit = function (slots, roms) {
    roms = roms || {};
    // Kept, not just read: which card is in which slot is a question asked of
    // the machine long after it is built — where a disk goes, what a
    // container's `in` means — and a caller holding the map separately is a
    // caller that can hold the wrong one.
    this.slots = slots || {};
    for (var n in slots) {
      var spec = slots[n], card = null;
      switch (spec.card) {
        case 'psrom':
          if (AGAT.Psrom7) card = new AGAT.Psrom7({ size: spec.ram });
          break;
        case 'xram':
          if (AGAT.Xram7) card = new AGAT.Xram7({ size: spec.ram });
          break;
        case 'xram9':
          if (AGAT.Xram9) card = new AGAT.Xram9({ size: spec.ram });
          break;
        case 'fdd840':
          if (AGAT.Disk840) {
            card = new AGAT.Disk840({ rom: roms.teac, drives: spec.drives });
          }
          break;
        case 'fdd140':
          if (AGAT.Disk140) {
            card = new AGAT.Disk140({
              rom: this.model === 7 ? roms.shugart7 : roms.shugart9,
              drives: spec.drives,
            });
          }
          break;
        case 'mouse-nippel':
          if (AGAT.MouseNippel) card = new AGAT.MouseNippel();
          break;
        // The parallel mice are the same printer card with a different mouse on
        // the cable, and the card comes two ways: with its ROM page fitted or
        // without. That is a real choice and not a detail, because a program
        // reads the page — and port B with it — before it will touch the ports,
        // and the programs disagree. MouseGraf 1.6 takes either an empty page
        // or the ROM's $18 depending on bit 7 of its own $6F ($8023-$8033), and
        // in the mode it starts in it wants the page empty; 4.4 will not look
        // at a card without the ROM; Klondike wants the ROM and $FF at $C0n1.
        //
        // Hence three fittings for two mice: a «Марсианка» on either card, and
        // the ММ-8031 on the one its own programs look for.
        case 'mouse-mars':
          if (AGAT.MouseMars) card = new AGAT.MouseMars(null);
          break;
        case 'mouse-mars-rom':
          if (AGAT.MouseMars) card = new AGAT.MouseMars(mouseRom(roms));
          break;
        case 'mouse-mm8031':
          if (AGAT.MouseMM8031) card = new AGAT.MouseMM8031(mouseRom(roms));
          break;
        // The same card again, whole: all 2K of the ROM the mice show a page
        // of, and a recorder on the end of the cable. Which printer the name
        // asks for is which cable, and so what the recorder answers on the
        // status pins; a slot map that spells `jumpers`, `busy` or `ready` out
        // has the last word. See printer.js.
        default:
          var kind = AGAT.Printer ? AGAT.Printer.kindOf(spec.card) : null;
          if (kind) {
            var wiring = {
              jumpers: spec.jumpers === undefined ? kind.jumpers : spec.jumpers,
              busy: spec.busy, ready: spec.ready, paper: spec.paper,
            };
            var Far = kind.printer && AGAT[kind.printer];
            card = new AGAT.Printer({
              rom: roms.mouse, model: this.model, name: kind.name,
              cable: Far && Far.Cable && Far.hasRoms(roms) ? new Far.Cable(roms, wiring) : null,
              jumpers: wiring.jumpers, busy: wiring.busy, ready: wiring.ready,
            });
          }
          break;
      }
      if (card) this.addCard(Number(n), card);
    }
    return this;
  };

  // ---- where a disk goes -----------------------------------------------------
  //
  // The drives, as the machine rather than the page sees them. The page fills
  // drives one way and the tools have to fill them the same way, which they can
  // only do if the rules are somewhere both can reach: App.slotFor, App.place
  // and App.mountSpot are these three, with the session's bookkeeping around
  // them.

  // The controller a medium of this kind belongs to, or -1. The media kind, not
  // the file's: a .dsk and a .nib of one disk are the same drive's business.
  // Statics, both of these, because a slot map is answer enough and the page
  // asks before it has built the machine the map is for.
  Machine.slotForKind = function (slots, kind) {
    return Machine.slotOf(slots, kind === 'nib140' ? 'fdd140' : 'fdd840');
  };

  // A card name or `slot:N` as a slot of this map, -1 for a card it has not
  // got. Both a container's `boot` and a medium's `in` are spelled this way.
  Machine.slotNamed = function (slots, spec) {
    var m = /^slot:([0-7])$/.exec(spec || '');
    return m ? Number(m[1]) : Machine.slotOf(slots, spec);
  };

  // A medium's `in` as a drive: `undefined` where it said nothing, `null` for
  // `none`, `{slot, drv}` otherwise. A drive this machine has not got reads as
  // nothing said, and the medium takes its turn with the rest.
  Machine.prototype.spotFor = function (spec) {
    if (!spec) return undefined;
    if (spec === 'none') return null;
    var m = /^(.*?)(?::([12]))?$/.exec(spec);
    var slot = Machine.slotNamed(this.slots, m[1]);
    var card = slot < 0 ? null : this.cards[slot];
    var drv = m[2] === '2' ? 1 : 0;
    if (!card || !card.insert || drv >= (card.drives || 1)) return undefined;
    return { slot: slot, drv: drv };
  };

  // The first empty drive a medium of this kind can go in, or null for a
  // machine that has no such drive or none of them free.
  Machine.prototype.freeSpot = function (kind) {
    var slot = Machine.slotForKind(this.slots, kind), d;
    var card = slot < 0 ? null : this.cards[slot];
    if (!card || !card.insert) return null;
    for (d = 0; d < (card.drives || 1); d++) {
      if (!card.mediaAt(d)) return { slot: slot, drv: d };
    }
    return null;
  };

  // Called before every instruction. One line counter, running whether or not
  // software has armed anything: on the boards the counter is always counting
  // and $C04x only enables the buffer that puts it on the bus, so $C019 answers
  // from the live raster and arming mid-frame picks the line counter up where
  // it is.
  Machine.prototype.pollInterrupts = function (now) {
    while (now >= this.nextLine) {
      this.nextLine += this.linePeriod;
      if (++this.rasterLine >= LINES) this.rasterLine = 0;
      var line = this.rasterLine;
      this.inVblank = line >= DISPLAYED;
      // The Agat-7 takes NMI where blanking starts and the Agat-9 where it
      // ends: one signal, buffered in opposite senses on the two machines.
      if (line === (this.model === 7 ? DISPLAYED : 0) && this.videoInts) this.cpu.nmi();
      var on = irqAtLine(this.model, line);
      if (on && !this.irqRaw && this.onSubInt) this.onSubInt();  // diagnostics
      this.irqRaw = on;
    }
    this.cpu.irqLine = this.videoInts && this.irqRaw;
  };

  // Lines between assertions of the sub-frame interrupt — what the status line
  // and the sound tools report a rate from.
  Machine.prototype.irqPeriod = function () {
    return this.linePeriod * (this.model === 7 ? 32 : 8);
  };

  // Every register the CPU can read has to be back at its power-on value before
  // cpu.reset() fetches the vector, and that includes the ones on cards. The
  // ЭмПЗУ matters most: read-enabled, it answers $D000-$FFFF from its own RAM,
  // so the monitor and all three vectors come from the card rather than the
  // ROM. Cards are reset in slot order, before the CPU.
  Machine.prototype.reset = function () {
    this.videoInts = false;
    this.inVblank = false;
    this.rasterLine = 0;
    this.nextLine = this.cpu ? this.cpu.cycles + this.linePeriod : 0;
    this.irqRaw = irqAtLine(this.model, 0);
    this.mode = this.prevMode = 0;
    this.appleVideo = false;
    this.text = true;
    this.mixed = false;
    this.page2 = false;
    this.hires = false;
    this.palette.reset();
    if (this.mem7) this.mem7.reset();
    else this.map = Uint8Array.from(STARTUP_MAP);
    this.psromMode = 1;
    this.psromOfs = 0;
    this.kbdLatch = 0;
    for (var s = 0; s < this.cards.length; s++) {
      var c = this.cards[s];
      if (c && c.reset) c.reset(this.cpu.cycles);
    }
    this.cpu.reset();
  };

  // $C700-$C7FF: the value is the low byte of the address, on reads as well as
  // writes. Reading returns $FF on the Agat-7 and the previous mode on Agat-9.
  Machine.prototype.videoSel = function (lo) {
    var prev = this.prevMode;
    this.prevMode = this.mode;
    this.mode = lo;
    this.appleVideo = false;
    return this.model === 7 ? 0xff : prev;
  };

  // The decoded mode, as the renderer wants it.
  Machine.prototype.videoMode = function () {
    return this.model === 7 ? AGAT.videoSel.sel7(this.mode, this.ramSize)
                            : AGAT.videoSel.sel9(this.mode);
  };

  // Enter a slot's card ROM directly — the emulator's equivalent of typing
  // PR#6. Some disks' loaders never get entered by the monitor's slot scan, and
  // it is what a "Boot" button should do.
  Machine.prototype.bootSlot = function (n) {
    this.cpu.s = 0xff;
    this.cpu.p = 0x24;
    this.cpu.pc = 0xc000 + n * 0x100;
  };

  // Install a card. `card` may expose rom (256 bytes at $Cn00), read(reg, now)
  // and write(reg, val, now) for its $C080+16n register file.
  Machine.prototype.addCard = function (n, card) {
    this.cards[n] = card;
    if (card) card.slot = n;             // a card whose registers name its slot
    if (card && card.rom) this.slotRom.set(card.rom, n * 0x100);
    if (AGAT.Psrom7 && card instanceof AGAT.Psrom7) this.psrom = card;
    if (AGAT.Xram7 && card instanceof AGAT.Xram7) this.xram = card;
    if (AGAT.Xram9 && card instanceof AGAT.Xram9) this.xram9 = card;
    return card;
  };

  // ---- bus ---------------------------------------------------------------

  // $C800-$CFFF, the window the slots share for a ROM bigger than their page.
  // It belongs to whichever card has switched its own in, and the bus has no
  // say in which: every card sees every access, because the one thing they
  // all decode is $CFxx, which tells each of them to let go. So each is asked,
  // and the lowest slot with its window open is the one that is heard — two
  // open at once is a bus fight on the real machine and a program's mistake.
  // With none open the window reads 0.
  Machine.prototype.expRead = function (a) {
    var v = -1, s, c, got;
    for (s = 1; s < this.cards.length; s++) {
      c = this.cards[s];
      if (!c || !c.readExp) continue;
      got = c.readExp(a);
      if (v < 0) v = got;
    }
    return v < 0 ? 0 : v;
  };

  Machine.prototype.expWrite = function (a) {
    for (var s = 1; s < this.cards.length; s++) {
      var c = this.cards[s];
      if (c && c.writeExp) c.writeExp(a);
    }
  };

  // CPU address -> physical RAM index. On the Agat-7 the map is the identity
  // and this is a no-op; on the Agat-9 each 8K window can point at any of the
  // sixteen banks.
  Machine.prototype.phys = function (a) {
    if (this.model === 7) return this.mem7.phys(a);
    return (this.map[a >> BANK_SHIFT] << BANK_SHIFT) | (a & (BANK_SIZE - 1));
  };

  // $D000-$DFFF is backed by one half of its window's bank, chosen by mode bit
  // 3; $E000-$FFFF by the window above it.
  Machine.prototype.psromAddr = function (a) {
    return a < 0xe000 ? this.phys((a + this.psromOfs - 0x1000) & 0xffff) : this.phys(a);
  };

  Machine.prototype.psromReadsRam = function () { return (this.psromMode & 3) !== 1; };
  Machine.prototype.psromWritesRam = function () {
    var m = this.psromMode & 3;
    return m === 1 || m === 3;
  };

  Machine.prototype.read = function (a) {
    if (a >= 0xc700 && a < 0xc800) return this.videoSel(a & 0xff);
    if (a < 0xc000) {
      // A selected ОЗУ expansion owns $8000-$BFFF outright, whatever base RAM
      // would have put there. Deselecting hands the address straight back —
      // agat-emulator does the same thing by broadcasting XRAM_RELEASE and
      // letting baseram reclaim the window (xram7.c:150-156, baseram.c:532-540).
      if (this.xram && a >= 0x8000 && this.xram.selected()) return this.xram.read(a);
      // The Agat-9's card takes windows over one at a time, and an enabled
      // window is its for reads and writes both.
      if (this.xram9 && this.xram9.owns(a)) return this.xram9.readMem(a);
      var p = this.phys(a);
      return p < 0 ? 0xff : this.ram[p];             // Agat-7 open bus reads $FF
    }
    if (a < 0xc100) return this.ioRead(a);
    if (a < 0xc200 && this.model === 9) {
      // Mapping register file: reading back gives the window's current bank.
      return (a & 0xf0) | this.map[(a & 0xf0) >> 4];
    }
    if (a < 0xc800) {
      var pc = this.cards[(a >> 8) & 7];
      if (pc && pc.readReg) return pc.readReg(a);
      return this.slotRom[a - 0xc000];
    }
    if (a < 0xd000) return this.expRead(a);
    if (this.model === 7) {
      // The ЭмПЗУ card, when it has reads enabled, covers the monitor too.
      if (this.psrom && this.psrom.readsRam()) return this.psrom.read(a);
      return a >= 0xf800 ? this.rom[a - 0xf800] : 0xff;
    }
    // An expansion card that has taken $D000-$FFFF over answers first, but only
    // while its own mode enables reads: with them off it releases the window
    // and the motherboard has it back (xram9.c, xram_restore_segment case 6).
    if (this.xram9 && this.xram9.ownsHigh(a) && this.xram9.readsRam()) {
      return this.xram9.readHigh(a);
    }
    if (this.psromReadsRam()) return this.ram[this.psromAddr(a)];
    return a >= this.romBase ? this.rom[(a - this.romBase) & (this.rom.length - 1)] : 0;
  };

  Machine.prototype.write = function (a, v) {
    if (a >= 0xc700 && a < 0xc800) { this.videoSel(a & 0xff); return; }
    if (a < 0xc000) {
      if (this.xram && a >= 0x8000 && this.xram.selected()) {
        this.xram.write(a, v);                       // dropped if write-protected
        return;
      }
      if (this.xram9 && this.xram9.owns(a)) { this.xram9.writeMem(a, v); return; }
      var p = this.phys(a);
      if (p >= 0) this.ram[p] = v;
      return;
    }
    if (a < 0xc100) { this.ioWrite(a, v); return; }
    if (a < 0xc200 && this.model === 9) {
      // A store to $C1nv sets window n to bank v — the value is in the address,
      // the byte written is ignored.
      this.map[(a & 0xf0) >> 4] = a & 0x0f;
      return;
    }
    if (a < 0xc800) {
      var wc = this.cards[(a >> 8) & 7];
      if (wc && wc.writeReg) wc.writeReg(a);
      return;                                     // slot ROM is otherwise read-only
    }
    if (a < 0xd000) { this.expWrite(a); return; }
    if (this.model === 7) {
      if (this.psrom) this.psrom.write(a, v);     // no base RAM up here
      return;
    }
    // Unlike a read, a write to a window the card holds never falls through: it
    // is taken or dropped, which is the card's write protection.
    if (this.xram9 && this.xram9.ownsHigh(a)) {
      if (this.xram9.writesRam()) this.xram9.writeHigh(a, v);
      return;
    }
    if (this.psromWritesRam()) this.ram[this.psromAddr(a)] = v;
  };

  // $C080-$C08F. The Agat-9 takes the whole mode from the low nibble of the
  // address, in one access and with no Apple-style "two reads to arm writing" —
  // but only a *write* switches. A read just reports the current mode, which is
  // why the monitor can poll it without paging itself out from under its feet.
  Machine.prototype.langCard = function (reg, isWrite) {
    if (!isWrite) return;
    this.psromMode = reg & 0x0f;
    this.psromOfs = (this.psromMode & 8) ? 0x1000 : 0;
  };

  Machine.prototype.psromStatus = function () {
    var res = this.psromMode | 0xf0;
    return (res & 3) ? res : (res | 2);
  };

  // ---- $C0xx -------------------------------------------------------------

  Machine.prototype.note = function (a, v, w) {
    var k = (w ? 'W' : 'R') + a.toString(16);
    this.ioSeen[k] = (this.ioSeen[k] || 0) + 1;
    if (this.trace) this.trace(w ? 'W' : 'R', a, v, this.cpu.pc);
  };

  Machine.prototype.ioRead = function (a) {
    var lo = a & 0xff;
    var v = 0;
    // Base RAM bank register, which is $C0F0-$C0FF and so sits inside the
    // $C080+16n slot range — the Agat-7 has six I/O slots, not seven, and the
    // board spends the seventh slot's page on this instead (ТО4 табл.9: X1-X7
    // get $C090-$C0EF, and $C0F0 is the ООП switch). It has to be decoded
    // before the slot range or the empty slot 7 swallows it.
    //
    // On a 32K board it is not fitted — agat-emulator installs it only above
    // $8000 of RAM (baseram.c:573) — and Mem7.setState is already a no-op at
    // that size, so the read answering $FF is what an undecoded address does
    // either way.
    if (lo >= 0xf0 && this.model === 7) {
      this.mem7.setState(lo & 0x0f);
      this.note(a, 0xff, false);
      return 0xff;
    }
    if (lo >= 0x80) {
      var slot = (lo >> 4) - 8;
      var reg = lo & 0x0f;
      var card = this.cards[slot];
      if (slot === 0) v = this.psromStatus();
      // The memory cards decode their $Cn00 page and nothing else — neither
      // xram7.c nor psrom7.c ever fills baseio_sel — so $C0Ax and $C0Cx are open
      // bus on an Agat-7, not a window into whichever card sits in that slot.
      //
      // Open bus is $FF, as it is for the $Cn00 page above it: agat-emulator
      // leaves baseio_sel filled with empty_read (memory.c:4). A program
      // looking for a card in a slot asks it a question and reads the answer
      // back, and $00 is an answer a card can give — MouseGraf 1.6 takes any
      // slot whose $C0n1 is not $FF for a printer card with a mouse on it, and
      // with $00 here it stops at slot 1 and never reaches the one the mouse
      // is in.
      else if (card && card.read && card.ioRegs !== false) {
        v = card.read(reg, this.cpu.cycles);
      } else {
        v = 0xff;
      }
      this.note(a, v, false);
      return v;
    }
    if (lo === 0x19) { v = this.inVblank ? 0x80 : 0x00; this.note(a, v, false); return v; }
    switch (lo & 0xf0) {
      case 0x00: v = this.kbdLatch; break;                 // $C000 keyboard
      case 0x10: this.kbdLatch &= 0x7f; v = this.kbdLatch; break;
      case 0x20: if (this.model === 9) this.setVideoInts(false); v = 0; break;
      case 0x40: this.setVideoInts(true); v = 0; break;
      case 0x30: this.toggleSpeaker(); v = 0; break;
      case 0x50: this.videoSwitch(lo & 0x0f); v = 0; break;
      case 0x60: v = this.readAnalog(lo & 0x0f); break;
      case 0x70: v = 0; break;         // the one-shot trigger, with nothing to time
      default: v = 0; break;
    }
    this.note(a, v, false);
    return v;
  };

  Machine.prototype.ioWrite = function (a, v) {
    var lo = a & 0xff;
    this.note(a, v, true);
    if (lo >= 0xf0 && this.model === 7) { this.mem7.setState(lo & 0x0f); return; }
    if (lo >= 0x80) {
      var slot = (lo >> 4) - 8;
      var reg = lo & 0x0f;
      var card = this.cards[slot];
      if (slot === 0) this.langCard(reg, true);
      else if (card && card.write && card.ioRegs !== false) {
        card.write(reg, v, this.cpu.cycles);
      }
      return;
    }
    switch (lo & 0xf0) {
      case 0x10: this.kbdLatch &= 0x7f; break;
      case 0x20: if (this.model === 9) this.setVideoInts(false); break;
      case 0x40: this.setVideoInts(true); break;
      case 0x30: this.toggleSpeaker(); break;
      case 0x50: this.videoSwitch(lo & 0x0f); break;
      default: break;
    }
  };

  // $C060-$C067. $C060 is the cassette input, $C061/$C062 the two buttons,
  // $C064-$C067 the paddle one-shots.
  //
  // **Nothing is plugged into the game port**, and that is a state software
  // reads rather than one it cannot see. agat-emulator's joystick/joystick.c
  // gives the empty port its own pair of handlers — `joy_button_none` and
  // `joy_status_none`, the procs a machine gets when its joystick device is
  // anything but DEV_MOUSE or DEV_JOYSTICK — and both answer $FF:
  //
  //   * the buttons idle **high**. A fitted joystick pulls them down and
  //     releases them to $80 when pressed (`joy_button_joy` answers $7F/$FF),
  //     so high on both is "no stick", not "both pressed".
  //   * the one-shots **never expire**. With no potentiometer across it the
  //     558's timing capacitor never charges, so bit 7 stays set however long
  //     after the $C070 trigger it is read.
  //
  // Alice в стране чудес reads exactly that pair at $98AC: buttons high sends
  // it straight to "no stick", and failing that it counts loops until each
  // one-shot drops and calls a stick fitted if either count is nonzero. A port
  // answering $00 on the buttons and timing out at mid-scale is a centered
  // joystick with its buttons up, and the game hands the controls to it and
  // stops reading the keyboard. Fitting one means driving these from a real
  // input, not softening what an empty port says.
  //
  // $C063 answers $80. It is read exactly once on the whole 840K disk — by the
  // boot loader, which does BIT $C063 and jumps into a stack-trashing decoy
  // unless N comes back set. That is the loader's tamper check, and on the real
  // machine the input it reads sits high.
  Machine.prototype.readAnalog = function (n) {
    switch (n) {
      case 0: return 0;
      case 1: case 2: return 0x80;
      case 3: return (this.cyrillic ? 0x7f : 0xff) &
                     (this.model === 9 ? 0xc0 : 0xff);
      case 4: case 5: case 6: case 7: return 0x80;
      default: return 0;
    }
  };

  // $C04x arms both interrupts, $C05x (Agat-7) or $C02x (Agat-9) disarms them.
  // This only connects the counter to the CPU: the counter itself never stops,
  // so arming mid-frame picks it up wherever it has got to.
  Machine.prototype.setVideoInts = function (on) {
    if (!on) this.cpu.irqLine = false;      // disarming drops the line at once
    this.videoInts = on;
  };

  // $C050-$C05F. On the Agat-7 this whole page disables video interrupts and
  // touches nothing else. On the Agat-9 the low half is the Apple video
  // switches and the high half is the palette register.
  Machine.prototype.videoSwitch = function (n) {
    if (this.model === 7) { this.setVideoInts(false); return; }
    if (n & 8) { this.palette.select(n & 7); return; }
    this.appleVideo = true;
    switch (n) {
      case 0x0: this.text = false; break;
      case 0x1: this.text = true; break;
      case 0x2: this.mixed = false; break;
      case 0x3: this.mixed = true; break;
      case 0x4: this.page2 = false; break;
      case 0x5: this.page2 = true; break;
      // Low-res was never implemented on the Agat, so $C056 selects hires too.
      case 0x6: this.hires = true; break;
      case 0x7: this.hires = true; break;
      default: break;
    }
  };

  Machine.prototype.toggleSpeaker = function () {
    this.speaker ^= 1;
    if (this.speakerEdges.length < 200000) this.speakerEdges.push(this.cpu.cycles);
  };

  // The keyboard table's bytes already carry bit 7 where it means something
  // (0x88 is the left arrow, not a stripped 0x08), so set it rather than
  // rebuild the value.
  Machine.prototype.keyDown = function (code) { this.kbdLatch = (code | 0x80) & 0xff; };

  // ЛАТ / РУС. Software reads which is active at $C063. Set rather than
  // toggled, because which layout the board is in is the input and a toggle is
  // only how a person asks for it.
  Machine.prototype.setLayout = function (rus) {
    this.cyrillic = !!rus;
    return this.cyrillic;
  };

  AGAT.Machine = Machine;
})(typeof globalThis !== 'undefined' && (globalThis.AGAT = globalThis.AGAT || {}));
