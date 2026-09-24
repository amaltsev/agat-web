* A container that knows where it lives. A `hosted_at` field, with a digest to
  check the fetched copy against, would let a container dropped on the page put
  itself back into the address: today a dropped one cannot be named there at
  all, so the address carries its machine in full and not the program.
* Sound card: https://agatcomp.ru/agat/Hardware/SoundNCL.shtml
* Configurable char gen: https://gsqsoft.atlassian.net/browse/AGT-1
* `agc.js`'s `readJson` keeps only the fields it knows, so an unknown
  top-level or `media` field is dropped on load and gone from the next
  Save. AGC.md's implementer note asks a reader to carry through what it
  does not understand; only patch records do.
* Merging patches from the *emulator* page. `edit-agc.html` does it per medium
  and `node tools/agc.js merge` on the command line; the emulator's own **Save
  AGC** still only ever appends a patch, which is right for a disk that is
  going back and wrong for one that is not. Add a "merge-in writes"
  option on save?
* Quick saves: the machine snapshotted on hide, so a tab switch is not a
  loss. The store, the panels and the container round trip are in place —
  `src/store.js` and the Load panel — so what is left is the ring itself and
  the questions in tmp/quick-save-open-questions.md: what a ring belongs to,
  how it is evicted, which pause snapshots, whether loading snapshots first,
  and splitting `written` so a save can quiet the leave dialogs.
* Actions recorder, replayable in the emulator. `src/record.js`, `App.runTo`
  and the container's `recordings` are in — a take is the snapshot plus every
  input stamped with its cycle, a write or a machine change ends one, and
  `check.js record` proves a replay lands each input on the cycle it was
  recorded on, including one read back out of a container. What is left:
  - Naming a take, and offering it where a container's controls show. The
    panel calls one by its length and what stopped it; a container that
    carries one has a name for it and nothing on the page reads it yet.
  - Speed control, and then rewind: `runTo` is the seam for both. Rewind
    wants keyframes — re-simulation runs about 15x real time, so a snapshot
    every 30 s of machine time puts a 10-second step under a second.
  - The disk a take assumes. A write after a take was made, saved into the
    container, leaves the take starting from a disk it never saw — it still
    plays, it may not play the same. Left alone deliberately until it is seen
    to bite; then a digest of the disk in the take, so a mismatch is said
    rather than guessed at, and after that the take carrying its own diff from
    the payload, which is `writeBack`'s machinery at record time and belongs
    with the merge-on-save item above.
  - A write *inside* a take, which is the same diff plus keeping a replay's
    writes out of the patches that get saved.
* Printer support - a lot more details on https://gsqsoft.atlassian.net/browse/AGT-8
  - The card, a capture of what it is sent, and the page's Printer row, lamp
    and paper are in (`src/printer.js`, `check.js printer`).
  - The printer itself runs headlessly: the factory firmware on `src/sm6337.js`
    homes, takes bytes over ИРПР-М and strikes needles ([SM6337.md](SM6337.md),
    `tools/sm6337.js`, `check.js sm6337`).
  - The СМ6337 as a cable on `AGAT.Printer`, fed from a saved capture first and
    live after — the gear's Printer row is where it is chosen, and `s` events
    are BUSY coming back. Its character generator against `AGAT.Printer.text`'s
    ГОСТ table is the first thing to check.
  - The printer on the screen: the head and a few lines of paper moving. The
    paper itself is in (`src/paper.js`): A4, A3 or a roll, pages cut where the
    form feed cuts them, ink that adds up where it lands twice.
  - PDF is in (`src/pdf.js`, `tools/sm6337.js --pdf`). What it does not do yet:
    a title or a date in the document information, and any bit depth but eight.
  - Jitter on a strike: x/y and how hard it hits, so overstrikes stand out and
    the page looks its age. `Paper.strike` is where it goes.
  - The СМ6337 driven from Agat cycles rather than its own clock, so a replay
    prints the same page twice; `Printer`'s cable already passes `now`.
  - SM6337.md's "Not settled": the paper step rate, needle flight time, the
    serial port, the head fault, the .06 firmware and its schematic album.
  - Reading a printed page back as text, which would make the switch report an
    oracle in words rather than in dot counts.
  - The capture as a tap on the cable rather than the cable, when there is a
    second cable to tap.
  - The ROM's Ctrl-W graphics dump (`$C864`), not yet exercised.
  - Why the Agat-7's DOS answers `PR#n` with «НЕТ УСТРОЙСТВА» for the card, and
    whether agat-emulator's does.
* Slots in the gear popup: which card is in which slot, seen and changed. The
  menus say what is fitted and the model says where, which has stopped being
  enough — a mouse and a printer both want the Agat-7's slot 6,
  `examples/word-master.agc` needs the printer in 5 where the 840K controller
  is, and today only the address (`printer=sm6337:5`) and a container can say so.
  - The mice as cables on `AGAT.Printer` rather than cards of their own; a
    saved state's mouse entry carries `portA`/`portB` and would need moving.
  - The ППИ card, Фг3.089.106: an 8255 in mode 0 with the loopback jumper
    Фг4.846.625 as a cable, against `TESTCOM7_840.agc`'s ТЕСТ 'ИНТЕРФЕЙС'
    (line 5110 skips modes 1 and 2). Its serial half wants an 8251.
* In "Load" saves overview, wall clock is not enough - should be a date.
* Abandon no-build rule, switch to a build system, pull in PDF and
  anything else that's useful instead of reinventing the wheel.
