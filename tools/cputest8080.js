// Runs the classic 8080 test programs against src/cpu8080.js.
//
//   node tools/cputest8080.js [dir]     default tmp/cpu8080-tests
//
// Two of them are here in tools/, the way tools/6502_functional_test.bin is:
//
//   8080PRE.COM  the preliminary test, a second
//   8080EXM.COM  the exerciser, and the one that matters — it CRCs the result
//                of every instruction over many operand and flag combinations
//                against checksums taken from a real chip, which is what makes
//                "the CPU is right" a measurement. Several minutes.
//
// Two more can be dropped into `dir` and will then be run as well. They are not
// carried here because each carries a commercial copyright notice — Microcosm
// Associates 1980 and Supersoft Associates 1981 — and neither covers anything
// the exerciser does not:
//
//   for f in TST8080.COM CPUTEST.COM; do
//     curl -sLO --output-dir tmp/cpu8080-tests \
//       https://github.com/superzazu/8080/raw/master/cpu_tests/$f
//   done
//
// All of them are CP/M programs: loaded at $0100, with BDOS calls 2 and 9 at
// $0005 answered here and a jump to $0000 taken as the end.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.dirname(__dirname);
const ctx = vm.createContext({ console, Uint8Array });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/cpu8080.js'), 'utf8'), ctx,
                { filename: 'cpu8080.js' });

const dir = process.argv[2] || path.join(ROOT, 'tmp', 'cpu8080-tests');
const TESTS = [
  ['TST8080.COM', /CPU IS OPERATIONAL/],
  ['8080PRE.COM', /8080 Preliminary tests complete/],
  ['CPUTEST.COM', /CPU TESTS OK/],
  ['8080EXM.COM', /Tests complete/, /ERROR/],
];

let failed = 0;
for (const [name, good, bad] of TESTS) {
  // bundled in tools/, or dropped into `dir` by whoever wanted it
  const p = [path.join(ROOT, 'tools', name), path.join(dir, name)].find(fs.existsSync);
  if (!p) {
    console.log('SKIP  %s - not in %s; see the note at the top of this file', name, dir);
    continue;
  }
  const mem = new Uint8Array(65536);
  mem.set(fs.readFileSync(p), 0x100);
  mem[5] = 0xc9;                       // BDOS: RET, the call is caught below
  let out = '';
  const cpu = new ctx.AGAT.CPU8080({
    read: (a) => mem[a],
    write: (a, v) => { mem[a] = v; },
    input: () => 0xff,
    output: () => {},
    inta: () => 0xff,
  });
  cpu.pc = 0x100;
  const t0 = Date.now();
  let steps = 0;
  for (; steps < 3e10; steps++) {
    if (cpu.pc === 5) {
      if (cpu.r[1] === 2) out += String.fromCharCode(cpu.r[3]);
      else if (cpu.r[1] === 9) {
        for (let a = (cpu.r[2] << 8) | cpu.r[3]; mem[a] !== 0x24; a = (a + 1) & 0xffff) {
          out += String.fromCharCode(mem[a]);
        }
      }
    } else if (cpu.pc === 0) break;
    cpu.step();
  }
  const ok = good.test(out) && !(bad && bad.test(out));
  if (!ok) failed++;
  console.log('%s  %s  (%d instructions, %d T-states, %ds)', ok ? 'PASS' : 'FAIL', name,
              steps, cpu.cycles, Math.round((Date.now() - t0) / 1000));
  if (!ok) console.log(out.replace(/^/gm, '      '));
}
process.exit(failed ? 1 : 0);
