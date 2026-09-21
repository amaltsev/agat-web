// Runs the four classic 8080 test programs against src/cpu8080.js.
//
//   node tools/cputest8080.js [dir]     default tmp/cpu8080-tests
//
// TST8080 and 8080PRE are a second each, CPUTEST half a minute, and 8080EXM —
// the exerciser, which checksums every flag of every instruction against a real
// chip's — several minutes. They are CP/M programs: loaded at $0100, with BDOS
// calls 2 and 9 at $0005 answered here and a jump to $0000 taken as the end.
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
  const p = path.join(dir, name);
  if (!fs.existsSync(p)) { console.log('SKIP  %s (not in %s)', name, dir); continue; }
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
