// Headless driver.
//
//   node tools/check.js boot   <image> [cycles]  boot and report where it got to
//   node tools/check.js io     <image> [cycles]  histogram of $C0xx accesses
//   node tools/check.js trace  <image> [cycles]  every $C0xx access, in order
//   node tools/check.js pages  <image> [cycles]  RAM write histogram by page
//   node tools/check.js write  <image> [cycles]  boot unlocked, then say what
//                                                the disk was written with
//   node tools/check.js sniff  <file...>         what the sniffer makes of each
//   node tools/check.js keys   <.agc | KeyW=^ | Space>
//                                                the controls panel and the
//                                                board a container leaves,
//                                                drawn in the terminal;
//                                                --group=NAME cuts it to one
//                                                control group, --rus switches
//                                                the layout, --view=agat draws
//                                                the whole machine's board
//   node tools/check.js kbdmenu                  the page's keyboard menu, run
//                                                against a stub <select>
//   node tools/check.js dosui                    the file manager, over a stub
//                                                document and a real disk
//   node tools/check.js saveui                   the saves in the browser: the
//                                                Load panel's list over the
//                                                memory store
//   node tools/check.js agcui                    the container editor's own
//                                                decisions, and a container
//                                                edited and read back
//   node tools/check.js dosnew                   a disk formatted here, written
//                                                to by the DOS on TESTKOM9_840
//                                                and read back; slow
//   node tools/check.js sm6337                   the СМ6337 itself: power-on, the
//                                                switch report it prints, pitch,
//                                                line feed and which way each
//                                                pass goes
//   node tools/check.js printer                  the printer card: the factory
//                                                test's ТЕСТ 'ПЕЧАТЬ', and what
//                                                it put on the cable; slow
//   node tools/check.js urlkeys                  the page's address: a machine
//                                                built from a fragment, and the
//                                                fragment written back out
//   node tools/check.js modules                  the pages vs tools/modules.js
//   node tools/check.js pwa                      the manifest, the icons and the
//                                                worker's precache list
//   node tools/check.js recui                    the Replay panel, over a stub
//                                                document and a real machine
//   node tools/check.js record [image]           record a session, play it back
//                                                into a fresh machine, and
//                                                require the two to agree
//   node tools/check.js state  <image> [cycles]  save the machine mid-run,
//                                                restore it into a fresh one,
//                                                and run both on: the two have
//                                                to stay in step
//
// --model=7|9 overrides the model a container names, --slot=N the boot slot,
// --cold skips the boot and cold-starts into the monitor instead,
// --keys=STR types a string once the machine is up (~ Return, _ Space, ^ Esc,
// ↑↓←→ the arrows) and --per=N is how many cycles each keystroke gets.
//
// `write` is what turns "the save worked" into something measurable:
//
//   node tools/check.js write dos33.dsk --keys='~SAVE_X~'
//   node tools/check.js write examples/TESTCOM7_840.agc 400000000 \
//        --keys='_↓↓↓↓↓↓~_' --per=3000000     # the factory 840K formatter
const fs = require('fs');
const path = require('path');
const H = require('./harness');

const argv = process.argv.slice(2);
const cmd = argv.shift() || 'boot';
const flags = {};
const rest = argv.filter((a) => {
  const m = /^--([a-z]+)(?:=(.*))?$/.exec(a);
  if (!m) return true;
  flags[m[1]] = m[2] === undefined ? true : m[2];
  return false;
});

const hex = (n, w) => '$' + (n >>> 0).toString(16).toUpperCase().padStart(w || 4, '0');
const die = (e) => { console.error(e.message || e); process.exit(1); };

// --- subcommands that need no machine ---------------------------------------

// The names a page's inline script calls but never declares. Regex over the
// source rather than a parse: what is wanted is one class of mistake — a
// function that was renamed or deleted with a caller left behind — and that
// shows up as a bare `name(` with no `function name(` or `var name =` anywhere
// in the script.
//
// Everything the browser and the emulator bring is known here rather than
// discovered, which is the price of not parsing. A name added to the platform
// list is a name this stops watching, so add sparingly.
const PLATFORM = new Set([
  'alert', 'atob', 'btoa', 'confirm', 'clearTimeout', 'clearInterval',
  'decodeURIComponent', 'encodeURIComponent', 'fetch', 'isFinite', 'isNaN',
  'parseFloat', 'parseInt', 'prompt', 'requestAnimationFrame', 'setInterval',
  'setTimeout', 'structuredClone',
  // constructors, called with `new` and matched the same way
  'Array', 'Blob', 'Boolean', 'Date', 'Error', 'File', 'FileReader', 'Image',
  'Map', 'Number', 'Object', 'Promise', 'RegExp', 'Set', 'String',
  'TextDecoder', 'TextEncoder', 'Uint8Array', 'URL', 'Worker',
  // and the emulator's own global, which is a module and not this page
  'AGAT',
]);

function undefinedCalls(html) {
  const bodies = [];
  const re = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) bodies.push(m[1]);
  const src = bodies.join('\n');
  // Comments and strings out first: a `name(` inside a sentence about the code
  // is not a call, and neither is one inside a title= or a status line.
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    .replace(/'(\\.|[^'\\])*'/g, "''")
    .replace(/"(\\.|[^"\\])*"/g, '""')
    .replace(/`(\\.|[^`\\])*`/g, '``');
  const has = new Set();
  let d;
  const decl = /\b(?:function|var|let|const|class)\s+([A-Za-z_$][\w$]*)/g;
  while ((d = decl.exec(code))) has.add(d[1]);
  // A name given to a value counts as declared: `foo = function () {}` and
  // `foo: function ()` are both how this page names things.
  const named = /([A-Za-z_$][\w$]*)\s*[:=]\s*(?:function\b|\([^)]*\)\s*=>)/g;
  while ((d = named.exec(code))) has.add(d[1]);
  // Parameters, which a call inside the same function reaches by name.
  const params = /function[^(]*\(([^)]*)\)/g;
  while ((d = params.exec(code))) {
    d[1].split(',').forEach((v) => { if (v.trim()) has.add(v.trim()); });
  }
  const out = new Set();
  // A bare call: not `.name(`, not `function name(`, not `new name(` — those
  // last two are handled by what is already collected.
  const call = /(^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
  while ((d = call.exec(code))) {
    const name = d[2];
    if (has.has(name) || PLATFORM.has(name)) continue;
    if (/^(if|for|while|switch|catch|return|typeof|new|function|else|do|in|of|delete|void|await|throw)$/.test(name)) continue;
    out.add(name);
  }
  return [...out].sort();
}

if (cmd === 'modules') {
  const scripts = (page) => {
    const html = fs.readFileSync(path.join(H.ROOT, page), 'utf8');
    const out = [], re = /<script src="(src\/[^"]+)"/g;
    let mm;
    while ((mm = re.exec(html))) out.push(mm[1]);
    return { html: html, list: out };
  };
  const want = H.MODULES;
  let bad = false;

  // index.html runs the whole machine, so its list is the module list exactly.
  const main = scripts('index.html');
  const same = main.list.length === want.length && main.list.every((v, i) => v === want[i]);
  console.log('index.html : ' + main.list.join(' '));
  console.log('modules.js : ' + want.join(' '));
  console.log(same ? 'OK - in step' : 'MISMATCH');
  if (!same) bad = true;

  // The tool pages take a subset — no CPU, no video, no ROMs — but it has to
  // be a subset in the same order, because load order is what the one list is
  // for. A module inserted before one of these and not before it here is the
  // "works in Node, blank page in the browser" bug on a page nobody looks at
  // as often.
  for (const page of ['edit-dos.html', 'edit-agc.html']) {
    const p = scripts(page);
    let i = 0;
    const ok = p.list.every((f) => {
      while (i < want.length && want[i] !== f) i++;
      return i++ < want.length;
    });
    console.log(page + ' : ' + p.list.join(' '));
    console.log(ok ? 'OK - a subsequence' : 'MISMATCH - not in the module list, or out of order');
    if (!ok) bad = true;
  }

  // And the sheet they share, which is linked rather than copied.
  for (const page of ['index.html', 'edit-dos.html', 'edit-agc.html']) {
    const has = /<link rel="stylesheet" href="agat.css">/.test(scripts(page).html);
    console.log(page + ' : agat.css ' + (has ? 'linked' : 'MISSING'));
    if (!has) bad = true;
  }

  // Every name a page's own script calls, against the names it declares.
  //
  // This is here because of how the page is tested: kbdmenu, urlkeys, dosui,
  // saveui and recui lift functions out of index.html and run them against
  // stubs they build themselves — so a function the page deletes but still
  // references is a function those tests *supply*, and every one of them goes
  // green while the real page throws on the way up and wires nothing. One
  // edit deleted closeSaveOpts, holdMachine and releaseMachine and the whole
  // suite passed; the page was dead at the Load button.
  //
  // Names only, and calls only: not a scope check and not a linter. What it
  // catches is the gap between a page that says a name and a page that has one.
  for (const page of ['index.html', 'edit-dos.html', 'edit-agc.html']) {
    const gone = undefinedCalls(scripts(page).html);
    console.log(page + ' : ' + (gone.length ? 'CALLS NOTHING DEFINES — ' + gone.join(' ')
                                            : 'every name it calls, it defines'));
    if (gone.length) bad = true;
  }
  process.exit(bad ? 1 : 0);
}

// The installable app: the manifest, the icons it names, and the worker's
// precache list. That list is a second copy of tools/modules.js, which is the
// thing check.js exists to stop — a module added to src/ and not to sw.js is a
// file the offline copy quietly lacks, and the page is blank a week later on
// somebody's phone with no network to explain it.
if (cmd === 'pwa') {
  const read = (f) => fs.readFileSync(path.join(H.ROOT, f), 'utf8');
  const here = (f) => fs.existsSync(path.join(H.ROOT, f));
  const say = (label, ok, note) => {
    console.log(label + ' : ' + (ok ? 'OK' : 'MISSING') + (note ? ' - ' + note : ''));
    return ok;
  };
  let bad = false;
  const need = (ok) => { if (!ok) bad = true; };

  // The manifest, and every icon it names. A manifest pointing at artwork that
  // is not there installs as a blank tile, which no browser calls an error.
  let man = null;
  try {
    man = JSON.parse(read('manifest.json'));
    console.log('manifest.json : ' + man.name + ' - ' + man.display + ' from ' + man.start_url);
  } catch (e) {
    console.log('manifest.json : UNREADABLE - ' + e.message);
    process.exit(1);
  }
  (man.icons || []).forEach((i) => need(say('  ' + i.src + ' (' + i.sizes + ' ' + (i.purpose || 'any') + ')', here(i.src))));

  // The worker's shell, against the module list. Same shape as `modules`: the
  // src/ entries have to be the list exactly, in load order, and the rest of
  // the shell has to be on disk.
  const sw = read('sw.js');
  const arr = /var SHELL = \[([^\]]*)\]/.exec(sw);
  if (!arr) { console.log('sw.js : no SHELL list'); process.exit(1); }
  const shell = arr[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  const mods = shell.filter((f) => f.indexOf('src/') === 0);
  const same = mods.length === H.MODULES.length && mods.every((v, i) => v === H.MODULES[i]);
  console.log('sw.js SHELL : ' + shell.length + ' files, ' + mods.length + ' of them modules');
  console.log(same ? 'OK - in step with modules.js' : 'MISMATCH - see `check.js modules`');
  if (!same) bad = true;
  const gone = shell.filter((f) => f !== './' && !here(f));
  gone.forEach((f) => console.log('  ' + f + ' : MISSING'));
  console.log('  ' + (shell.length - gone.length) + ' of ' + shell.length + ' present');
  if (gone.length) bad = true;
  // The pages themselves are the shell's reason for existing.
  ['index.html', 'edit-dos.html', 'edit-agc.html', 'agat.css', 'roms/roms.js'].forEach((f) => {
    need(say('sw.js precaches ' + f, shell.indexOf(f) >= 0));
  });

  // And what the page has to say for itself before any of the above is reached.
  const idx = read('index.html');
  need(say('index.html manifest link', /<link rel="manifest" href="manifest.json">/.test(idx)));
  need(say('index.html registers sw.js', /serviceWorker\.register\('sw\.js'\)/.test(idx)));
  need(say('index.html file handler', /launchQueue\.setConsumer/.test(idx)));
  for (const page of ['index.html', 'edit-dos.html', 'edit-agc.html']) {
    const html = read(page);
    need(say(page + ' icon links',
             /<link rel="icon"/.test(html) && /<link rel="apple-touch-icon"/.test(html)));
    need(say(page + ' theme-color', /<meta name="theme-color"/.test(html)));
  }

  // The types the manifest claims, against what the page says it takes. The
  // sniffer decides by size and not by extension, so this is about the OS's
  // file dialog and nothing deeper — but a format offered on the page and not
  // in the manifest is a file the installed copy refuses to be opened with.
  const claimed = [];
  (man.file_handlers || []).forEach((h) => {
    Object.keys(h.accept || {}).forEach((k) => h.accept[k].forEach((x) => claimed.push(x)));
  });
  ['.agc', '.dsk', '.aim', '.nib', '.fil'].forEach((x) => {
    need(say('handles ' + x, claimed.indexOf(x) >= 0));
  });

  process.exit(bad ? 1 : 0);
}

const ctx = H.loadModules();

// The commands that read a container are asynchronous, because reading one is:
// a payload may be gzipped. Each starts its own chain and then returns, rather
// than falling through to the boot at the bottom of the file.
if (cmd === 'sniff') {
  sniff().catch(die);
  return;
}

async function sniff() {
  for (const p of rest) {
    const s = await H.sniffFile(ctx, p);
    const size = fs.statSync(p).size;
    let extra = '';
    if (s.kind === 'fil') {
      extra = '  load=' + hex(s.loadAddr) + ' len=' + s.length +
              ' type=' + hex(s.fileType, 2) + ' "' + s.filName + '"';
    } else if (s.kind) {
      extra = '  model=' + (H.modelOf(s) || '-') + (s.writeProtect ? ' WP' : '');
    }
    // sniffFile unwraps a container to its first medium, so the line above
    // describes the image; this says which container it came out of.
    if (s.agc) {
      const c = s.agc;
      const key = (k) => {
        const v = c.keys[k], spec = v && typeof v === 'object' ? v : { code: v };
        return k + (spec.code ? '→' + spec.code : '') +
               (spec.hint ? ' (' + spec.hint + ')' : '');
      };
      extra += '\n         .agc "' + c.title + '"' +
               (c.author ? ' by ' + c.author : '') + (c.date ? ', ' + c.date : '') +
               '  Agat-' + (c.machine.model || '?') +
               (c.machine.ram ? ' ' + c.machine.ram + 'K' : '') +
               '  ' + c.media.length + ' media' +
               (c.url ? '\n         ' + c.url : '') +
               '\n         keys: ' + (Object.keys(c.keys).length
                 ? Object.keys(c.keys).map(key).join(', ') : 'none') +
               (Object.keys(c.controls).length
                 ? '\n         controls: ' + Object.keys(c.controls).map((g) =>
                     g + ' (' + Object.keys(c.controls[g]).length + ')').join(', ')
                 : '');
    }
    console.log((s.kind || 'unknown').padEnd(8) + ' ' +
                String(size).padStart(8) + '  ' + path.basename(p) + extra);
  }
  process.exit(0);
}

// The controls panel and the on-screen board, drawn in the terminal. The board
// is the winnowed one — the АГАТ board with everything the container did not
// name shrunk to a sliver — and between them they are the cheap way to see what
// a container will actually put in front of a player, without a browser. Neither
// touches any DOM until it is built, so a stub document is enough.
if (cmd === 'keys') {
  readContainers(rest).then(keysCmd).catch(die);
  return;
}

// Every .agc named on the command line, read before anything is drawn: drawing
// a board is synchronous and reading a container is not.
function readContainers(args) {
  const want = args.filter((a) => !/=/.test(a) && /\.agc$/i.test(a));
  return Promise.all(want.map(
    (a) => ctx.AGAT.agc.parse(fs.readFileSync(a), path.basename(a))
  )).then((cs) => new Map(want.map((a, i) => [a, cs[i]])));
}

function keysCmd(loaded) {
  const A = ctx.AGAT;
  const el = () => ({
    children: [], style: {}, className: '', textContent: '', title: '',
    // parentNode as well as children: a tap lands on the deepest element under
    // the finger and is walked back up to the thing that owns it.
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    parentNode: null,
    _l: [],
    addEventListener(t, f) { this._l.push([t, f]); },
    removeEventListener(t, f) { this._l = this._l.filter((x) => x[1] !== f); },
    fire(t, ev) { for (const [tt, f] of this._l) if (tt === t) f(ev); },
    set innerHTML(v) { this.children = []; },
    get innerHTML() { return ''; },
  });
  ctx.document = {
    createElement: el,
    // The card's prose is text nodes and links side by side, so a stub that
    // only makes elements cannot draw a container that wrote an address into
    // its `info`.
    createTextNode: (t) => Object.assign(el(), { textContent: t }),
    addEventListener() {}, removeEventListener() {},
  };

  // Either a container's keys and controls, or a map written on the command line
  // the way the container writes it: KeyW=^ names a remap, a bare Space declares
  // a key. Controls can only come from a file — they are grouped, and a group is
  // more than one argument's worth.
  const keys = {};
  let controls = null;
  const about = { title: '', author: '', date: '', url: '', info: '', hint: '' };
  for (const a of rest) {
    if (/=/.test(a)) { const [k, v] = a.split('='); keys[k] = v; continue; }
    if (!/\.agc$/i.test(a)) { keys[a] = null; continue; }
    const c = loaded.get(a);
    Object.assign(keys, c.keys);
    if (Object.keys(c.controls).length) Object.assign(controls = controls || {}, c.controls);
    // Several containers on one line are one panel and one card here, as their
    // keys are: the first file to name a thing is what the card says it is, and
    // the hints run together the way the key sets do.
    for (const f of ['title', 'author', 'date', 'url', 'info']) {
      about[f] = about[f] || c[f];
    }
    if (c.hint) about.hint = about.hint ? about.hint + ' ' + c.hint : c.hint;
    console.log(c.title + (c.author ? ' — ' + c.author : ''));
  }
  const set = A.keyboard.setRemap(Object.keys(keys).length ? keys : null);
  const ctl = A.keyboard.setControls(controls);
  console.log('keys: ' + set.ok + ', ' + set.remapped + ' remapped' +
              (set.bad.length ? ', ignored ' + set.bad.join(', ') : ''));
  console.log('controls: ' + ctl.rows + ' in ' + ctl.groups + ' group(s)' +
              (ctl.bad.length ? ', ignored ' + ctl.bad.join(', ') : ''));

  // The panel as the page draws it, walked back out of the stub nodes: a group
  // is its name and then a line per row, and a line is the codes and the label.
  const panel = new A.ControlPanel(el(), {});
  const group = flags.group === true ? '' : (flags.group || '');
  for (const g of panel.groups) {
    console.log('  ' + g.name + (g.name === group ? '  ←' : ''));
    for (const line of g.el.children.slice(1)) {
      const [code, what] = line.children;
      console.log('    ' + code.textContent.padEnd(14) + (what ? what.textContent : ''));
    }
  }
  // And the card below the panel: what the container says it is, ending in the
  // hint, which is the other half of what a player is shown. Read back off the
  // built nodes rather than off the fields above, so this says what the page
  // draws. A row is its own children: the author-date-url line is spaced the
  // way the flex line spaces it, and the prose runs together, a link in a
  // sentence being part of the sentence.
  const card = el();
  A.drawInfo(card, about);
  for (const kid of card.children) {
    console.log('  ' + (kid.children.length
      ? kid.children.map((k) => k.textContent)
                    .join(kid.className === 'info-who' ? ' ' : '')
      : kid.textContent));
  }

  const app = { machine: { kbdLatch: 0, cyrillic: !!flags.rus }, reset() {} };
  const view = new A.KeyView(el(), app, {
    view: flags.view === 'agat' ? 'agat' : 'used' + (group ? ':' + group : ''),
    rus: !!flags.rus,
  });
  // Read back off the caps rather than off the table they were built from, so
  // this shows what the page draws: the winnowed board puts the legend the
  // program reads on top, which is not always the order the machine prints.
  // A named legend gets a star, the terminal's version of the underline. It is
  // per half, not per cap — `K` and `К` are two controls on one key, and a cap
  // kept only as a stand-in has named neither of its legends.
  const half = (sp) => sp.textContent + (/\bnamed\b/.test(sp.className) ? '*' : '');
  const capText = (c) => c.gone ? '·'
    : '[' + half(c.top) + (c.bot.textContent ? '/' + half(c.bot) : '') + ']';
  // Measured as the drawing goes, off the widths on the nodes rather than off
  // the table they came from — the two gaps are the stylesheet's, .kb-row's
  // between caps and .kb-board's between blocks. The board is a flex row of
  // blocks and wraps when they do not fit the width it sized itself to, and a
  // wrapped block — the arrows under ПРОБЕЛ rather than beside it — looks
  // exactly like this drawing.
  const em = (v) => parseFloat(v) || 0;
  const lines = [];
  let wide = 0, blocks = 0;
  for (const b of view.blocks) {
    if (b.el.style.display === 'none') { lines.push(['  (block winnowed away)', '']); continue; }
    let most = 0;
    for (const r of b.rows) {
      if (r.el.style.display === 'none') continue;
      const pad = ' '.repeat(Math.round(em(r.el.style.marginLeft)));
      let w = em(r.el.style.marginLeft);
      for (const c of r.caps) w += em(c.el.style.width) + em(c.el.style.marginLeft);
      w += 0.18 * (r.caps.length - 1);
      // The row's own width beside it: a cap that grows is drawn no differently
      // from one that does not, and this is where ПРОБЕЛ filling its block
      // shows — its row measures what the widest row in the block measures.
      lines.push(['  ' + pad + r.caps.map(capText).join(' '), w.toFixed(2) + 'em']);
      most = Math.max(most, w);
    }
    wide += most + (blocks++ ? 1.4 : 0);
  }
  const col = Math.max(...lines.map(([l]) => l.length)) + 3;
  for (const [l, w] of lines) console.log(w ? l.padEnd(col) + w : l);
  const div = /\/ ([\d.]+)\)/.exec(view.board.style.fontSize || '');
  console.log('  board: ' + view.board.style.fontSize +
              (div ? '  ' + wide.toFixed(2) + 'em laid out, ' +
                     (wide <= +div[1] ? 'fits' : 'OVERFLOWS — the blocks wrap')
                   : ''));

  // Then build every other board over the same container. Only the winnowed one
  // is drawn above, and a field that exists there and nowhere else — plan() sets
  // one — is a page that comes up blank on the board it opens with. Cheap to
  // rule out here, and there is nothing else that would.
  for (const v of ['agat', 'pc', 'used']) {
    new A.KeyView(el(), app, { view: v, rus: !!flags.rus });
  }
  console.log('  every board builds');
  process.exit(0);
}

// The keyboard menu's own logic, lifted out of index.html and run against a stub
// <select>. Everything else in src/ is testable because it is in src/; this is
// the one piece of behavior that lives in the page, and its hard cases are all
// about load order — a bookmarked control group whose container is still on the
// wire, a second container that takes that group away — which is exactly what a
// browser makes tedious to reach and easy to get wrong. The functions are found
// by name and fail loudly if they are renamed.
if (cmd === 'kbdmenu') {
  // The two containers this drives, read up front for the same reason the
  // `keys` command reads its own: the menu's logic is synchronous.
  readContainers(['rise-out.agc', 'snake.agc'].map(
    (f) => path.join(H.ROOT, 'examples', f))).then(kbdmenuCmd).catch(die);
  return;
}

function kbdmenuCmd(loaded) {
  const A = ctx.AGAT;
  const page = fs.readFileSync(path.join(H.ROOT, 'index.html'), 'utf8');
  const grab = (name) => {
    const at = page.indexOf('function ' + name + '(');
    if (at < 0) throw new Error('index.html has no function ' + name);
    let depth = 0;
    for (let j = page.indexOf('{', at); j < page.length; j++) {
      if (page[j] === '{') depth++;
      else if (page[j] === '}' && --depth === 0) return page.slice(at, j + 1);
    }
    throw new Error(name + ' does not close');
  };

  // An <option>/<optgroup> pair and a <select> that answers `options` and `value`
  // the way one does: assigning a value no option carries leaves the select
  // showing nothing, and so does removing the option that was selected.
  const opt = (tag) => ({ tag, value: '', textContent: '', label: '', children: [],
                          appendChild(c) { this.children.push(c); return c; } });
  class Select {
    constructor() { this.kids = []; this._value = ''; this.disabled = false; }
    get options() {
      const out = [];
      for (const k of this.kids) k.tag === 'optgroup' ? out.push(...k.children) : out.push(k);
      return out;
    }
    get value() {
      return this.options.some((o) => o.value === this._value) ? this._value : '';
    }
    set value(v) { this._value = String(v); }
    appendChild(c) { this.kids.push(c); return c; }
    removeChild(c) { this.kids = this.kids.filter((x) => x !== c); }
    querySelector() { return this.options.find((o) => o.value === 'used'); }
  }
  const el = () => ({
    children: [], style: {}, className: '', textContent: '', title: '',
    // parentNode as well as children: a tap lands on the deepest element under
    // the finger and is walked back up to the thing that owns it.
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    parentNode: null,
    _l: [],
    addEventListener(t, f) { this._l.push([t, f]); },
    removeEventListener(t, f) { this._l = this._l.filter((x) => x[1] !== f); },
    fire(t, ev) { for (const [tt, f] of this._l) if (tt === t) f(ev); },
    set innerHTML(v) { this.children = []; },
    get innerHTML() { return ''; },
  });
  ctx.document = global.document = {
    createElement: (t) => (t === 'option' || t === 'optgroup' ? opt(t) : el()),
    addEventListener() {}, removeEventListener() {},
  };
  global.AGAT = A;

  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };

  // The page's variables, and the two things syncKbd calls that are not its own.
  let kbdSel, usedOpt, usedBox, wantKbd, panel, kbdChosen, handheld, controlsEl;
  let applied = [], saved = 0;
  function applyKbd() {
    applied.push(kbdSel.value);
    if (panel) panel.mark(groupOf(kbdSel.value));
  }
  function saveUrl() { saved++; }
  eval(grab('pick'));
  eval(grab('groupOf'));
  eval(grab('pickGroup'));
  eval(grab('buildKbdOptions'));
  eval(grab('syncKbd'));
  eval(grab('hasKbdOption'));
  eval(grab('demoKbd'));
  eval(grab('openDemoKbd'));

  // The page as it opens: the four static options, and the address read before
  // any container is.
  const reset = (urlKbd) => {
    kbdSel = new Select();
    for (const [v, t] of [['', 'Keyboard off'], ['agat', 'АГАТ keyboard'],
                          ['pc', 'PC keyboard'], ['used', 'All mapped']]) {
      const o = opt('option'); o.value = v; o.textContent = t; kbdSel.appendChild(o);
    }
    usedOpt = kbdSel.querySelector();
    usedBox = null; panel = null; controlsEl = el();
    applied = []; saved = 0; handheld = false;
    kbdChosen = !!urlKbd;
    wantKbd = pick(kbdSel, urlKbd) ? '' : (urlKbd || '');
  };
  const load = (f) => {
    const c = loaded.get(path.join(H.ROOT, 'examples', f));
    A.keyboard.setRemap(c.keys);
    A.keyboard.setControls(c.controls);
  };
  const unload = () => {
    A.keyboard.setRemap(null); A.keyboard.setControls(null);
  };
  const menu = () => kbdSel.options.map((o) => o.value);
  const marks = () => panel.groups.map((g) => g.el.className);

  // A bookmarked group, and the container it belongs to still on its way.
  reset('used:Cheats');
  syncKbd(false);
  eq('the group survives a sync before its container',
     [kbdSel.value, wantKbd], ['', 'used:Cheats']);
  load('rise-out.agc');
  syncKbd(true);
  eq('and is applied once the container brings the option', kbdSel.value, 'used:Cheats');
  eq('which opens the board', applied, ['used:Cheats']);
  eq('the panel marks the group the board is cut to', marks(),
     ['ctl-group', 'ctl-group on', 'ctl-group']);

  // A second container, whose groups are not the first one's.
  load('snake.agc');
  applied = [];
  syncKbd(true);
  eq('a group that is gone falls back to the whole container', kbdSel.value, 'used');
  eq("the menu is the new container's", menu(), ['', 'agat', 'pc', 'used', 'used:Игра']);
  eq('and the board is rebuilt rather than shut', applied, ['used']);

  // A container with keys and no controls: the board it always had.
  unload();
  A.keyboard.setRemap({ Space: null });
  applied = [];
  syncKbd(true);
  eq('no controls, no group entries', menu(), ['', 'agat', 'pc', 'used']);
  eq('and the whole-set option says so', usedOpt.textContent, 'All mapped');
  eq('a board on `used` stays there', [kbdSel.value, applied], ['used', []]);

  // Nothing named at all.
  unload();
  applied = [];
  syncKbd(true);
  eq("a board with nothing to winnow by goes back to the machine's own",
     [kbdSel.value, applied, menu()], ['agat', ['agat'], ['', 'agat', 'pc']]);
  eq('and the panel is empty', panel.groups.length, 0);

  // The whole-set entry itself, bookmarked, with its container still on the
  // wire. The entry is in the static markup, so the address finds it and spends
  // `wantKbd` on it before anything is loaded — and then the sync takes the
  // entry back out, because nothing has named a key yet. It has to survive that
  // the way a group does.
  reset('used');
  eq('the address finds the entry the markup ships with', kbdSel.value, 'used');
  syncKbd(false);
  // The board shuts while it waits, rather than standing there winnowed by a
  // container that has not arrived — which is a board of nothing.
  eq('a sync before the container takes it out of the menu and holds the board',
     [menu(), wantKbd, applied], [['', 'agat', 'pc'], 'used', ['']]);
  load('rise-out.agc');
  syncKbd(true);
  eq('and the container puts both back',
     [kbdSel.value, wantKbd, applied], ['used', '', ['', 'used']]);

  // The panel is the groups and nothing else — the container's hint is drawn on
  // the info card below it, which tools/vectors.js checks.
  reset('');
  load('rise-out.agc');
  syncKbd(true);
  eq('every child of the panel is a group a tap can pick',
     [panel.groups.length, panel.el.children.filter((k) => !k.__group).length], [3, 0]);

  // The handheld default is the whole container, never one of its groups.
  reset('');
  handheld = true;
  load('rise-out.agc');
  syncKbd(true);
  eq('a handheld opens on the whole container', [kbdSel.value, applied], ['used', ['used']]);
  eq('with every group on the panel and none marked', marks(),
     ['ctl-group', 'ctl-group', 'ctl-group']);

  // A group nobody has — a typo, or a group renamed since the bookmark.
  reset('used:Nope');
  load('rise-out.agc');
  syncKbd(true);
  eq('an address naming a group nobody has still gets the controls board',
     [kbdSel.value, wantKbd, applied], ['used', '', ['used']]);

  unload();
  reset('used:Nope');
  syncKbd(true);
  eq('and with nothing loaded at all, nothing is opened',
     [kbdSel.value, wantKbd, applied], ['', '', []]);

  // Tapping a group on the panel. It goes through the menu rather than around
  // it, so the two cannot disagree and the address follows a finger as well as
  // it follows the <select>.
  unload();
  reset('');
  load('rise-out.agc');
  syncKbd(true);
  applied = []; saved = 0;
  eq('the board is shut to begin with', kbdSel.value, '');

  panel.el.fire('click', { target: panel.groups[1].el.children[1] });
  eq('a tap on a group opens the board at it',
     [kbdSel.value, applied, saved], ['used:Cheats', ['used:Cheats'], 1]);
  eq('and the panel marks it', marks(), ['ctl-group', 'ctl-group on', 'ctl-group']);

  panel.el.fire('click', { target: panel.groups[1].el });
  eq('a tap on the live group goes back to all of them',
     [kbdSel.value, applied.length], ['used', 2]);
  eq('and the panel marks none', marks(),
     ['ctl-group', 'ctl-group', 'ctl-group']);

  applied = [];
  panel.el.fire('click', { target: panel.el });
  eq('a tap between the groups does nothing', [kbdSel.value, applied], ['used', []]);

  // The panel is rebuilt on every load, and its listener lives on an element
  // that is not. One tap must stay one tap.
  for (let i = 0; i < 5; i++) syncKbd(true);
  applied = [];
  panel.el.fire('click', { target: panel.groups[0].el });
  eq('a tap after five reloads still fires once', applied, ['used:Play']);

  // The board a container that plays itself opens on, which is picked from the
  // keys the take presses rather than from anything the file says.
  const take = (...codes) => ({ events: codes.map((c) => [0, 'k', c]) });
  unload();
  reset('');
  load('rise-out.agc');
  syncKbd(true);
  applied = []; saved = 0;
  eq('arrows and Space are the game being played',
     demoKbd(take(0x99, 0x9a, 0x88, 0x95, 0x20)), 'used:Play');
  eq('and a take that presses РЕД is the menu', demoKbd(take(0x99, 0x9b)), 'used:Menu');
  eq('a key no group accounts for is the whole container',
     demoKbd(take(0x99, 0x41)), 'used');
  eq('and so is a take that presses nothing at all',
     demoKbd({ events: [[0, 'm', 1, 0]] }), 'used');

  const long = { events: [] };
  for (let i = 0; i < 100; i++) long.events.push([0, 'k', 0x99]);
  long.events.push([0, 'k', 0x41]);
  eq('only the first hundred events are read', demoKbd(long), 'used:Play');

  openDemoKbd(take(0x99, 0x9b));
  eq('a demo opens the board its take is on, and the address follows',
     [kbdSel.value, applied, saved], ['used:Menu', ['used:Menu'], 1]);
  eq('and the panel marks the group', marks(),
     ['ctl-group', 'ctl-group', 'ctl-group on']);

  applied = [];
  openDemoKbd(take(0x99, 0x9b));
  eq('a second demo on the board it already wants leaves it alone', applied, []);

  reset('pc');
  syncKbd(true);
  applied = [];
  openDemoKbd(take(0x99, 0x9b));
  eq('a board the address names stands over the demo',
     [kbdSel.value, applied], ['pc', []]);

  unload();
  A.keyboard.setRemap({ Space: null });
  reset('');
  syncKbd(true);
  applied = [];
  openDemoKbd(take(0x20));
  eq("a demo with no controls to cut by opens the machine's own board",
     [kbdSel.value, applied], ['agat', ['agat']]);

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

// The container editor, driven without a document at all. `edit-agc.html` keeps
// everything it decides in four functions that touch nothing but their
// arguments — what a bare image becomes, what the slot rows and the key rows
// mean, and where a moved medium lands — so they are lifted out of the page by
// name and called here directly.
//
// That is the difference between this and `dosui`: there is no stub scope for a
// control added to the page to fall out of, so this fails rather than crashes.
// What it catches is the gap between what the page writes and what src/agc.js
// reads back — a slot map the reader drops, a key shape it does not know, a
// field lost on the way through a save.
if (cmd === 'agcui') {
  agcuiCmd().catch(die);
  return;
}

async function agcuiCmd() {
  const A = ctx.AGAT;
  const page = fs.readFileSync(path.join(H.ROOT, 'edit-agc.html'), 'utf8');

  // The named function out of the page, source and all. Same lift `kbdmenu`
  // makes: the page is the thing under test, so its code is read rather than
  // copied.
  const grab = (name) => {
    const at = page.indexOf('function ' + name + '(');
    if (at < 0) throw new Error('edit-agc.html has no function ' + name);
    let depth = 0;
    for (let j = page.indexOf('{', at); j < page.length; j++) {
      if (page[j] === '{') depth++;
      else if (page[j] === '}' && --depth === 0) return page.slice(at, j + 1);
    }
    throw new Error(name + ' does not close');
  };

  const WANT = ['blankDoc', 'newMedium', 'slotOverrides', 'keyMap', 'move',
                'codeOf', 'hintOf', 'keyRowsFrom',
                'has', 'labelOf', 'normCodes', 'controlMap', 'ctlGroupsFrom'];
  const lifted = new Function('A', WANT.map(grab).join('\n') +
                              '\nreturn {' + WANT.join(', ') + '};')(A);
  const { blankDoc, slotOverrides, keyMap, move, keyRowsFrom,
          normCodes, controlMap, ctlGroupsFrom } = lifted;

  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };
  const throws = (what, fn) => {
    try { fn(); } catch (e) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  it did not throw');
  };

  // A container written the way the page writes one, and read back the way
  // everything else reads one. This is the assertion that matters: the page's
  // output has to survive src/agc.js's own reader.
  const roundTrip = async (d) => {
    const text = A.agc.reorder(await A.agc.build(A.agc.respec(d)), d.order);
    return { text, back: await A.agc.parse(Buffer.from(text, 'utf8'), 'out.agc') };
  };

  // ---- a bare image, opened -------------------------------------------------
  {
    const bytes = new ctx.Uint8Array(143360);
    bytes[0] = 0xa9;
    const d = blankDoc('game.dsk', bytes);
    eq('a dropped image is one medium', d.media.length, 1);
    eq('and is carried under its own name', d.media[0].name, 'game.dsk');
    eq('with nothing patched over it', d.media[0].patches.length, 0);
    eq('and no field order to keep', d.order, []);

    const { back } = await roundTrip(d);
    eq('a made container names a machine', [back.machine.model, back.machine.ram],
       [7, 64]);
    eq('and carries the image byte for byte',
       Buffer.compare(Buffer.from(back.media[0].payload), Buffer.from(bytes)), 0);
  }

  // The Agat-9's own size, which `build` used to write as the Agat-7's.
  {
    const d = blankDoc('game.dsk', new ctx.Uint8Array(143360));
    d.machine.model = 9;
    const { back } = await roundTrip(d);
    eq('an Agat-9 that names no size keeps 128K', back.machine.ram, 128);
  }

  // ---- the slot rows --------------------------------------------------------
  {
    const rows = [];
    for (let n = 0; n <= 7; n++) rows.push({ slot: n, card: '', ram: '', drives: false });
    eq('a stock machine says nothing about its slots', slotOverrides(rows), null);

    rows[6] = { slot: 6, card: 'fdd840', ram: '', drives: true };
    rows[2] = { slot: 2, card: 'none', ram: '', drives: false };
    rows[4] = { slot: 4, card: 'xram', ram: '64', drives: false };
    rows[5] = { slot: 5, card: 'printer-sm6337', ram: '', drives: false, paper: 'A3' };
    const SLOTS = { 2: null, 4: { card: 'xram', ram: 64 }, 5: { card: 'printer-sm6337', ram: 0, paper: 'A3' },
                    6: { card: 'fdd840', ram: 0, drives: 2 } };
    eq('a card, a size, a second drive, a printer\'s paper and an empty slot',
       slotOverrides(rows), SLOTS);

    // What the page writes has to be what the reader keeps: `parseSlots` drops
    // an entry it does not understand, and it does so silently.
    const d = blankDoc('game.dsk', new ctx.Uint8Array(143360));
    d.machine.slots = slotOverrides(rows);
    const { back } = await roundTrip(d);
    eq('and the reader keeps every one of them', back.machine.slots, SLOTS);

    // The controller moved to slot 6 is the machine's only one, which is the
    // rule `resolveSlots` carries and the panel prints against.
    const fitted = A.Machine.resolveSlots(7, A.agc.scaleSlots(back.machine.slots));
    eq('a card named in a slot is that card moved, not a second one',
       Object.keys(fitted).sort(), ['3', '4', '5', '6']);
  }

  // ---- the key rows ---------------------------------------------------------
  {
    eq('the three shapes a key is written in',
       keyMap([{ key: 'KeyW', code: '^', hint: '' },
               { key: 'KeyA', code: '$5E', hint: 'Shoot right' },
               { key: 'Space', code: '', hint: 'Jump' }]),
       { KeyW: '^', KeyA: { code: '$5E', hint: 'Shoot right' }, Space: { hint: 'Jump' } });
    eq('a row nobody has named yet is not a key',
       keyMap([{ key: '', code: '^', hint: 'x' }]), {});
    throws('a code that names nothing stops the save',
           () => keyMap([{ key: 'KeyW', code: '$ZZ', hint: '' }]));

    const d = blankDoc('game.dsk', new ctx.Uint8Array(143360));
    d.keys = keyMap([{ key: 'KeyW', code: '^', hint: 'Shoot right' }]);
    const { back } = await roundTrip(d);
    eq('and a key survives the file', back.keys,
       { KeyW: { code: '^', hint: 'Shoot right' } });

    // The format spells the same key more than one way, and a save must not
    // pick its own favourite: `{}` and `null` are both a bare declaration,
    // `"^"` and `{"code":"^"}` both a remap. A row nobody changed goes back
    // exactly as the file wrote it, or opening a container and saving it
    // rewrites lines nobody touched.
    const had = { ArrowUp: {}, Space: null, KeyW: { code: '^' }, KeyA: '←',
                  KeyQ: { code: 'Up', hint: 'Climb' } };
    eq('every spelling comes back as the file wrote it',
       keyMap(keyRowsFrom(had)), had);

    // Changed, though, and it is written the way this page writes one.
    const edited = keyRowsFrom(had);
    edited[0].hint = 'Jump';
    eq('a row that was edited is written afresh',
       keyMap(edited).ArrowUp, { hint: 'Jump' });
    eq('and renaming a key is a new key, not the old spelling',
       keyMap([Object.assign({}, keyRowsFrom(had)[1], { key: 'Enter' })]),
       { Enter: null });
  }

  // ---- the control groups ---------------------------------------------------
  //
  // Both levels of `controls` are ordered — the card prints the groups in file
  // order and the rows under them in theirs — and both are edited by name, so
  // what this has to hold is the order against the renaming.
  {
    const g = (name, rows) => ({ name, rows: rows.map(([c, l]) => ({ codes: c, label: l })) });

    eq('a group, its rows, and a row with nothing to add',
       controlMap([g('Play', [['Up Down Left Right', 'Движение'],
                              ['^', 'Выстрел вправо'],
                              ['Space', '']])]),
       { Play: { 'Up Down Left Right': 'Движение', '^': 'Выстрел вправо',
                 Space: true } });
    eq('a group nobody has named yet is not a group',
       controlMap([g('', [['^', 'x']])]), {});
    eq('and neither is one whose rows say nothing',
       controlMap([g('Play', [['', 'x']])]), {});
    throws('a code that names nothing stops the save',
           () => controlMap([g('Play', [['$ZZ', 'x']])]));
    throws('and so does a row named twice, which JSON would swallow',
           () => controlMap([g('Play', [['^', 'a'], ['^', 'b']])]));
    throws('and a group named twice, which would swallow the first',
           () => controlMap([g('Play', [['^', 'a']]), g('Play', [['Q', 'b']])]));

    // JSON iterates integer-like keys first whatever the file says, so a bare
    // digit is written as its code and a group that cannot be is refused.
    eq('a digit is written as the code it is', normCodes('1 2'), '$31 $32');
    eq('and only a digit — every other spelling is left as it was written',
       normCodes('Up ^ $6B К'), 'Up ^ $6B К');
    eq('so a row named with one keeps its place',
       Object.keys(controlMap([g('Cheats', [['A', 'x'], ['1', 'y']])]).Cheats),
       ['A', '$31']);
    throws('a group named with a digit is refused, having no code to become',
           () => controlMap([g('1', [['^', 'x']])]));

    // The same rule the keys panel keeps: a row nobody touched is written back
    // in the file's own spelling, or opening a container and saving it rewrites
    // lines nobody changed.
    const had = { Play: { 'Up Down': 'Движение', Space: true, Q: '' },
                  Cheats: { K: 'Самоубийство' } };
    eq('every spelling comes back as the file wrote it',
       controlMap(ctlGroupsFrom(had)), had);

    const edited = ctlGroupsFrom(had);
    edited[0].rows[1].label = 'Стоп';
    eq('a row that was edited is written afresh',
       controlMap(edited).Play.Space, 'Стоп');

    const renamed = ctlGroupsFrom(had);
    renamed[0].name = 'Игра';
    eq('and renaming a group is a new group, not the old spelling',
       Object.keys(controlMap(renamed)), ['Игра', 'Cheats']);

    const d = blankDoc('game.dsk', new ctx.Uint8Array(143360));
    d.controls = controlMap(ctlGroupsFrom(had));
    const { back } = await roundTrip(d);
    eq('and the block survives the file, both orders intact',
       [Object.keys(back.controls), Object.keys(back.controls.Play)],
       [['Play', 'Cheats'], ['Up Down', 'Space', 'Q']]);
    eq('with the emulator making the same of it as the file did',
       A.keyboard.setControls(back.controls).rows, 4);
  }

  // ---- the media list -------------------------------------------------------
  {
    const l = ['a', 'b', 'c'];
    eq('a medium moves up', move(l, 2, 1), ['a', 'c', 'b']);
    eq('and down', move(l, 0, 2), ['b', 'c', 'a']);
    eq('past the front it stops', move(l, 0, -1), ['a', 'b', 'c']);
    eq('past the end it stops', move(l, 2, 3), ['a', 'b', 'c']);
    eq('and the list it was given is left alone', l, ['a', 'b', 'c']);
  }

  // ---- a real container, edited ---------------------------------------------
  //
  // The whole point of the page: open one, change one field, save it. What has
  // to come back is that field changed and nothing else touched — the media
  // byte for byte, the patches with their notes, and the fields in the order
  // the file had them.
  {
    const src = path.join(H.ROOT, 'examples', 'rise-out.agc');
    const raw = fs.readFileSync(src);
    const d = await A.agc.parse(new ctx.Uint8Array(raw), 'rise-out.agc');
    const was = JSON.parse(raw.toString('utf8'));

    d.title = 'ПУТЬ К ВЕРШИНЕ';
    const { text, back } = await roundTrip(d);

    eq('the field that was edited', back.title, 'ПУТЬ К ВЕРШИНЕ');
    eq('the author is where it was', back.author, d.author);
    eq('the machine is where it was',
       [back.machine.model, back.machine.ram, back.machine.slots],
       [d.machine.model, d.machine.ram, d.machine.slots]);
    eq('the controls are carried through', back.controls, d.controls);
    eq('the media are still there', back.media.length, d.media.length);
    eq('and the payload is byte for byte',
       Buffer.compare(Buffer.from(back.media[0].bytes),
                      Buffer.from(d.media[0].bytes)), 0);
    eq('where each one goes is kept',
       back.media.map((m) => [m.name, m.mount, m.writable]),
       d.media.map((m) => [m.name, m.mount, m.writable]));
    eq('and the fields are in the order the file had them',
       Object.keys(JSON.parse(text)), Object.keys(was));
  }

  // A container whose fields are in somebody's own order, which a save has to
  // leave alone — `reorder` is the only thing standing between an edited field
  // and a diff nobody can read.
  {
    const d = blankDoc('game.dsk', new ctx.Uint8Array(143360));
    d.title = 'X';
    d.author = 'Y';
    d.order = ['agc', 'media', 'author', 'machine', 'title'];
    const { text } = await roundTrip(d);
    eq('a hand-arranged container keeps its arrangement',
       Object.keys(JSON.parse(text)), ['agc', 'media', 'author', 'machine', 'title']);
  }

  // ---- and the page itself, run -------------------------------------------
  //
  // The four functions above are what the page decides; this is the page. It is
  // the whole inline script, run against a stub document — because a page that
  // decides correctly and throws while drawing is still a blank screen, and
  // nothing above would have noticed.
  //
  // What it drives is one round of the actual work: open a container, change a
  // field, save it, and read back what the Save button produced.
  {
    const js = page.slice(page.lastIndexOf('<script>') + 8, page.lastIndexOf('</script>'));

    const el = (tag) => ({
      tag, children: [], _l: [], parentNode: null,
      className: '', title: '', type: '', value: '', placeholder: '',
      checked: false, hidden: false, disabled: false, href: '', download: '',
      files: [], _text: '', attrs: {},
      // textContent replaces everything in the element, which is how each
      // panel empties itself before redrawing. A stub that only kept the
      // string would grow a second copy of the media list every draw.
      set textContent(v) { this.children = []; this._text = String(v); },
      get textContent() { return this._text; },
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; },
      addEventListener(t, f) { this._l.push([t, f]); },
      fire(t, ev) { for (const [tt, f] of this._l) if (tt === t) f(ev || {}); },
      click() { this.fire('click', {}); },
    });

    const byId = {};
    for (const id of ['status', 'save', 'saveas', 'empty', 'work', 'topbar',
                      'program', 'machine', 'keys', 'controls', 'media',
                      'file', 'openlab']) {
      byId[id] = el('div');
    }
    // The page's own document-level listeners, kept so a drop can be fired at
    // it: dropping is the one gesture that decides between opening and adding.
    const docL = [];
    const doc = {
      addEventListener(t, f) { docL.push([t, f]); },
      fire(t, ev) { for (const [tt, f] of docL) if (tt === t) f(ev); },
      getElementById: (id) => {
        // The page asking for an element this stub does not have is the bug
        // this is here to catch, so it says so rather than handing back null.
        if (!byId[id]) throw new Error('the page wants #' + id + ', which the page does not have');
        return byId[id];
      },
      createElement: el,
    };
    let saved = null;
    // The same stub to the src/ modules the page calls into: the top row is
    // drawn by src/topbar.js, which reaches for `document` in its own scope
    // and not through the page's.
    ctx.document = doc;
    const win = { addEventListener() {}, confirm: () => true };
    const url = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };

    // No picker and no origin: the file:// path, which is the one that saves by
    // download and therefore the one whose output can be read back here.
    new Function('document', 'window', 'location', 'Blob', 'URL', 'setTimeout',
                 'AGAT', 'Uint8Array', js)(
      doc, win, { protocol: 'file:' },
      class extends Blob { constructor(p, o) { super(p, o); saved = this; } },
      url, () => {}, A, ctx.Uint8Array);

    // Everything under the panels, flattened: the page nests rows inside
    // panels, and a driver has no business knowing how deep.
    const all = (e, out = []) => {
      out.push(e);
      for (const c of e.children) all(c, out);
      return out;
    };
    const inputs = (panel, type) =>
      all(byId[panel]).filter((e) => e.tag === 'input' && e.type === type);

    const raw = fs.readFileSync(path.join(H.ROOT, 'examples', 'rise-out.agc'));
    const file = { name: 'rise-out.agc', arrayBuffer: async () => raw };

    // Reading a container is a promise chain with a gzip stream in it, so the
    // page is waited on rather than ticked: `until` gives up loudly, because a
    // page that never finishes opening should not read as a page that opened
    // and drew nothing.
    const until = async (what, done) => {
      for (let i = 0; i < 200; i++) {
        if (done()) return;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error(what + ' — the page never got there. Status: ' +
                      byId.status.textContent);
    };

    byId.file.files = [file];
    byId.file.fire('change', { target: byId.file });
    await until('opening rise-out.agc', () => !byId.empty.hidden === false);

    eq('opening a container puts the panels up',
       [byId.work.hidden, byId.empty.hidden], [false, true]);
    eq('and there is nothing wrong to report', /err/.test(byId.status.className), false);
    eq('the program panel drew its fields', inputs('program', 'text').length >= 4, true);
    eq('the machine panel drew a row for every slot',
       all(byId.machine).filter((e) => e.tag === 'select').length, 12);
    eq('the media panel drew the medium', inputs('media', 'text').length, 1);
    eq('and Save is not offered until something changes', byId.save.disabled, true);

    // A field edited the way a person edits one.
    const title = inputs('program', 'text')[0];
    title.value = 'ПУТЬ К ВЕРШИНЕ';
    title.fire('input', {});
    eq('editing a field lights Save', byId.save.disabled, false);

    byId.save.click();
    await until('saving', () => /^saved /.test(byId.status.textContent));
    eq('and saving says so', /^saved /.test(byId.status.textContent), true);

    const text = await saved.text();
    const out = JSON.parse(text);
    const was = JSON.parse(raw.toString('utf8'));
    eq('what the Save button wrote carries the edit', out.title, 'ПУТЬ К ВЕРШИНЕ');
    eq('and everything else the file said', out.machine, was.machine);
    eq('in the order the file had its fields', Object.keys(out), Object.keys(was));

    // The media are compared decoded, not as they are written: gzip is free to
    // pack the same bytes differently, and what has to survive a save is the
    // disk rather than the spelling of it.
    const from = await A.agc.parse(new ctx.Uint8Array(raw), 'rise-out.agc');
    const now = await A.agc.parse(Buffer.from(text, 'utf8'), 'saved.agc');
    eq('and its media, byte for byte',
       now.media.map((m, i) => Buffer.compare(Buffer.from(m.payload),
                                              Buffer.from(from.media[i].payload))),
       from.media.map(() => 0));
    eq('with their names and their drives',
       now.media.map((m) => [m.name, m.mount, m.writable]),
       from.media.map((m) => [m.name, m.mount, m.writable]));

    // ---- the controls panel, drawn and edited -----------------------------
    //
    // A field per group and two per row, and an edit that has to come back as
    // that row changed and every other one spelled as the file spelled it.
    const ctl = inputs('controls', 'text');
    eq('the controls panel drew a field per group and two per row',
       ctl.length, 3 + 2 * 11);

    ctl[2].value = 'Ходьба';
    ctl[2].fire('input', {});
    eq('editing a control lights Save', byId.save.disabled, false);
    byId.save.click();
    // Save going back out is what says this save finished, rather than the
    // status line: the line already says the last one did.
    await until('saving the edited controls', () => byId.save.disabled);
    const edited = JSON.parse(await saved.text());
    eq('the row that was edited', edited.controls.Play['Up Down Left Right'], 'Ходьба');
    eq('and the groups and rows are where the file had them',
       [Object.keys(edited.controls), Object.keys(edited.controls.Cheats)],
       [['Play', 'Cheats', 'Menu'],
        ['K', '$75', '$64', '$6B']]);

    // ---- the two gestures, which are not the same gesture -----------------
    //
    // Open… opens whatever it is given; a drop decides. An image reaching the
    // button while a container is up must *replace* it, or the button lies.
    const disk = { name: 'side-b.dsk',
                   arrayBuffer: async () => Buffer.alloc(143360) };

    doc.fire('drop', { preventDefault() {}, dataTransfer: { files: [disk] } });
    await until('dropping an image on an open container',
                () => /added/.test(byId.status.textContent));
    eq('an image dropped on an open container is added to it',
       inputs('media', 'text').length, 2);

    byId.file.files = [disk];
    byId.file.fire('change', { target: byId.file });
    await until('opening an image', () => /^made a container/.test(byId.status.textContent));
    eq('but the same image through Open… opens as a container of its own',
       inputs('media', 'text').length, 1);

    // ---- the second drive on a cable --------------------------------------
    //
    // `in` is one string and two controls, and the select has no `fdd140:2`
    // option to show — so a medium on the second drive has to survive a save
    // that never touched it.
    const two = await A.agc.build({
      media: [{ name: 'a.dsk', bytes: new ctx.Uint8Array(143360), mount: 'fdd140:2' },
              { name: 'b.dsk', bytes: new ctx.Uint8Array(143360), mount: 'fdd840' }],
    });
    byId.file.files = [{ name: 'two.agc',
                         arrayBuffer: async () => Buffer.from(two, 'utf8') }];
    byId.file.fire('change', { target: byId.file });
    await until('opening two.agc', () => /two\.agc/.test(byId.status.textContent));

    const cables = all(byId.media).filter((e) => e.tag === 'select');
    eq('the select shows the cable, not the drive on it',
       cables.map((e) => e.value), ['fdd140', 'fdd840']);
    eq('and the drive on it is a tick, drawn only where there is a cable',
       all(byId.media).filter((e) => e.tag === 'input' && e.type === 'checkbox').length,
       4);

    // Saved without any of it being touched.
    all(byId.program).filter((e) => e.tag === 'input')[0].fire('input', {});
    byId.save.click();
    await until('saving two.agc', () => /^saved /.test(byId.status.textContent));
    const kept = await A.agc.parse(Buffer.from(await saved.text(), 'utf8'), 'two.agc');
    eq('a medium on the second drive keeps it across a save',
       kept.media.map((m) => m.mount), ['fdd140:2', 'fdd840']);
  }

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

// The file manager, driven against a stub document. `src/dosui.js` is shipping
// code with no pure half — every one of its operations is a click on something
// it drew — so the only way to test it at all is to draw it somewhere and click
// on it, and the only way to test it cheaply is here. What this catches is the
// gap between what the panel shows and what the disk holds: a delete that
// leaves the row, a rename that renames the wrong entry, an Add that puts the
// bytes down under the wrong type.
if (cmd === 'dosui') {
  dosuiCmd().catch(die);
  return;
}

async function dosuiCmd() {
  const A = ctx.AGAT;

  // ---- a document, to the extent one is needed ----------------------------
  const el = (tag) => ({
    tag, children: [], style: {}, className: '', title: '',
    hidden: false, disabled: false, value: '', checked: false, type: '',
    parentNode: null, _l: [], _text: '',
    // Assigning textContent replaces everything in the element, which is how
    // the panel empties its list before redrawing it. A stub that only kept
    // the string would grow a second copy of the catalog on every refresh.
    set textContent(v) { this.children = []; this._text = String(v); },
    get textContent() { return this._text; },
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    addEventListener(t, f) { this._l.push([t, f]); },
    removeEventListener(t, f) { this._l = this._l.filter((x) => x[1] !== f); },
    fire(t, ev) { for (const [tt, f] of this._l) if (tt === t) f(ev || {}); },
    focus() {}, select() {}, click() { this.fire('click'); },
  });
  const blobs = [];
  // A text node is an element with nothing but its text, which is all the
  // panel ever does with one.
  // The document itself listens too: the popup's Escape is on it, being the
  // one key that has to work wherever the focus is.
  const docL = [];
  ctx.document = {
    createElement: el,
    createTextNode: (t) => { const n = el('#text'); n.textContent = t; return n; },
    addEventListener(t, f) { docL.push([t, f]); },
    removeEventListener(t, f) {
      const i = docL.findIndex((x) => x[1] === f);
      if (i >= 0) docL.splice(i, 1);
    },
  };
  const press = (key) => { for (const [t, f] of docL.slice()) if (t === 'keydown') f({ key }); };
  ctx.Blob = class Blob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = (opts && opts.type) || '';
      this.size = parts.reduce((n, p) =>
        n + (typeof p === 'string' ? Buffer.byteLength(p) : p.length), 0);
    }
  };
  ctx.URL = {
    createObjectURL(b) { blobs.push(b); return 'blob:' + blobs.length; },
    revokeObjectURL() {},
  };
  let answer = true;                       // what confirm() says this time
  ctx.confirm = () => answer;

  // Everything drawn, so a row or a button can be found by what it says.
  const all = (n, out) => {
    out = out || [];
    out.push(n);
    (n.children || []).forEach((c) => all(c, out));
    return out;
  };
  const byClass = (root, c) =>
    all(root).filter((n) => String(n.className).split(' ').indexOf(c) >= 0);
  const face = (root, text) => {
    const b = all(root).find((n) => n.tag === 'button' && n.textContent === text);
    if (!b) throw new Error('no button says "' + text + '"');
    return b;
  };
  const cells = (row) => row.children.map((c) => c.textContent);
  const boxed = (root, word) => {
    const l = all(root).find((n) => n.tag === 'label' &&
      n.children.some((c) => c.textContent === ' ' + word));
    if (!l) throw new Error('no checkbox says "' + word + '"');
    return l;
  };
  const rows = (root) => byClass(root, 'dos-row').map((r) => cells(r).slice(0, 4).join(' '));
  const named = (root, name) => {
    const r = byClass(root, 'dos-row').find((x) => cells(x)[3] === name);
    if (!r) throw new Error('no row for "' + name + '" among ' + rows(root).join(' | '));
    return r;
  };

  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  // A File, to the extent the panel asks for one.
  const file = (name, bytes) => ({
    name,
    arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset,
                                                          bytes.byteOffset + bytes.length)),
  });

  const open = async (p) => {
    const s = await H.sniffFile(ctx, path.join(H.ROOT, p));
    const data = new ctx.Uint8Array(s.payload);
    const sec = new A.Sectors(s.kind, data, { prodos: s.prodos, name: s.name });
    return { s, data, sec, dos: new A.Dos33(sec) };
  };

  // ---- a disk, in a panel -------------------------------------------------
  const o = await open('examples/TESTCOM7_840.agc');
  const host = el('div');
  const said = [];
  const opened = [];
  let changes = 0;
  const ui = new A.DosUI(host, {
    onStatus: (m, bad) => said.push((bad ? '! ' : '') + m),
    onChange: () => { changes++; },
    onImage: (f) => { opened.push(f.name); },
  });

  // Before anything is mounted — which is when the first disk is dropped on a
  // page that opens files, and where `onImage` living on the mount rather than
  // on the panel used to answer "that is a disk image".
  const agc = new ctx.Uint8Array(
    fs.readFileSync(path.join(H.ROOT, 'examples/TESTOZU7_140.agc')));
  await ui.take([file('TESTOZU7_140.agc', agc)]);
  eq('a disk dropped on an empty panel is one to open', opened, ['TESTOZU7_140.agc']);
  await ui.take([file('x.fil', new ctx.Uint8Array(40 + 256))]);
  eq('and a file dropped on one has nowhere to go',
     said[said.length - 1], '! no disk open to put x.fil on');

  ui.mount(o.dos, { label: 'TestCom7_840.dsk', writable: true });

  eq('the catalog draws the columns DOS prints', rows(host),
     [' A 041 TEST', ' B 011 TEST.DATA']);
  eq('and the head says what the disk is',
     byClass(host, 'dos-head')[0].children.map((c) => c.textContent),
     ['TestCom7_840.dsk', ' 840K, 160 tracks of 21, ДИСК N 254']);
  eq('with the free count under it', byClass(host, 'dos-sum')[0].textContent,
     '2 files, 3117 free sectors of 3360');
  eq('and the row carries the length the file declares, and nothing else',
     byClass(host, 'dos-row')[1].children.map((c) => c.textContent).join('|'),
     '|B|011|TEST.DATA|2325|⋯');

  // ---- a row opens ---------------------------------------------------------
  eq('nothing is open to begin with', byClass(host, 'dos-strip').length, 0);
  named(host, 'TEST.DATA').fire('click');
  eq('a click opens that row and only it', byClass(host, 'dos-strip').length, 1);
  eq('and the row it opened is still the one it was',
     rows(host), [' A 041 TEST', ' B 011 TEST.DATA']);
  // The rest of what the file says about itself, which the row no longer
  // spends its width on: where the chain starts, what it holds, where it loads.
  // The sector count is the chain's own, data and T/S lists apart, so the `+`
  // is part of the field and not two fields run together.
  eq('the open row spells out the rest, each field with a hint on it',
     byClass(host, 'dos-facts')[0].children.slice(1).map(
       (c) => c.textContent + (c.title ? '' : ' [no hint]')).join(' '),
     'track/sec=20/20 sectors=10+1 addr=$4C00 len=2325');
  named(host, 'TEST.DATA').fire('click');
  eq('a second click shuts it', byClass(host, 'dos-strip').length, 0);

  // ---- out of the disk -----------------------------------------------------
  named(host, 'TEST.DATA').fire('click');
  const stream = o.dos.read(o.dos.find('TEST.DATA'));
  face(host, '.fil').fire('click');
  eq('the .fil is the stream with its catalog entry in front',
     blobs[blobs.length - 1].parts[0].length - stream.length, A.fil.HEADER);
  face(host, 'body').fire('click');
  eq('and the body is the length the file declares',
     blobs[blobs.length - 1].parts[0].length, 2325);
  const fil = blobs[blobs.length - 2].parts[0];

  // ---- looking inside it ---------------------------------------------------
  // The popup, over the same B file. `dump` is the one <pre> in it, split into
  // lines: what the panel actually put on the screen.
  const dump = () => byClass(host, 'dos-pop-view')[0].children[0].textContent.split('\n');
  face(host, 'View').fire('click');
  eq('View opens a popup, on the view the type asks for',
     [byClass(host, 'dos-pop').length, dump()[0].slice(0, 4)], [1, '4C00']);
  eq('a B file dumped as memory is its body, at the address it loads at',
     [dump().length, dump()[dump().length - 1].slice(0, 4)],
     [Math.ceil(2325 / 16), (0x4c00 + 145 * 16).toString(16).toUpperCase()]);
  eq('and Text is not offered for a type that is not text',
     [face(host, 'Text').disabled, face(host, 'Memory').disabled], [true, false]);
  eq('nor is the editor', face(host, 'Edit').disabled, true);
  face(host, 'Body').fire('click');
  eq('the same bytes as a body start at nought',
     [dump().length, dump()[0].slice(0, 4)], [Math.ceil(2325 / 16), '0000']);
  // The same bytes as instructions, from the first byte forward. TEST.DATA is
  // data rather than code, which is exactly what makes it worth clicking: the
  // view has to draw whatever is there, undocumented opcodes and all.
  face(host, 'Code').fire('click');
  {
    const bytes = A.dosfile.unpack(o.dos, o.dos.find('TEST.DATA'), 'body').bytes;
    const dis = byClass(host, 'dos-dis')[0].children;
    const cols = (i) => dis[i].children.map((c) => c.textContent);
    eq('Code is one instruction to a row, at the address the file loads at',
       [cols(0)[0], cols(0).slice(2).join(' ').trim()],
       ['4C00', A.disasm.lines(bytes, 0x4c00)[0].name + ' ' +
               A.disasm.lines(bytes, 0x4c00)[0].arg]);
    eq('and every byte of the body is accounted for, once',
       dis.length && A.disasm.lines(bytes, 0x4c00).reduce((n, r) => n + r.len, 0),
       2325);
  }
  face(host, 'Raw').fire('click');
  eq('and the raw stream is every sector DOS stores', dump().length, 2560 / 16);
  eq('16 bytes to a line, in hex and in the characters the machine draws',
     dump()[0], A.dosfile.hexdump(o.dos.read(o.dos.find('TEST.DATA')).subarray(0, 16), 0));
  press('Escape');
  eq('Escape shuts it, and leaves the row it opened from open',
     [byClass(host, 'dos-pop').length, byClass(host, 'dos-strip').length], [0, 1]);

  // An A file opens on its listing, which is the one view drawn as pieces
  // rather than as a block of text — a row of spans, one to a colored thing.
  named(host, 'TEST').fire('click');
  face(host, 'View').fire('click');
  {
    const rows = byClass(host, 'dos-bas')[0].children;
    const row = (i) => rows[i].children.map((c) => c.textContent).join('');
    eq('a BASIC program opens listed, the way the machine lists it',
       [face(host, 'BASIC').className, row(0)],
       ['on', '1000 LOMEM: ¤8000: HIMEM: ¤9600']);
    eq('with the keywords, strings and line number each their own piece',
       rows[1].children.map((c) => c.className + ':' + c.textContent).slice(0, 4),
       ['n:1010', 'txt:G¤', 'kw: = ', 'kw: CHR$ ']);
    eq('and the views a program is not offered',
       [face(host, 'Text').disabled, face(host, 'Memory').disabled,
        face(host, 'Code').disabled], [true, true, true]);
  }
  face(host, 'Close').fire('click');
  // Back to the row the rest of this works on.
  named(host, 'TEST.DATA').fire('click');

  // ---- lock, rename, delete ------------------------------------------------
  face(host, 'Lock').fire('click');
  eq('Lock sets the mark DOS draws as a star',
     [o.dos.find('TEST.DATA').locked, named(host, 'TEST.DATA').children[0].textContent],
     [true, '*']);
  face(host, 'Unlock').fire('click');
  eq('and Unlock clears it', o.dos.find('TEST.DATA').locked, false);

  face(host, 'Rename…').fire('click');
  byClass(host, 'dos-nm')[0].value = 'ДАННЫЕ';
  face(host, 'Rename').fire('click');
  eq('a rename reaches the entry it was opened on',
     [rows(host), o.dos.match('TEST.DATA').length], [[' A 041 TEST', ' B 011 ДАННЫЕ'], 0]);

  const free = o.dos.freeCount();
  eq('and the strip stays open on it, being the same entry',
     byClass(host, 'dos-strip').length, 1);
  answer = false;
  face(host, 'Delete').fire('click');
  eq('a delete that is refused deletes nothing',
     [rows(host).length, o.dos.freeCount()], [2, free]);
  answer = true;
  face(host, 'Delete').fire('click');
  eq('and one that is not gives the sectors back',
     [rows(host), o.dos.freeCount() - free], [[' A 041 TEST'], 11]);
  eq('the strip shuts with the file that was in it',
     byClass(host, 'dos-strip').length, 0);

  // ---- and back onto it ----------------------------------------------------
  // Downloaded before the rename, so the name it carries is the one it had
  // then — a .fil is a catalog entry and its stream, not a pointer at a disk.
  await ui.take([file('anything.fil', fil)]);
  eq('a .fil arrives knowing its own name and type', rows(host),
     [' A 041 TEST', ' B 011 TEST.DATA']);
  eq('and byte for byte',
     Buffer.compare(Buffer.from(o.dos.read(o.dos.find('TEST.DATA'))),
                    Buffer.from(stream)), 0);

  // A plain file stops and asks what it is.
  const adding = ui.take([file('blob.bin', new ctx.Uint8Array([1, 2, 3]))]);
  await tick();
  eq('a file that is not a .fil is asked about',
     byClass(host, 'dos-form-in').length, 1);
  const nm = byClass(host, 'dos-nm')[0];
  eq('with a name off the file and B for a type',
     [nm.value, all(host).find((n) => n.tag === 'select').value], ['BLOB', 'B']);
  face(host, 'Add').fire('click');
  eq('and a B file with no address will not go down',
     said[said.length - 1], '! a B file needs a load address');
  byClass(host, 'dos-ad')[0].value = '$2000';
  face(host, 'Add').fire('click');
  await adding;
  eq('with one, it does, prefix and all',
     Array.from(o.dos.read(o.dos.find('BLOB')).subarray(0, 7)),
     [0x00, 0x20, 3, 0, 1, 2, 3]);
  eq('and the form is put away', byClass(host, 'dos-form-in').length, 0);

  // A disk is not a file to put on a disk. This panel hands it back to the
  // page; one with nowhere to send it — the emulator page's, which edits the
  // disk in the drive — says so.
  await ui.take([file('d.dsk', new ctx.Uint8Array(143360))]);
  eq('a disk image dropped on the list goes to whoever can open it',
     opened[opened.length - 1], 'd.dsk');
  {
    const bare = new A.DosUI(el('div'), {
      onStatus: (m, bad) => said.push((bad ? '! ' : '') + m),
    });
    bare.mount(o.dos, { label: 'in a drive', writable: true });
    await bare.take([file('d.dsk', new ctx.Uint8Array(143360))]);
    eq('and one nobody can open says where it belongs', said[said.length - 1],
       '! d.dsk is a disk image — drop it on the screen to run it');
  }

  // ---- text ----------------------------------------------------------------
  const t = await open('examples/Alice_v3_840.agc');
  ui.mount(t.dos, { label: 'Alice_v3_840.dsk', writable: true });
  named(host, 'ALICE_RUN').fire('click');
  face(host, 'View').fire('click');
  eq('a T file opens on its text, and Memory is not offered for it',
     [byClass(host, 'dos-pop-view')[0].children[0].textContent.split('\n')[0],
      face(host, 'Text').disabled, face(host, 'Memory').disabled],
     ['[RAM2', false, true]);
  face(host, 'Edit').fire('click');
  const area = all(host).find((n) => n.tag === 'textarea');
  eq('a T file opens decoded', area.value.split('\n')[0], '[RAM2');
  eq('and a file with no leading CR opens with the box clear',
     [boxed(host, 'leading CR').box.checked, area.value.charAt(0)], [false, '[']);
  area.value = 'ЗАПУСK\nBRUN X\n';
  face(host, 'Save').fire('click');
  eq('and writes back in the Agat character set',
     A.dosfile.unpack(t.dos, t.dos.find('ALICE_RUN'), 'text').text,
     'ЗАПУСK\nBRUN X\n');
  eq('as one file, not two', t.dos.match('ALICE_RUN').length, 1);
  // Saving the file that is open is not "replacing a file already on the
  // disk", and is not asked about: with confirm() saying no, it still writes.
  named(host, 'ALICE_RUN').fire('click');
  face(host, 'View').fire('click');
  face(host, 'Edit').fire('click');
  all(host).find((n) => n.tag === 'textarea').value = 'ОДНА\n';
  answer = false;
  face(host, 'Save').fire('click');
  answer = true;
  eq('and saving it again asks nothing about itself',
     [A.dosfile.unpack(t.dos, t.dos.find('ALICE_RUN'), 'text').text,
      t.dos.match('ALICE_RUN').length],
     ['ОДНА\n', 1]);

  named(host, 'ALICE_RUN').fire('click');
  face(host, 'View').fire('click');
  face(host, 'Edit').fire('click');
  face(host, 'Cancel').fire('click');
  eq('Cancel backs out of the editor to the view, not out of the file',
     [all(host).filter((n) => n.tag === 'textarea').length,
      byClass(host, 'dos-pop-view').length], [0, 1]);
  face(host, 'Close').fire('click');
  eq('and Close takes the popup away', byClass(host, 'dos-pop').length, 0);

  // A file written the way asm-89 and the ИКП disks write one: the $8D in
  // front shows as the box ticked, and saving puts back one, not two.
  t.dos.create('ЛИД', 0x00, A.dosfile.pack('ABCDE', { text: true, lead: true }).data, {});
  ui.refresh();
  named(host, 'ЛИД').fire('click');
  face(host, 'View').fire('click');
  face(host, 'Edit').fire('click');
  {
    const box = boxed(host, 'leading CR').box;
    const ta = all(host).find((n) => n.tag === 'textarea');
    eq('a file with a leading CR opens with the box ticked and the text plain',
       [box.checked, ta.value], [true, 'ABCDE\n']);
    face(host, 'Save').fire('click');
    eq('and saving it writes the same bytes back',
       Array.from(A.dosfile.body(t.dos, t.dos.find('ЛИД'),
                                 t.dos.read(t.dos.find('ЛИД')))).slice(0, 7),
       [0x8d, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0x8d]);
  }
  named(host, 'ЛИД').fire('click');
  face(host, 'View').fire('click');
  face(host, 'Edit').fire('click');
  {
    // Untick it and the file becomes what DOS alone needs.
    boxed(host, 'leading CR').box.checked = false;
    face(host, 'Save').fire('click');
    eq('unticking it takes the leading CR off',
       Array.from(A.dosfile.body(t.dos, t.dos.find('ЛИД'),
                                 t.dos.read(t.dos.find('ЛИД')))).slice(0, 6),
       [0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0x8d]);
  }
  t.dos.remove(t.dos.find('ЛИД'));

  // ---- a T file typed from nothing -----------------------------------------
  face(host, 'New text file…').fire('click');
  face(host, 'Save').fire('click');
  eq('a new file with no name does not go down',
     said[said.length - 1], '! the file needs a name');
  byClass(host, 'dos-nm')[0].value = 'ЗАПИСКА';
  all(host).find((n) => n.tag === 'textarea').value = 'ДВЕ\nСТРОКИ\n';
  face(host, 'Save').fire('click');
  eq('and one with a name is a T file, in the Agat character set',
     [t.dos.find('ЗАПИСКА').typeLetter,
      A.dosfile.unpack(t.dos, t.dos.find('ЗАПИСКА'), 'text').text],
     ['T', 'ДВЕ\nСТРОКИ\n']);
  eq('the form goes away with it', byClass(host, 'dos-form')[0].hidden, true);
  named(host, 'ЗАПИСКА').fire('click');
  face(host, 'text').fire('click');
  eq('and downloads as UTF-8 text',
     [blobs[blobs.length - 1].parts[0], blobs[blobs.length - 1].type],
     ['ДВЕ\nСТРОКИ\n', 'text/plain;charset=utf-8']);
  t.dos.remove(t.dos.find('ЗАПИСКА'));

  // ---- a disk that will not be written -------------------------------------
  let unlocked = 0;
  ui.mount(t.dos, { label: 'Alice_v3_840.dsk', writable: false,
                    onUnlock: () => { unlocked++; } });
  eq('a locked disk says so and offers the way out',
     [byClass(host, 'dos-note')[0].hidden,
      byClass(host, 'dos-note')[0].children.map((c) => c.textContent)],
     [false, ['Read-only.', 'Allow writing']]);
  named(host, 'ALICE_RUN').fire('click');
  face(host, 'Delete').fire('click');
  eq('and nothing on it can be deleted',
     [said[said.length - 1], t.dos.match('ALICE_RUN').length],
     ['! the disk is read-only', 1]);
  await ui.take([file('anything.fil', fil)]);
  eq('nor anything added to it', said[said.length - 1], '! the disk is read-only');
  face(host, 'Allow writing').fire('click');
  eq('and the way out of it is the host\'s to answer', unlocked, 1);

  // The lock turns while the panel is up — the drive's own RO/RW button is
  // next to the one that opened it — and the panel is drawn from the lock.
  // ALICE_RUN's row is still the one open, from the delete that was refused.
  ui.setWritable(true, null);
  eq('unlocking redraws the panel without shutting the row that is open',
     [byClass(host, 'dos-note')[0].hidden, byClass(host, 'dos-strip').length],
     [true, 1]);
  face(host, 'Delete').fire('click');
  eq('and what it refused a moment ago now goes through',
     t.dos.match('ALICE_RUN').length, 0);
  ui.setWritable(false, () => {});
  eq('and locking it again says so', byClass(host, 'dos-note')[0].hidden, false);

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

// The saves in the browser: the store, and the list the Load panel draws from
// it. `src/store.js` is shipping code with two halves that cannot be tested the
// same way — the IndexedDB backend needs a browser, and the list needs a
// document — so this drives the list over the memory backend and a stub
// document, which is the half where the bugs are: a delete that leaves the row
// on the screen, a row that loads the wrong save, a list that says nothing at
// all when there is nothing in it.
//
// The store itself is checked for the one property the page depends on: a
// container put in comes back out byte for byte, so a save reopens as the file
// it would have been.
if (cmd === 'saveui') {
  saveuiCmd().catch(die);
  return;
}

async function saveuiCmd() {
  const A = ctx.AGAT;

  // ---- a document, to the extent one is needed ----------------------------
  const el = (tag) => ({
    tag, children: [], className: '', title: '', hidden: false,
    attrs: {}, _l: [], _text: '',
    set textContent(v) { this.children = []; this._text = String(v); },
    get textContent() { return this._text; },
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(t, f) { this._l.push([t, f]); },
    fire(t, ev) { for (const [tt, f] of this._l) if (tt === t) f(ev || {}); },
  });
  ctx.document = { createElement: el };
  let answer = true;                       // what confirm() says this time
  ctx.confirm = () => answer;

  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };

  const all = (n, out) => {
    out = out || [];
    out.push(n);
    (n.children || []).forEach((c) => all(c, out));
    return out;
  };
  const byClass = (root, c) => all(root).filter((n) => n.className === c);
  const rows = (root) => byClass(root, 'save');
  const titles = (root) =>
    rows(root).map((r) => byClass(r, 'save-name')[0].textContent);
  const notes = (root) => byClass(root, 'note').map((n) => n.textContent);

  // ---- a list, over a store with nothing in it ----------------------------
  const host = el('div');
  const said = [];
  const loaded = [];
  const list = new A.SaveList(host, {
    onStatus: (m, bad) => said.push((bad ? '! ' : '') + m),
    onLoad: (rec) => loaded.push(rec),
  });

  await list.mount(null);
  eq('no store at all says so, and draws no rows',
     [rows(host).length, notes(host).length > 0], [0, true]);

  const store = A.Store.memory();
  await list.mount(store);
  eq('an empty store says that instead of nothing',
     [rows(host).length, notes(host)], [0, ['Nothing saved here yet.']]);

  // ---- two saves ----------------------------------------------------------
  const made = await store.put({
    name: 'snake-20260830-101500.agc', title: 'snake.fil',
    model: 7, ram: 64, text: '{"agc":1}', saved: 1000,
  });
  eq('a put answers with the row it made, id and size and all',
     [made.title, made.model, made.ram, made.size, !!made.id],
     ['snake.fil', 7, 64, 9, true]);

  await store.put({
    name: 'alice.agc', title: 'Alice', model: 9, ram: 128,
    text: '{"agc":1,"x":2}', saved: 2000,
  });
  await list.refresh();
  eq('the newest is first, whatever order they went in',
     titles(host), ['Alice', 'snake.fil']);
  eq('and a row says which machine it is',
     rows(host).map((r) => byClass(r, 'save-what')[0].textContent),
     ['Agat-9 128K · 1K', 'Agat-7 64K · 1K']);
  eq('which is on the row and the button too, for a screen too narrow to draw it',
     [rows(host)[0].title, byClass(rows(host)[0], 'save-name')[0].title],
     ['Agat-9 128K · 1K', 'Agat-9 128K · 1K']);

  // How far into the program each one is, off the machine's clock: a save with
  // no clock recorded reads 0:00 rather than blank, and the hour appears only
  // when there is one.
  const HZ = A.CPU_HZ;
  const inAt = async (cycles) => {
    const one = A.Store.memory();
    await one.put({ name: 'x', title: 'x', model: 7, ram: 64,
                    cycles: cycles, text: '{}' });
    const seen = new A.SaveList(el('div'), {});
    await seen.mount(one);
    return byClass(seen.el, 'save-in')[0].textContent;
  };
  eq('a save with no clock reads as the start', await inAt(0), '0:00');
  eq('seconds pad to two', await inAt(7 * HZ), '0:07');
  eq('minutes do not', await inAt(250 * HZ), '4:10');
  eq('and the hour shows up when there is one', await inAt(3700 * HZ), '1:01:40');

  // A save carrying a recording says how long the recording is instead. The
  // column is one field wide and the two numbers are both about time, so the
  // ▶ is what tells them apart at a glance.
  const withTake = async (take) => {
    const one = A.Store.memory();
    await one.put({ name: 'x', title: 'x', model: 7, ram: 64,
                    cycles: 250 * HZ, take: take, text: '{}' });
    const seen = new A.SaveList(el('div'), {});
    await seen.mount(one);
    return byClass(seen.el, 'save-in')[0].textContent;
  };
  eq('a save with a recording in it says how long that is',
     await withTake(95 * HZ), '▶ 1:35');
  eq('and one without still says how far into the program it is',
     await withTake(0), '4:10');

  // ---- loading one --------------------------------------------------------
  byClass(rows(host)[1], 'save-name')[0].fire('click');
  eq('clicking the name hands back that row and not the one above it',
     [loaded.length, loaded[0].title, loaded[0].name],
     [1, 'snake.fil', 'snake-20260830-101500.agc']);
  eq('and the text comes back out of the store under its id',
     await store.get(loaded[0].id), '{"agc":1}');

  // ---- deleting one -------------------------------------------------------
  answer = false;
  byClass(rows(host)[0], 'save-del')[0].fire('click');
  await Promise.resolve();
  eq('a delete that is refused leaves the row where it was',
     titles(host), ['Alice', 'snake.fil']);

  answer = true;
  byClass(rows(host)[0], 'save-del')[0].fire('click');
  // The row goes when the store says it has gone, which is a promise: the
  // panel redraws from a fresh list() rather than from the row it just
  // clicked, so what is on the screen is what the store holds.
  await new Promise((r) => setTimeout(r, 0));
  eq('and one that goes through takes the row with it',
     [titles(host), said.slice(-1)], [['snake.fil'], ['deleted Alice']]);
  eq('the store agrees', (await store.list()).map((r) => r.title), ['snake.fil']);

  // ---- a real container, in and out ---------------------------------------
  //
  // What the page depends on and the memory backend cannot fake away: a save
  // is the container text, unchanged, so what comes back parses as the file it
  // was and carries the same media.
  const src = fs.readFileSync(path.join(H.ROOT, 'examples/snake.agc'), 'utf8');
  const rec = await store.put({
    name: 'snake.agc', title: 'snake', model: 7, ram: 64, text: src,
  });
  const back = await store.get(rec.id);
  eq('a container comes back out of the store as it went in', back === src, true);
  const c = await A.agc.parse(new ctx.TextEncoder().encode(back), 'snake.agc');
  eq('and parses as the container it was',
     [c.media.length, c.media[0].name, c.machine.model],
     [1, 'snake.fil', 7]);

  // ---- a store that will not answer ---------------------------------------
  const broken = A.Store.memory();
  broken.list = () => Promise.reject(new Error('store failed'));
  await list.mount(broken);
  eq('a store that fails on the way in says so and draws nothing',
     [rows(host).length, said.slice(-1)], [0, ['! store failed']]);

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

// The page's address, lifted out of index.html the way `kbdmenu` lifts the
// keyboard menu, and run around the loop it is really used in: a fragment into
// the menus, the menus into a machine, the machine back into a fragment. What
// makes it worth a test rather than a browser is that every interesting case is
// a *pair* — an address and the container it names — and the rule is that the
// address carries only what the container will not supply on reopening.
// A disk formatted by src/dos33.js, given to the DOS that boots
// examples/TESTKOM9_840.agc. The point is the oracle: the format is tested
// against 6502 code that has never seen ours, rather than against the reader
// that wrote it. DOS catalogs the disk, saves a BASIC program to it, and
// src/dos33.js reads back what DOS left behind.
//
// The greeting is deleted from a copy of the boot disk in memory, which is what
// drops it to a `]` prompt instead of running the factory test.
//
// 840K only: nothing in examples/ boots a 140K disk to a prompt. Both sizes are
// compared against a disk that DOS's own INIT wrote, in vectors.js — see
// tools/goldens.
//
// Slow — it boots a machine and types at it, about fifteen seconds.
if (cmd === 'dosnew') {
  dosnewCmd().catch(die);
  return;
}

async function dosnewCmd() {
  const A = ctx.AGAT;
  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };
  const roms = await H.loadRoms(ctx);

  const bytes = new ctx.Uint8Array(
    fs.readFileSync(path.join(H.ROOT, 'examples/TESTKOM9_840.agc')));
  const c = await A.agc.parse(bytes, 'TESTKOM9_840.agc');
  const bootAt = A.sniff(c.media[0].payload, c.media[0].name);
  const bootData = new ctx.Uint8Array(bootAt.payload);
  const bootDos = new A.Dos33(new A.Sectors(bootAt.kind, bootData, {}));
  bootDos.remove(bootDos.find('TEST'));

  const geo = A.Sectors.KINDS.dsk840;
  const data = new ctx.Uint8Array(geo.tracks * geo.perTrack * A.Dos33.SECSIZE);
  const made = A.Dos33.format(new A.Sectors('dsk840', data, {}));
  eq('a formatted disk holds a catalog and no files',
     [made.list().length, made.freeCount(), made.volume,
      made.catalogSectors().length],
     [0, 3316, 254, 20]);

  const media = A.mount({ kind: 'dsk840', payload: data, name: 'new.dsk' });
  media.locked = false;
  const slots = {};
  slots[A.Machine.SLOTS[9].fdd840] = { card: 'fdd840', drives: 2 };
  const m = H.makeMachine(ctx, roms, { model: 9, slots: slots });
  const slot = H.insert(m, A.mount({ kind: bootAt.kind, payload: bootData,
                                     name: 'boot.dsk' }), 0);
  H.insert(m, media, 1);
  m.reset();
  m.bootSlot(slot);
  const cpu = m.cpu, per = Number(flags.per) || 6e6;
  const run = (n) => { const e = cpu.cycles + n; while (cpu.cycles < e && !cpu.halted) cpu.step(); };
  run(per * 4);
  for (const ch of '10 PRINT1~SAVE T,D2~CATALOG,D2~') { m.keyDown(H.keyCode(ch)); run(per); }
  const screen = A.Video.dumpText(m);

  // What DOS makes of the disk, off the screen: the volume it read out of our
  // VTOC, the free count it worked out of our map, and the file it has just
  // put in our catalog.
  eq('DOS reads the disk it was given', /254/.test(screen), true);
  eq('...counts the map the way we do', /3315/.test(screen), true);
  eq('...and lists the file it saved', /A 002 T/.test(screen), true);
  if (fail) console.log(screen);

  // And what we make of the disk DOS wrote to.
  const back = new A.Dos33(new A.Sectors(media.kind, null, { media: media }));
  const file = back.find('T');
  eq('the file DOS wrote reads back here',
     [file ? file.typeLetter : '-', file ? file.sectors : 0, back.freeCount()],
     ['A', 2, 3314]);

  console.log(pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
}

// The printer card, judged by the factory: examples/TESTKOM9_840.agc's
// ТЕСТ 'ПЕЧАТЬ' finds the card by itself (the monitor's slot table at $4F4+n
// says $4B for it), does PR#n, and prints a fixed text through the card's own
// ROM — the two Latin cases, the two Russian ones, a line of digits. What comes
// out of the cable is compared byte for byte.
//
// The ROM recodes Russian letters into whichever of four code tables the
// cable's jumpers name, so there are four goldens, and they are the ROM's: it
// is 6502 code that has never seen ours, run on a card that either lets it at
// its $C800 window or does not. КОИ comes out as КОИ-8 and ГОСТ as the ГОСТ
// 19768-74 main table, which is as much as can be said for them from outside.
//
// The test is driven through its menus once. After its verdict it ends at a
// `]` with its variables standing, and GOTO 5020 is the same lines again under
// other jumpers — which ends in ?NEXT БЕЗ FOR when the answer is typed, the
// GOSUB that led there being gone, and harms nothing.
//
// The СМ6337 on the end of the cable, judged by what it does rather than by how
// it is written: it is the factory firmware that decides, and the only thing
// under test is whether the board around it is wired the way the machine was.
//
// The oracle that costs nothing is the printer's own: hold ТЕСТ at power-on and
// it prints the state of its switches (РЭ рис. 11.1), so a run against two
// different switch settings has to differ in the rows those switches name and
// nowhere else. The rest is arithmetic the manuals give a figure for — the
// pitch in steps, the line feed in steps, which direction a pass goes.
//
let sm6337Failed = false;

if (cmd === 'sm6337') {
  H.loadRoms(ctx).then(sm6337Cmd).catch(die);
  return;
}

function sm6337Cmd(roms) {
  const A = ctx.AGAT;
  let pass = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    sm6337Failed = true;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };

  // Power on, hold a key if asked, send the bytes as a host does — a byte
  // whenever BUSY is low — and let it finish. Everything struck is kept, with
  // the pass it was struck on.
  const print = (text, opts) => {
    opts = opts || {};
    const p = new A.SM6337(roms, opts);
    const out = { strikes: [], lamps: [], feeds: 0, x0: null, turns: 0 };
    if (opts.watch) opts.watch(p);
    let dir = 0, lastX = p.x;
    p.onCarriage = (x) => { const d = Math.sign(x - lastX); if (d && d !== dir) out.turns++; dir = d; lastX = x; };
    p.onPaper = () => { out.feeds++; };
    p.onLamp = (n, lit) => { out.lamps.push(n + (lit ? '+' : '-')); };
    p.onStrike = (n, x, y) => { out.strikes.push({ n: n, x: x, y: y, dir: dir }); };
    if (opts.key) p.key(opts.key, true);
    p.cpu.reset();
    p.run(1.5);                         // the power-on routine, §7.7, runs inside this
    out.x0 = p.x;
    out.bootTurns = out.turns;
    if (opts.key) p.key(opts.key, false);
    const b = Buffer.from(text || '', 'latin1');
    let i = 0;
    const limit = p.cpu.cycles + 600 * A.SM6337.HZ;
    while (i < b.length && p.cpu.cycles < limit) { if (p.send(b[i])) i++; p.run(0.0001); }
    out.sent = i;
    p.run(opts.seconds === undefined ? 6 : opts.seconds);
    out.p = p;
    out.unsupported = p.pic.unsupported + p.d17.unsupported + p.d24.unsupported;
    // One entry per row of text. Quality print (§4.9) lays a row down in two
    // passes two paper steps apart, so a band is not a row; bands that close
    // together are the same row seen twice.
    const bands = [];
    for (const s of out.strikes) {
      let b = bands[bands.length - 1];
      if (!b || b.y !== s.y) bands.push(b = { y: s.y, n: 0, lo: Infinity, hi: -Infinity, r: 0, l: 0 });
      b.n++; b.lo = Math.min(b.lo, s.x); b.hi = Math.max(b.hi, s.x);
      s.dir > 0 ? b.r++ : b.l++;
    }
    out.bands = bands;
    out.lines = [];
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i], next = bands[i + 1];
      const l = { y: b.y, n: b.n, lo: b.lo, hi: b.hi, r: b.r, l: b.l, passes: 1 };
      if (next && next.y - b.y === 2) {
        l.n += next.n; l.lo = Math.min(l.lo, next.lo); l.hi = Math.max(l.hi, next.hi);
        l.r += next.r; l.l += next.l; l.passes = 2; i++;
      }
      out.lines.push(l);
    }
    return out;
  };
  const way = (l) => (l.r && l.l ? 'both' : l.r ? 'L->R' : 'R->L');

  // ---- power-on (РЭ §7.7) -------------------------------------------------
  // "начальное позиционирование печатающей головки относительно её положения у
  // датчика левой границы": it finds the sensor and stands to the right of it.
  const boot = print('', { seconds: 0 });
  // The РЭ says the head ends up "правее датчика левой границы"; step 0 is where
  // it stops, and how far that is from the sensor's own edge is the sensor's
  // width, which nothing here measures. Everything after is relative to it.
  eq('power-on leaves the carriage at the left reference', boot.x0, 0);
  eq('...having turned there and back twice', boot.bootTurns, 4);
  eq('...and lights КР, and no fault lamp', boot.lamps, ['КР+']);
  eq('...touching nothing this ВИ53 and ВН59 do not do', boot.unsupported, 0);

  // ---- the printer's own report (РЭ рис. 11.1) ----------------------------
  // The switches reach the page, so the two runs must differ, and only in the
  // lines that carry a switch whose value changed. S5 at $0E is the factory's
  // (РЭ табл. 7.4); $0F turns DB0 on, which is "интерфейс - стык С2".
  const rep = print('', { key: 'ТЕСТ', seconds: 30 });
  const rep2 = print('', { key: 'ТЕСТ', seconds: 30, s5: 0x0f });
  eq('ТЕСТ at power-on prints a report of some length', rep.strikes.length > 4000, true);
  eq('...of fifteen rows', rep.lines.length, 15);
  eq('...as text, which §4.3 prints in both directions',
     [rep.lines.some((l) => l.r && !l.l), rep.lines.some((l) => l.l && !l.r)], [true, true]);
  eq('...each row of it laid down in two passes, being quality print',
     rep.lines.every((l) => l.passes === 2), true);
  eq('...the same report every time', print('', { key: 'ТЕСТ', seconds: 30 }).strikes.length, rep.strikes.length);
  const differing = rep.lines.filter((l, i) => !rep2.lines[i] ||
    l.n !== rep2.lines[i].n || l.hi !== rep2.lines[i].hi).length;
  eq('...and exactly one row of it changes when S5 bit 0 does', differing, 1);

  // ---- pitch (РЭ табл. 7.5) ----------------------------------------------
  // The dot clock is fixed and the pitch is the carriage's speed, so a pitch is
  // a whole number of steps: 2,54 mm is 12 of them at 1/120", 2,117 mm is 10.
  // A glyph's own width would come into the span, so the pitch is what one
  // character and forty-one of them differ by, over the forty cells between.
  const last = (t, s6) => print('\x1bU\x01' + t + '\r\n', { s6: s6, seconds: 5 }).lines[0].hi;
  const pitch = (s6) => Math.round((last('H'.repeat(41), s6) - last('H', s6)) / 40 * 10) / 10;
  const mm = (p) => Math.round(p * 25.4 / 120 * 100) / 100;
  eq('S6 off: 12 carriage steps a character', pitch(0x3e), 12);
  eq('...which at 1/120 inch a step is the 2,54 mm of табл. 7.5', mm(pitch(0x3e)), 2.54);
  eq('S6 DB1 on: 10 steps, табл. 7.5\'s 2,117 mm', [pitch(0x3c), mm(pitch(0x3c))], [10, 2.12]);
  eq('S6 DB2 off: 7 steps, the narrow font', pitch(0x3a), 7);

  // ---- line feed (РЭ §7.9.38) ---------------------------------------------
  // "расстояние между строками n x 0,353 mm", which is n/72" against a paper
  // step of 1/240": n feeds 10n/3 steps.
  const feed = (n) => {
    const r = print('\x1bA' + String.fromCharCode(n) + 'X\r\nY\r\n', { seconds: 4 });
    return r.lines.length > 1 ? r.lines[1].y - r.lines[0].y : -1;
  };
  eq('АР2 A 6 feeds 6/72 inch', feed(6), 20);
  eq('АР2 A 12 feeds 12/72 inch', feed(12), 40);
  eq('АР2 A 24 feeds 24/72 inch', feed(24), 80);
  eq('and a bare line is 4,23 mm, which is 12/72 too',
     print('X\r\nY\r\n', { seconds: 4 }).lines[1].y, 40);

  // ---- which way each pass goes (РЭ §4.3, §7.9.31) ------------------------
  // "Печать осуществляется в двух направлениях для символьной информации и в
  // одном направлении - для графической информации."
  const three = (t) => print(t, { seconds: 8 }).lines.slice(0, 3).map(way);
  const gfx = '\x1bK\x40\x00' + '\x55\xaa'.repeat(32);
  eq('text goes both ways, turn and turn about', three('WWWW\r\nWWWW\r\nWWWW\r\n'),
     ['L->R', 'R->L', 'L->R']);
  eq('graphics goes one way only', three(gfx + '\r\n' + gfx + '\r\n' + gfx + '\r\n'),
     ['L->R', 'L->R', 'L->R']);
  eq('АР2 U 1 asks text to do the same', three('\x1bU\x01WWWW\r\nWWWW\r\nWWWW\r\n'),
     ['L->R', 'L->R', 'L->R']);
  eq('АР2 U 0 gives it back', three('\x1bU\x01WWWW\r\n\x1bU\x00WWWW\r\nWWWW\r\n'),
     ['L->R', 'R->L', 'L->R']);

  // A line shorter than the one before comes back as two stages, a skip and
  // the glyphs, where the same cells going the other way are one. The firmware
  // counts a stage of N as N steps, and if the carriage makes N+1 of them every
  // line after such a pass starts a step further left: a vertical rule drawn
  // down the page comes out as a ladder.
  const starts = (t) => [...new Set(print(t, { seconds: 8 }).lines.map((l) => Math.round(l.lo)))];
  eq('a short line back from a long one does not shift the next',
     starts('X\rHello\n'.repeat(4)), [34]);
  eq('...nor does a backspace', starts('H\x08-ello\n'.repeat(4)), [34]);

  // ---- quality print (РЭ §4.9) -------------------------------------------
  // "Формат точечной матрицы ... для повышенного качества - 18х23 точек", and
  // that font is the third ROM's.
  const seen = { lo: 0, hi: 0 };
  const watch = (p) => {
    const rd = p.read.bind(p);
    p.read = (a) => { if (a >= 0x4000 && a < 0x6000) seen.hi++;
                      else if (a >= 0x3000 && a < 0x3c00 && p.cpu.pc < 0x3000) seen.lo++;
                      return rd(a); };
  };
  const q = print('\x1bx\x01HHHH\r\n', { seconds: 5, watch: watch });
  eq('АР2 x 1 takes its glyphs from D29 and not the 9x11 font',
     [seen.hi > 0, seen.lo], [true, 0]);

  console.log(pass + ' passed, ' + (sm6337Failed ? 'some failed' : '0 failed'));
  process.exit(sm6337Failed ? 1 : 0);
}

// Slow — about a minute.
if (cmd === 'printer') {
  H.loadRoms(ctx).then(printerCmd).catch(die);
  return;
}

async function printerCmd(roms) {
  const A = ctx.AGAT;
  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };
  const SLOT = 3;                       // free on a stock Agat-9, with a $Cn00 page
  const hexOf = (b) => Buffer.from(b).toString('hex').replace(/(..)(?=.)/g, '$1 ');
  const span = (from, to) => {
    const out = [];
    for (let v = from; v <= to; v++) out.push(v.toString(16).padStart(2, '0'));
    return out.join(' ');
  };
  // CHR$($41-$5A) is the Agat's lower case and CHR$($C1-$DA) its upper; CR
  // goes out as LF.
  const HEAD = '0a ' + span(0x61, 0x7a) + ' 0a ' + span(0x41, 0x5a) + ' 0a ';
  const TAIL = ' 0a 30 31 32 33 34 35 36 37 38 39 3a 3b 2c 2d 2e 2f 20 21 20 23 0a 0a';
  // The two Russian lines, small then capital, in the order the test sends
  // them: а б ц д е ф г х и й к л м н о п я р с т у ж в ь ы з ш э щ ч ъ.
  const TABLES = {
    0x00: ['КОИ', span(0xc1, 0xdf), span(0xe1, 0xff)],
    0x04: ['ГОСТ',
      'd0 d1 e6 d4 d5 e4 d3 e5 d8 d9 da db dc dd de df ef e0 e1 e2 e3 d6 d2 ec eb d7 e8 ed e9 e7 ea',
      'b0 b1 c6 b4 b5 c4 b3 c5 b8 b9 ba bb bc bd be bf cf c0 c1 c2 c3 b6 b2 cc cb b7 c8 cd c9 c7 ca'],
    0x20: ['CPA-80',
      'a0 a1 b7 a4 a5 b5 a3 b6 a9 aa ab ac ad ae af b0 c0 b1 b2 b3 b4 a7 a2 bd bc a8 b9 be ba b8 bb',
      '41 80 96 83 84 94 82 95 88 89 8a 8b 8c 8d 8e 8f 9f 90 91 92 93 86 81 9c 9b 87 98 9d 99 97 9a'],
    0x24: ['FX-85',
      'd1 d2 e8 d5 d6 e6 d4 e7 da db dc dd de df e0 e1 f1 e2 e3 e4 e5 d8 d3 ee ed d9 ea ef eb e9 ec',
      'a1 a2 b8 a5 a6 b6 a4 b7 aa ab ac ad ae af b0 b1 c1 b2 b3 b4 b5 a8 a3 be bd a9 ba bf bb b9 bc'],
  };
  const golden = (j) => HEAD + TABLES[j][1] + ' 0a ' + TABLES[j][2] + TAIL;

  const sniffed = await H.sniffFile(ctx, path.join(H.ROOT, 'examples/TESTKOM9_840.agc'));
  const media = A.mount(sniffed);
  media.locked = false;                 // the test keeps its error log on the disk
  const slots = {};
  slots[SLOT] = { card: 'printer' };
  const m = H.makeMachine(ctx, roms, { model: 9, slots: slots });
  const boot = H.insert(m, media, 0);
  const card = m.cards[SLOT], cable = card.cable;
  m.reset();
  m.bootSlot(boot);

  // A machine, as somebody at its keyboard has it: run it, read its screen,
  // wait for something to be on it, type.
  const drive = (m) => {
    const cpu = m.cpu;
    const run = (n) => { const e = cpu.cycles + n; while (cpu.cycles < e && !cpu.halted) cpu.step(); };
    const screen = () => A.Video.dumpText(m);
    const until = (what, pred, max) => {
      const end = cpu.cycles + max;
      while (cpu.cycles < end && !pred()) run(5e5);
      if (pred()) return true;
      fail++;
      console.log('FAIL never got to: ' + what + '\n' + screen());
      return false;
    };
    const type = (keys, per) => { for (const c of keys) { m.keyDown(H.keyCode(c)); run(per || 3e6); } };
    return { run, screen, until, type };
  };
  const { run, screen, until, type } = drive(m);
  const sent = () => A.Printer.bytes(card.capture());
  const printed = () => until('the end of the text', () => sent().length >= 141, 80e6) && run(3e6);

  // ---- through the menus, as a person would -------------------------------
  if (!until('the mode menu', () => /ДОП\. ОЗУ/.test(screen()), 80e6)) process.exit(1);
  run(3e6);                             // the last row's mark goes on after its name
  eq('the monitor\'s slot table names the card a printer', m.read(0x4f4 + SLOT), 0x4b);
  eq('...and the test has found it', /ПРИНТЕР +_/.test(screen()), true);
  type('^↓~_');                         // not ОБЩАЯ ПРОВЕРКА; ТЕСТЫ; go
  if (!until('the work disk prompt', () => /РАБОЧИЙ ДИСК/.test(screen()), 60e6)) process.exit(1);
  type('_');
  if (!until('the test menu', () => /НУЖНЫЕ ТЕСТЫ/.test(screen()), 80e6)) process.exit(1);
  type('↓↓~_');                         // ТЕСТ 'ПЕЧАТЬ'; go
  if (!until('the printer prompt', () => /ВКЛЮЧИТЕ ПРИНТЕР/.test(screen()), 60e6)) process.exit(1);
  eq('nothing is sent before the test is told the printer is on', sent().length, 0);
  type('~');
  printed();
  eq('ТЕСТ \'ПЕЧАТЬ\' under ГОСТ jumpers', hexOf(sent()), golden(0x04));
  const ctl = new Set(card.capture().events.filter((e) => e[1] === 'c').map((e) => e[2] & 0xf0));
  eq('the control lines the ROM used: INIT, then strobes',
     [...ctl].map((v) => v.toString(16)).sort(), ['60', '80', 'c0']);
  type('D');
  until('the verdict', () => /БЕЗ ЗАМЕЧАНИЙ/.test(screen()), 40e6);

  // ---- the same lines again, on other cables ------------------------------
  const again = (setup) => {
    run(5e6);
    cable.jumpers = 0x04; cable.busy = 0; cable.ready = true;
    setup();
    cable.clear();
    type('GOTO5020~');
  };
  for (const j of [0x00, 0x20, 0x24]) {
    again(() => { cable.jumpers = j; });
    printed();
    eq('the same text under ' + TABLES[j][0] + ' jumpers', hexOf(sent()), golden(j));
    type('D');
  }

  // Jumper bit 4: the bytes go down the cable complemented, and the capture
  // read back as a printer with inverting inputs would see them is the text.
  again(() => { cable.jumpers = 0x14; });
  printed();
  eq('complemented data reads back as the same text', hexOf(sent()), golden(0x04));
  const raw = card.capture().events.filter((e) => e[1] === 'd').map((e) => e[2]);
  eq('...and was complemented on the wire', [raw[0], raw[1]], [0xf5, 0x9e]);
  type('D');

  // Jumper bit 3: the ROM holds the strobe until BUSY has risen. A cable that
  // never raised it would hang the machine here rather than fail a comparison.
  again(() => { cable.jumpers = 0x0c; });
  printed();
  eq('the full handshake sends the same text', hexOf(sent()), golden(0x04));
  type('D');

  // Jumper bit 6: a printer whose BUSY is the other way up.
  again(() => { cable.jumpers = 0x44; });
  printed();
  eq('inverted BUSY sends the same text', hexOf(sent()), golden(0x04));
  type('D');

  // A printer that is slow. The text is the same and no byte is sent into
  // BUSY: the gaps between strobes are at least as long as it stays up.
  const BUSY = 20000;
  again(() => { cable.busy = BUSY; });
  printed();
  eq('a slow printer is sent the same text', hexOf(sent()), golden(0x04));
  {
    const cap = card.capture();
    let at = 0, was = cap.latches[1], last = -1, gap = Infinity;
    for (const e of cap.events) {
      at += e[0];
      if (e[1] !== 'c') continue;
      if ((was & 0x80) && !(e[2] & 0x80) && (e[2] & 0x40)) {
        if (last >= 0) gap = Math.min(gap, at - last);
        last = at;
      }
      was = e[2];
    }
    eq('...and waited for it every time', gap >= BUSY, true);
  }
  type('D');

  // A printer that is off. The ROM waits, clicks the speaker each time its
  // patience runs out, and looks at the keyboard; a key makes it give up with
  // INIT ($90).
  again(() => { cable.ready = false; });
  const clicks = m.speakerEdges.length;
  run(20e6);
  eq('a printer that is off is sent nothing', sent().length, 0);
  eq('...while the ROM clicks at the operator', m.speakerEdges.length > clicks, true);
  const writes = () => card.capture().events.filter((e) => e[1] === 'c').map((e) => e[2]);
  eq('...holding the lines at $C0', writes().indexOf(0xc0) >= 0 && writes().indexOf(0x90) < 0, true);
  type('X');
  run(5e6);
  eq('a key abandons the wait with INIT', writes().indexOf(0x90) >= 0, true);

  // ---- the СМ6337 itself on the cable ------------------------------------
  //
  // The same test, with the printer's own firmware answering BUSY and the
  // needles landing on a sheet. The bytes have to be the golden ones — the
  // cable is still a capture — and what reaches the paper has to be the five
  // lines the test prints, and nothing off the edge of an A4 sheet.
  {
    const m2 = H.makeMachine(ctx, roms, { model: 9, slots: { [SLOT]: { card: 'printer-sm6337' } } });
    const card2 = m2.cards[SLOT], cable2 = card2.cable;
    eq('a СМ6337 in the bundle is a СМ6337 on the cable', !!cable2.printer, true);
    const at = H.insert(m2, A.mount(await H.sniffFile(ctx,
      path.join(H.ROOT, 'examples/TESTKOM9_840.agc'))), 0);
    m2.reset();
    m2.bootSlot(at);
    const d = drive(m2);
    const out = () => A.Printer.bytes(card2.capture());
    if (d.until('the mode menu', () => /ДОП\. ОЗУ/.test(d.screen()), 80e6)) {
      d.run(3e6);
      d.type('^↓~_');
      d.until('the work disk prompt', () => /РАБОЧИЙ ДИСК/.test(d.screen()), 60e6);
      d.type('_');
      d.until('the test menu', () => /НУЖНЫЕ ТЕСТЫ/.test(d.screen()), 80e6);
      d.type('↓↓~_');
      d.until('the printer prompt', () => /ВКЛЮЧИТЕ ПРИНТЕР/.test(d.screen()), 60e6);
      d.type('~');
      d.until('the end of the text', () => out().length >= 141, 80e6);
      // Until the head has stood still for a second: the buffer takes the
      // text at once and the printing is after.
      let strikes = -1;
      while (cable2.paper.strikes !== strikes) {
        strikes = cable2.paper.strikes;
        d.run(A.CPU_HZ);
        cable2.sync(m2.cpu.cycles);
      }
      eq('the СМ6337 is sent the same text', hexOf(out()), golden(0x04));
      const paper = cable2.paper, page = paper.page(0);
      const inked = [];
      for (let y = 0; y < page.height; y++) {
        let any = false;
        for (let x = 0; x < page.width && !any; x++) any = page.ink[y * page.width + x] > 0;
        if (any && (!inked.length || inked[inked.length - 1][1] < y - 1)) inked.push([y, y]);
        else if (any) inked[inked.length - 1][1] = y;
      }
      eq('...and prints it: five lines on the sheet, none off it',
         [inked.length, paper.lost, paper.jammed], [5, 0, 0]);
      d.type('D');
      d.until('the verdict', () => /БЕЗ ЗАМЕЧАНИЙ/.test(d.screen()), 40e6);
      const pdf = Buffer.from(await cable2.document()).toString('latin1');
      eq('...and the sheet under the head is a page of the document',
         [/\/Count 1 /.test(pdf), paper.page(0) === page], [true, true]);

      // Clear: the sheet torn off, and a fresh one loaded with its top edge at
      // the head. Needle 1 struck where the head stands is the new sheet's
      // first row.
      cable2.tearOff();
      const fresh = cable2.paper;
      fresh.strike(1, 100, cable2.printer.y);
      const rows = [];
      for (let y = 0; y < 8; y++) if (fresh.page(0).ink[y * fresh.width + 150]) rows.push(y);  // step 100, 150 px
      eq('Clear loads a clean sheet with its top at the head',
         [fresh !== paper, cable2.printer.y > 0, fresh.high, rows.length > 0 && rows[0] === 0],
         [true, true, 0, true]);
    }
  }

  // ---- the paper, as a container asks for it --------------------------------
  //
  // Through a real App, because the paper comes from three places — a
  // container's slot entry, this browser's last choice, and a printer carried
  // over a rebuild — and the App is where they meet.
  {
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ createImageData: () => ({ data: [] }), putImageData: () => {} }),
    };
    ctx.requestAnimationFrame = () => {};
    const page = new A.App({ canvas, model: 9, paperSize: 'fanfold',
                             cards: { printer: { card: 'printer-sm6337' } }, onStatus() {} });
    page.roms = roms;
    page.build();
    const first = page.printerCard().cable;
    eq('a printer switched on has the paper last chosen', first.paper.size, 'fanfold');
    const agc = await A.agc.build({ model: 9, media: [],
      slots: { 3: { card: 'printer-sm6337', paper: 'A3' } } });
    await page.load(Buffer.from(agc, 'utf8'), 'tor.agc');
    const cable = page.printerCard().cable;
    eq('a container\'s paper is loaded into the printer already on the table',
       [cable === first, cable.paper.size], [true, 'A3']);
    eq('...and a save says so', page.slotDiff()[3].paper, 'A3');
    page.setPaper('A4');
    eq('A4 goes unsaid', 'paper' in page.slotDiff()[3], false);
  }

  // ---- a program that asks nothing of the ROM -------------------------------
  //
  // examples/word-master.agc, Word Master 1.0, on an Agat-7: it drives
  // $C0D0-$C0D3 itself and looks nowhere else, so its container puts the card
  // in slot 5 where the stock machine has the 840K controller. The Agat-7's
  // own way to the ROM is shut — TESTCOM7_840.agc's DOS answers PR#n with
  // НЕТ УСТРОЙСТВА — and this is the way its programs took instead.
  //
  // What it sends a СМ 6337 is Epson's: ESC R, ESC x (КАЧЕСТВО ВКЛ), ESC U,
  // ESC l 8 (ЛЕВЫЙ ОТСТУП 8), ESC A, and then the text in its own fonts as
  // graphics, ESC Z in two passes a line.
  {
    const wm = await H.sniffFile(ctx, path.join(H.ROOT, 'examples/word-master.agc'));
    const m7 = H.makeMachine(ctx, roms, { model: H.modelOf(wm), agc: wm.agc });
    const at = H.insert(m7, A.mount(wm), 0);
    const prn = m7.cards[5];
    eq('the container puts a СМ6337 where the program looks',
       [H.modelOf(wm), prn && prn.name, A.Machine.slotOfClass(m7.slots, 'fdd840')],
       [7, 'СМ6337', -1]);
    m7.reset();
    m7.bootSlot(at);
    const d = drive(m7);
    const out = () => A.Printer.bytes(prn.capture());
    if (d.until('the editor', () => /СВОБОДНЫХ БЛОКОВ/.test(d.screen()), 120e6)) {
      d.type('HELLO~', 2e6);
      d.type('^', 2e6);
      d.until('the menu', () => /ПЕЧАТЬ/.test(d.screen()), 20e6);
      d.type('↓↓↓↓↓↓↓↓~', 2e6);
      d.until('the print menu', () => /НАЧАЛО ПЕЧАТИ/.test(d.screen()), 20e6);
      d.type('↓↓↓~', 2e6);
      d.until('the page prompt', () => /ПРОДОЛЖИТЬ ПЕЧАТЬ/.test(d.screen()), 40e6);
      eq('the printer is set up before the page is asked about',
         hexOf(out().subarray(256)),
         '1b 52 0e 1b 78 01 1b 55 00 1b 6c 08 0d 1b 41 10 0d 0d 1b 78 00 0d');
      d.type('~', 2e6);
      d.until('the line to be printed', () => out().length >= 1138, 80e6);
      d.run(5e6);
      const b = out();
      eq('a line of text goes out as graphics', [b.length, hexOf(b.subarray(278, 283))],
         [1138, '0d 1b 5a 78 00']);
      eq('...with the ROM never looked at', [prn.romMode & 2, prn.control.toString(16)],
         [0, 'c0']);
    }
  }

  console.log(pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
}

if (cmd === 'urlkeys') {
  H.loadRoms(ctx).then(urlkeysCmd).catch(die);
  return;
}

async function urlkeysCmd(roms) {
  const A = ctx.AGAT;
  const page = fs.readFileSync(path.join(H.ROOT, 'index.html'), 'utf8');
  const grab = (what, head) => {
    const at = page.indexOf(head + what + (head === '  var ' ? ' =' : '('));
    if (at < 0) throw new Error('index.html has no ' + head.trim() + ' ' + what);
    let depth = 0;
    for (let j = page.indexOf('{', at); j < page.length; j++) {
      if (page[j] === '{') depth++;
      else if (page[j] === '}' && --depth === 0) {
        // A function declaration ends at its brace; a `var` at the semicolon
        // after the object literal it is being handed.
        return page.slice(at, head === '  var ' ? page.indexOf(';', j) + 1 : j + 1);
      }
    }
    throw new Error(what + ' does not close');
  };

  // A <select> that answers the two things the page asks of one: what its
  // options are, and a value that goes blank when it is handed something none
  // of them carries.
  const sel = (values) => ({
    options: values.map((v) => ({ value: String(v) })),
    _value: String(values[0]),
    hidden: false, disabled: false,
    get value() {
      return this.options.some((o) => o.value === this._value) ? this._value : '';
    },
    set value(v) { this._value = String(v); },
  });

  let modelSel, ramSel, psromSel, xramSel, xram9Sel, mouseSel, printerSel,
      kbdSel, monitorSel;
  let kindSlot, url, agcUrl, urlCardLayer, wantKbd, app;
  const location = { hash: '', replace(h) { this.hash = h; } };
  global.AGAT = A;
  const document = { title: '' };
  const syncLayout = () => {};
  const syncMachineUI = () => { syncMenus(); };
  // A rebuild empties the drives, so the files panel goes with them. There are
  // no drives here.
  const closeFiles = () => {};
  for (const f of ['pick', 'readUrl', 'cardKeys', 'stockKb', 'syncMemEnabled',
                   'menuCards', 'readCard', 'urlCards', 'baseline', 'cardKey',
                   'saveUrl', 'readSettings', 'syncMenus', 'urlOverrides',
                   'applyModel']) {
    eval(grab(f, '  function '));
  }
  for (const v of ['MEM_CARDS', 'MEM_SEL', 'KIND_CARDS', 'KIND_SEL']) eval(grab(v, '  var '));

  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };

  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ createImageData: () => ({ data: [] }),
                         putImageData: () => {} }),
  };
  ctx.requestAnimationFrame = () => {};

  // The containers this drives, by the name the address would give them. The
  // two bundled ones are the cases that matter — a stock Agat-7 and an Agat-9
  // with a card nothing else has.
  const files = {};
  for (const f of fs.readdirSync(path.join(H.ROOT, 'examples')).sort()) {
    if (/\.agc$/.test(f)) {
      files['examples/' + f] = fs.readFileSync(path.join(H.ROOT, 'examples', f));
    }
  }

  // The page, opened at an address: the fragment into the menus, a machine
  // built from those, the container the address names loaded into it, and the
  // menus and the address written back from the machine that resulted.
  const open = async (hash) => {
    location.hash = hash;
    readSettings();
    syncMemEnabled();
    // Every argument index.html hands the App, and in the same way: a menu
    // this leaves out is a menu the test cannot see the effect of, and it will
    // pass while the page it stands for does the other thing.
    app = new A.App({ canvas, model: Number(modelSel.value),
                      ramSize: Number(ramSel.value), monitor: monitorSel.value,
                      cards: menuCards(), onStatus: () => {} });
    app.roms = roms;
    app.build();
    if (agcUrl) {
      await app.load(ctx.Uint8Array.from(files[agcUrl]), agcUrl.split('/').pop(),
                     null, urlOverrides());
    }
    syncMenus();
    saveUrl();
    return location.hash;
  };
  // The same container arriving as a file instead: the address cannot name it,
  // so it is not what reopening the address would rebuild.
  const drop = async (name) => {
    agcUrl = '';
    await app.load(ctx.Uint8Array.from(files[name]), name.split('/').pop());
    syncMenus();
    saveUrl();
    return location.hash;
  };
  const fitted = () => Object.keys(app.slots).map((n) => n + ':' + app.slots[n].card);

  const start = () => { modelSel = sel([7, 9]); ramSel = sel([32768, 65536, 131072]);
    psromSel = sel([16, 32, 48, 64, 128, 0]); xramSel = sel([16, 32, 48, 64, 128, 0]);
    xram9Sel = sel([32, 64, 128, 0]);
    mouseSel = sel(['', 'nippel', 'mars', 'mars-rom', 'mm8031']);
    printerSel = sel(['', 'sm6337']);
    kbdSel = sel(['', 'agat', 'pc', 'used']);
    // From AGAT.MONITORS rather than a list written out here, so a monitor
    // added to the table is one this menu already offers. Its first key is
    // MONITOR_DEFAULT, which is what sel() takes as the value to start at.
    monitorSel = sel(Object.keys(A.MONITORS));
    MEM_SEL = { psrom: psromSel, xram: xramSel, xram9: xram9Sel };
    KIND_SEL = { mouse: mouseSel, printer: printerSel }; };

  // --- a machine and no container: everything it is, written out -------------
  start();
  eq('a stock machine says nothing at all', await open(''), '#');
  eq('and is the stock machine', fitted(),
     ['2:psrom', '3:fdd140', '4:xram', '5:fdd840']);

  // The monitor is a standing choice like the memory sizes, and travels the
  // same way: named in the address only where it differs from the default,
  // read back into the menu, and handed to the App that paints with it.
  eq('the monitor is a difference', await open('#monitor=gray'), '#monitor=gray');
  eq('...and reaches the machine that paints',
     [app.monitor, monitorSel.value], ['gray', 'gray']);
  eq('the default monitor is not written out', await open(''), '#');
  eq('...and is the one the machine gets', app.monitor, A.MONITOR_DEFAULT);
  eq('a monitor no menu offers is not a choice', await open('#monitor=sepia'), '#');

  eq('a mouse is a difference', await open('#mouse=nippel'), '#mouse=nippel');
  eq('and is fitted where the Agat-7 leaves room', fitted(),
     ['2:psrom', '3:fdd140', '4:xram', '5:fdd840', '6:mouse-nippel']);
  eq('base RAM is a difference', await open('#ram=128'), '#ram=128');
  eq('so is the other machine', await open('#model=9'), '#model=9');
  eq('a card taken out is a difference', await open('#psrom=0'), '#psrom=0');
  eq('a card put back at its stock size is not',
     await open('#psrom=32'), '#');
  eq('a value no menu offers is not a choice', await open('#mouse=frog'), '#');
  eq('a mouse somewhere else keeps the slot it was given',
     await open('#mouse=nippel:3'), '#mouse=nippel:3');
  eq('...which is where it is fitted',
     A.Machine.slotOfClass(app.slots, 'mouse'), 3);

  // A printer is a card chosen by kind as a mouse is.
  eq('a printer is a difference', await open('#model=9&printer=sm6337'),
     '#model=9&printer=sm6337');
  eq('and is fitted in the slot the Agat-9 has left', fitted(),
     ['2:xram9', '3:printer-sm6337', '5:fdd840', '6:fdd140']);
  eq('...with the ROM the monitor finds a printer by, and that printer\'s cable',
     [app.machine.read(0xc300), app.printerCard().cable.jumpers, app.printerLamp().name],
     [0x18, 0x04, 'СМ6337']);
  eq('the menu says which', printerSel.value, 'sm6337');
  eq('a printer beside a mouse is two cards',
     [await open('#model=9&mouse=nippel&printer=sm6337'), fitted()],
     ['#model=9&mouse=nippel&printer=sm6337',
      ['2:xram9', '3:printer-sm6337', '4:mouse-nippel', '5:fdd840', '6:fdd140']]);
  eq('a printer nobody makes is not a choice', await open('#model=9&printer=laser'),
     '#model=9');
  eq('an Agat-7 takes one too, in the slot it has free',
     [await open('#printer=sm6337'), fitted()],
     ['#printer=sm6337', ['2:psrom', '3:fdd140', '4:xram', '5:fdd840', '6:printer-sm6337']]);
  // Which is the mouse's as well. The mouse keeps it, whichever the address
  // names first, and the address says where the printer went.
  eq('a mouse and a printer on an Agat-7 do not share a slot',
     [await open('#printer=sm6337&mouse=nippel'), fitted()],
     ['#mouse=nippel&printer=sm6337:1',
      ['1:printer-sm6337', '2:psrom', '3:fdd140', '4:xram', '5:fdd840', '6:mouse-nippel']]);
  eq('...and reopen as they were', [await open('#mouse=nippel&printer=sm6337:1'), fitted()[0]],
     ['#mouse=nippel&printer=sm6337:1', '1:printer-sm6337']);
  // A program that looks in one slot only: Word Master drives $C0D0 and
  // nowhere else, and on a stock Agat-7 that is the 840K controller's.
  eq('a printer may be given the slot a program looks in',
     [await open('#printer=sm6337:5'), fitted()],
     ['#printer=sm6337:5', ['2:psrom', '3:fdd140', '4:xram', '5:printer-sm6337']]);
  await open('#model=9&printer=sm6337');
  modelSel.value = '7';
  applyModel();
  eq('a printer follows the machine to where an Agat-7 puts one',
     [location.hash, A.Machine.slotOfClass(app.slots, 'printer')], ['#printer=sm6337', 6]);

  // --- a container the address names -----------------------------------------
  start();
  eq('a container running as it asks says only which container',
     await open('#agc=examples%2Frise-out.agc'), '#agc=examples%2Frise-out.agc');
  eq('an Agat-9 container with a mouse says no more than that',
     await open('#agc=examples%2FKlondike.agc'), '#agc=examples%2FKlondike.agc');
  eq('and is the machine it asked for',
     [app.model, app.ramSize, fitted()],
     [9, 0x20000, ['2:xram9', '4:mouse-mars-rom', '5:fdd840', '6:fdd140']]);

  // A menu touched afterwards, which is the whole point of the diff: what the
  // container says stays out of the address, and what disagrees with it goes in.
  xram9Sel.value = '64';
  applyModel();
  eq('a card changed after a container is a difference and the rest is not',
     location.hash, '#agc=examples%2FKlondike.agc&xram9=64');
  eq('and the container keeps the mouse it named',
     A.Machine.slotOfClass(app.slots, 'mouse'), 4);
  mouseSel.value = '';
  applyModel();
  eq('a mouse taken away has to be said out loud',
     location.hash, '#agc=examples%2FKlondike.agc&xram9=64&mouse=');
  eq('and is gone', A.Machine.slotOfClass(app.slots, 'mouse'), -1);

  // What the page wrote it has to be able to read: the model that says which
  // cards the address may name is the container's, which is not known until
  // the container is.
  eq('an address with a container and an Agat-9 card reopens as written',
     [await open('#agc=examples%2FKlondike.agc&xram9=64'),
      app.slots[A.Machine.slotOfClass(app.slots, 'xram9')].ram >> 10],
     ['#agc=examples%2FKlondike.agc&xram9=64', 64]);
  eq('...and so does one with a printer',
     [await open('#agc=examples%2FTESTKOM9_840.agc&printer=sm6337'),
      A.Machine.slotOfClass(app.slots, 'printer')],
     ['#agc=examples%2FTESTKOM9_840.agc&printer=sm6337', 3]);

  eq('an address may put the container on the other machine',
     await open('#agc=examples%2FKlondike.agc&model=7'),
     '#agc=examples%2FKlondike.agc&model=7');
  eq("where the container's cards go where the Agat-7 puts them", fitted(),
     ['2:psrom', '3:fdd140', '4:xram', '5:fdd840', '6:mouse-mars-rom']);

  // Every container in examples/, which is the whole of what the entry in the
  // program list has to produce: the list links to `#agc=<path>` and clicking
  // one must leave the address exactly there.
  start();
  for (const name of Object.keys(files)) {
    eq(name + ' runs at the address that names it',
       await open('#agc=' + encodeURIComponent(name)),
       '#agc=' + encodeURIComponent(name));
  }

  // --- the same container, dropped -------------------------------------------
  // Nothing in the address will bring it back, so the machine is written out in
  // full rather than left to it.
  start();
  await open('');
  eq('a dropped container writes its machine out',
     await drop('examples/Klondike.agc'), '#model=9&mouse=mars-rom');
  eq('and reopening that address builds the same machine, without the program',
     [await open('#model=9&mouse=mars-rom'), fitted()],
     ['#model=9&mouse=mars-rom',
      ['2:xram9', '4:mouse-mars-rom', '5:fdd840', '6:fdd140']]);

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

// --- the Replay panel --------------------------------------------------------
//
// The page's own functions, lifted by name and clicked on, over a stub document
// and a real machine: the panel is three verbs and a line of prose about a
// take, and every one of them reads something off the App that only a machine
// can supply. A stub App would pass while the page did the other thing.
if (cmd === 'recui') {
  H.loadRoms(ctx).then(recuiCmd).catch(die);
  return;
}

async function recuiCmd(roms) {
  const A = ctx.AGAT;
  const page = fs.readFileSync(path.join(H.ROOT, 'index.html'), 'utf8');
  const grab = (name) => {
    const at = page.indexOf('function ' + name + '(');
    if (at < 0) throw new Error('index.html has no function ' + name);
    let depth = 0;
    for (let j = page.indexOf('{', at); j < page.length; j++) {
      if (page[j] === '{') depth++;
      else if (page[j] === '}' && --depth === 0) return page.slice(at, j + 1);
    }
    throw new Error(name + ' does not close');
  };

  // Counts what is written to it as well as holding it: this panel is redrawn
  // ten times a second while it is up, and an assignment that changes nothing
  // is still an assignment — a node the browser lays out again and an element
  // that flashes in devtools while somebody is trying to read it.
  const el = () => {
    const o = { writes: 0, blurs: 0, attrs: {}, blur() { this.blurs++; },
                setAttribute(k, v) { this.attrs[k] = v; } };
    const held = { className: '', title: '', textContent: '', hidden: true,
                   disabled: false, checked: false };
    Object.keys(held).forEach((k) => {
      Object.defineProperty(o, k, {
        get() { return held[k]; },
        set(v) { held[k] = v; o.writes++; },
        enumerable: true,
      });
    });
    return o;
  };
  global.AGAT = A;                   // the page's own global, for CPU_HZ

  let pass = 0, fail = 0;
  const eq = (what, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; return; }
    fail++;
    console.log('FAIL ' + what + '\n  got  ' + g + '\n  want ' + w);
  };

  // The page's variables the panel touches, and the calls it makes that are
  // somebody else's. Everything here is what index.html has under the same
  // name: a control this leaves out is a control the test cannot see.
  const recEl = el(), recOptsEl = el(), recStartEl = el(), recPlayEl = el();
  const recTakeEl = el(), recAutoEl = el(), recLampEl = el();
  const recFactsEl = el(), recWhenEl = el(), loadOptsEl = el(), loadEl = el();
  let said = [], closed = [], asked = [], answer = true;
  const say = (m, bad) => { said.push((bad ? '! ' : '') + m); };
  // What a replay draws on. A board of its own is keyview.js's business and is
  // tested there; what this has to see is that the page hands it the take's
  // keys at all, and that the rest of the page follows the take too.
  // The buttons are not in this: rise-out's machine has no mouse card, so a
  // take made on it has nothing to press. What they do with one is mouse.js's
  // `btn`, which syncMouseButtons reads rather than counts.
  let flashed = [], layouts = [];
  const kbView = { flash: (c) => flashed.push(c) };
  const syncLayout = () => { layouts.push(m.cyrillic); };
  const syncMouseButtons = () => {};
  const unstick = () => {};
  const closeSaveOpts = () => { closed.push('save'); };
  const closeFiles = () => { closed.push('files'); };
  ctx.confirm = global.confirm = (q) => { asked.push(q); return answer; };

  // A machine to record: rise-out out of the boot, driven through the App's
  // own methods with the frame loop left out. A stub App would pass here while
  // the page did the other thing — every button reads something only a machine
  // can answer.
  const sniffed = await H.sniffFile(ctx, path.join(H.ROOT, 'examples', 'rise-out.agc'));
  const m = H.makeMachine(ctx, roms, { model: 7, agc: sniffed.agc });
  const at = H.mountAll(ctx, m, sniffed);
  m.reset();
  m.bootSlot(at < 0 ? H.fddSlot(m) : at);
  // paused and setPaused are the App's own; running is what start/stop would
  // have set, and the frame loop is this test's to drive through runTo.
  const app = Object.assign(Object.create(A.App.prototype), {
    machine: m, slots: m.slots, ramSize: m.ramSize, running: true, paused: false,
    start() { this.running = !this.paused; }, stop() { this.running = false; },
    onStatus() {},
  });
  app.runTo(m.cpu.cycles + 30e6);

  eval(grab('recClick'));
  eval(grab('closeRec'));
  eval(grab('recRecord'));
  eval(grab('recPlay'));
  eval(grab('recTakeOver'));
  eval(grab('recAuto'));
  eval(grab('stopRec'));
  eval(grab('stopPlay'));
  eval(grab('syncRec'));
  eval(grab('recLength'));
  eval(grab('drawRec'));
  eval(grab('recFacts'));
  eval(grab('put'));
  eval(grab('playedInput'));
  app.onPlayed = playedInput;          // as the App's own options hand it over

  // ---- the panel, with nothing recorded ------------------------------------
  recClick();
  eq('the panel opens over a machine that goes on running, and closes the two that hold',
     [recOptsEl.hidden, recEl.attrs['aria-expanded'], app.paused, closed],
     [false, 'true', false, ['save', 'files']]);
  eq('with nothing to say, nothing to play, nothing to take over from',
     [recFactsEl.textContent, recPlayEl.disabled, recTakeEl.disabled,
      recWhenEl.textContent, recAutoEl.disabled],
     ['nothing recorded yet', true, true, '', true]);
  syncRec();
  eq('and a dark lamp on a button that is only a button',
     [recLampEl.className, recEl.className], ['', 'on']);
  const panel = [recStartEl, recPlayEl, recTakeEl, recAutoEl, recFactsEl,
                 recWhenEl, recLampEl, recEl];
  const writes = () => panel.map((e) => e.writes);
  const quiet = writes();
  syncRec();
  syncRec();
  eq('and two more ticks of it write nothing to the page', writes(), quiet);
  recClick();
  eq('a second click shuts it', [recOptsEl.hidden, app.paused], [true, false]);

  // ---- a take --------------------------------------------------------------
  recClick();
  await recRecord();
  eq('Record leaves the panel up — it is where the take is finished — and says so',
     [recOptsEl.hidden, app.paused, !!app.recorder, said.length], [false, false, true, 1]);
  syncRec();
  eq('the lamp goes red', recLampEl.className, 'rec');

  const from = m.cpu.cycles;
  app.runTo(from + 1e6);
  app.key(0xa0);
  app.runTo(from + 3e6);
  said = [];
  eq('the panel offers to finish while a take is being made',
     [recStartEl.textContent, recStartEl.title], ['■ Finish', 'Finish the recording']);
  recRecord();
  eq('the panel stops the take, and says how much of one it is',
     [!!app.recorder, said], [false, ['recorded 0:03, 1 input']]);
  eq('which is a take with its inputs and the moment it was made',
     [app.recording.events.length, app.recording.stopped, app.recording.wall > 0],
     [1, 'user', true]);
  syncRec();
  eq('the lamp goes cyan for a take there is', recLampEl.className, 'have');
  eq('and the panel now has something to play, and something to say about it',
     [recFactsEl.textContent, recPlayEl.disabled,
      /^recorded /.test(recWhenEl.textContent), recAutoEl.disabled],
     ['0:03, 1 input', false, true, false]);

  // ---- picked up where it ends, in silence ---------------------------------
  asked = [];
  await recRecord();
  eq('Record where the take ends continues it, and asks nothing',
     [asked, !!app.recorder, app.recorder.events.length], [[], true, 2]);
  eq('the join is written into the stream, with the moment on it',
     [app.recorder.events[1][1], app.recorder.events[1][2] > 0], ['x', true]);
  app.runTo(m.cpu.cycles + 1e6);
  app.key(0xa0);
  stopRec('user');
  eq('and the take is now the longer one', app.recording.events.length, 3);
  eq('which says when it was added to', /last added to /.test(recWhenEl.textContent), true);

  // ---- what the page draws while one runs ----------------------------------
  // A take with one of each in it, played into the page: a replay reaches the
  // machine without touching a control, so everything drawn from a control has
  // to be told. The keys are the visible half — a board that stays dark
  // through a replay is a keyboard the take appears not to be using.
  await recRecord();
  app.key(0xc1);
  app.setLayout(true);
  app.runTo(m.cpu.cycles + 1e6);
  stopRec('user');
  const typed = app.recording.events.filter((e) => e[1] === 'k').map((e) => e[2]);
  await recPlay();
  for (let i = 0; i < 400 && app.player; i++) app.runTo(m.cpu.cycles + 333331);
  eq('a replay flashes every key it types, and the layout follows the take',
     [flashed, layouts, m.cyrillic], [typed, [true], true]);

  // ---- played back ---------------------------------------------------------
  said = [];
  await recPlay();
  eq('Play starts the replay and stays up with it',
     [recOptsEl.hidden, !!app.player, app.paused, said.length], [false, true, false, 1]);
  syncRec();
  eq('the lamp goes green', recLampEl.className, 'play');
  app.runTo(m.cpu.cycles + 2e6);
  drawRec();
  // The take's own line stays, and where the replay has got to is added to it:
  // 23% means nothing without the length it is 23% of.
  eq('the panel offers to take over from a replay that is still running',
     [app.paused, recTakeEl.disabled,
      /^\d+:\d\d, \d+ inputs ▶ \d+:\d\d \d+%$/.test(recFactsEl.textContent)],
     [false, false, true]);
  // Play is live while one is running, and starts the take again from the top:
  // a replay is the take read out, and reading it out again costs it nothing.
  eq('Play is still offered, as a way to start it again',
     [recPlayEl.disabled, recPlayEl.textContent], [false, '↻ Play']);
  await recPlay();
  eq('and it does start again from the take\'s first cycle',
     [m.cpu.cycles, !!app.player], [app.recording.cycles, true]);
  app.runTo(m.cpu.cycles + 2e6);
  said = [];
  recTakeOver();
  eq('Take over stops the replay and says so', [!!app.player, said], [false, ['taken over']]);

  // ---- picked up in the middle, which throws the rest away -----------------
  // A take that arrived in a container is the case that matters here: opening
  // one builds a machine and fills drives, and every one of those is a machine
  // change the take knows nothing about. Playing it puts the take's own
  // machine back, which is what makes the replay a place to record from.
  app.sinceTake = 5;                   // as a container's load leaves it
  await recPlay();
  app.runTo(m.cpu.cycles + 1e6);
  eq('a replay stands on the take, whatever the machine did before it',
     app.canExtend(), true);

  asked = [];
  answer = false;
  await recRecord();
  eq('Record mid-take asks before throwing the rest away, and takes no for an answer',
     [asked.length, /remaining \d+%/.test(asked[0]), !!app.recorder], [1, true, false]);
  answer = true;
  asked = [];
  const was = app.recording.events.length;
  await recRecord();
  eq('and on yes it picks the take up there, the tail gone',
     [asked.length, !!app.recorder, app.recorder.events.length < was + 1], [1, true, true]);
  stopRec('user');

  // ---- and one played all the way out --------------------------------------
  // The end of a replay is where the take ends, not where the frame it ended
  // in ends: the machine is held on that exact cycle, and Record there is the
  // take's own continuation with nothing to throw away and nothing to ask.
  // A take whose last input is well before its end, which is the ordinary
  // shape of one: play, then stop a few seconds later. A take that stops on
  // its own last event runs out exactly where the event lands however the run
  // loop is written, and proves nothing about where a replay stops.
  await recRecord();
  app.key(0xa0);
  app.runTo(m.cpu.cycles + 2e6);
  stopRec('user');

  await recPlay();
  // In chunks that land nowhere near the end of it: a run that stopped where
  // the frame stopped would hold the machine a chunk's worth past the take,
  // and with round numbers that overshoot is invisible.
  for (let i = 0; i < 200 && app.player; i++) app.runTo(m.cpu.cycles + 333331);
  eq('a replay runs out on the take\'s own last cycle, and holds there',
     [m.cpu.cycles - app.recording.ended, app.paused, !!app.player],
     [0, true, false]);
  asked = [];
  await recRecord();
  eq('and Record there continues it without a question',
     [asked, !!app.recorder, app.recorder.cycles], [[], true, app.recording.cycles]);
  stopRec('user');

  // Let go of the pause and the machine runs on by itself. Nothing has been
  // typed at it, so it is still the take's machine and the take can still be
  // picked up — the clock being past the end is not what decides.
  app.setPaused(false);
  app.runTo(m.cpu.cycles + 1234567);
  eq('a machine let run on past the take is still on it', app.canExtend(), true);
  asked = [];
  await recRecord();
  eq('and Record there asks nothing either', [asked, !!app.recorder], [[], true]);
  stopRec('user');

  // ---- and a machine that has wandered off the take ------------------------
  // Standing inside the take is not enough: the machine has to have got there
  // by the take's own doing. One key of your own and everything after it is a
  // different session, whatever the clock says.
  await recPlay();
  app.runTo(m.cpu.cycles + 1e6);
  recTakeOver();
  eq('taken over mid-take, the machine is still on it', app.canExtend(), true);
  app.key(0xc1);
  eq('and one key of your own is enough to be off it', app.canExtend(), false);
  asked = [];
  await recRecord();
  eq('so Record asks about the whole thing',
     [asked, !!app.recorder], [['Discard and override the entire recording?'], true]);
  stopRec('user');

  // ---- taken over, and then thought about ---------------------------------
  // A take-over is a moment and Record is a click some seconds later, and the
  // machine runs live in between. Those seconds are not part of the take, so
  // where it gets picked up is where the replay stopped and not where the
  // clock has got to — the take is cut at the one and the events after it are
  // gone, whatever the clock says.
  await recRecord();
  for (let i = 0; i < 6; i++) { app.runTo(m.cpu.cycles + 1e6); app.key(0xa0 + i); }
  app.runTo(m.cpu.cycles + 1e6);
  stopRec('user');
  const whole = app.recording.events.length;

  await recPlay();
  app.runTo(m.cpu.cycles + 1e6);        // a fifth of the way in
  recTakeOver();
  const tail = Math.round(app.tailOfTake() * 100);
  // Long enough to leave the take behind entirely: the clock is what used to
  // decide, and past the end it would have kept every event and asked nothing.
  app.runTo(app.recording.ended + 5e6);
  eq('a machine taken over and left running is still where it was taken over',
     [app.canExtend(), Math.round(app.tailOfTake() * 100)], [true, tail]);
  asked = [];
  await recRecord();
  eq('so Record still asks about the tail, and drops it',
     [asked.length, /remaining \d+%/.test(asked[0]), app.recorder.events.length < whole],
     [1, true, true]);
  // The seconds it spent running on are inside the take now, and they are the
  // take's own: nothing went in, so a replay reproduces them by running the
  // same distance with nothing going in.
  eq('and the join is stamped where the clock is, not where the take was cut',
     app.recorder.last, m.cpu.cycles);
  stopRec('user');

  // ---- autoplay ------------------------------------------------------------
  recAutoEl.checked = true;
  const blurs = recAutoEl.blurs;
  recAuto();
  eq('the checkbox is the take\'s own field, so it travels with the container',
     app.recording.autoplay, true);
  // An <input> holding focus is where keys stop reaching the machine, and the
  // machine behind this panel is running.
  eq('and it does not keep the focus', recAutoEl.blurs, blurs + 1);
  recAutoEl.checked = false;
  recAuto();
  eq('and clears again', !!app.recording.autoplay, false);

  // ---- what a take that ended by itself says -------------------------------
  app.recording.stopped = 'write';
  drawRec();
  eq('a take cut short by a disk write says which',
     /— stopped by a disk write$/.test(recFactsEl.textContent), true);
  app.recording.stopped = 'machine';
  drawRec();
  eq('and one cut short by a reset',
     /— stopped by a reset$/.test(recFactsEl.textContent), true);

  // ---- nothing to play -----------------------------------------------------
  app.recording = null;
  said = [];
  await recPlay();
  eq('playing nothing is refused, in a sentence', said, ['! nothing recorded']);

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

// --- a session recorded and played back --------------------------------------
//
// The claim a recording makes is that the machine is a function of its state
// and its inputs: put the same bytes in the same registers on the same cycles
// and the same program runs. So record a session — keys at cycles nobody chose
// for being round — play it back into a machine built from scratch, and require
// the two to agree on the clock, the screen and every byte of RAM.
//
// The replay runs in chunks of a different size than the recording did, and the
// cycle each input lands on is checked against the stamp it was recorded with.
// Both halves are needed: the mistake worth catching is an input applied at the
// end of whatever chunk it fell in rather than on its cycle, and a game that
// polls the keyboard hides that for a long time.
//
// A third machine runs the same distance with no inputs at all. If it agreed
// with the other two the keys would not be reaching the program and the whole
// exercise would be measuring nothing.
if (cmd === 'record') {
  H.loadRoms(ctx).then(recordCmd).catch(die);
  return;
}

async function recordCmd(roms) {
  const A = ctx.AGAT;
  const target = rest[0] || path.join(H.ROOT, 'examples', 'rise-out.agc');
  const sniffed = await H.sniffFile(ctx, target);
  const model = flags.model ? Number(flags.model) : (H.modelOf(sniffed) || 9);
  // Long enough to be out of the boot and into the program: a recording made
  // while a disk is still loading records nothing anybody typed.
  const per = Number(flags.per) || 30e6;

  // The App's own methods over a machine, with the frame loop left out: the
  // recorder, the player and runTo are what is being tested, and rAF is not
  // here. `machine` and `slots` are what state.js asks of an App.
  const open = () => {
    const m = H.makeMachine(ctx, roms, { model: model, agc: sniffed.agc });
    const at = H.mountAll(ctx, m, sniffed);
    m.reset();
    m.bootSlot(at < 0 ? H.fddSlot(m) : at);
    return Object.assign(Object.create(A.App.prototype), {
      machine: m, slots: m.slots, ramSize: m.ramSize, running: true,
      start() {}, stop() {}, onStatus() {},
    });
  };

  let bad = 0;
  const same = (what, x, y) => {
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    bad++;
    console.log('DIFFERS    ' + what + '\n  recorded ' + JSON.stringify(x) +
                '\n  replayed ' + JSON.stringify(y));
  };
  const check = (what, ok) => {
    if (ok) return;
    bad++;
    console.log('FAILED     ' + what);
  };

  // Where the keys go and what they are: offsets nobody would pick as a frame
  // boundary, and the game's own controls.
  const script = [
    [0.37, '_'], [1.9, '→'], [2.13, '→'], [2.9, '↑'], [4.05, '←'],
    [5.5, '_'], [6.61, '↓'], [7.02, '→'],
  ];
  const span = 9e6;

  const a = open();
  a.runTo(a.machine.cpu.cycles + per);         // up out of the boot and playing
  await a.startRecording({ name: 'test' });
  const from = a.machine.cpu.cycles;
  // The status line is the only thing that says a take is being made: it is
  // repainted twice a second off describe(), so anything said once at the
  // button is gone before it can be read.
  a.runTo(from + 2.04e6);
  const line = (app) => app.describe().map((b) => b.text || b);
  check('the line says a take is being made', line(a).pop() === '● rec 0:02');
  for (const [at, key] of script) {
    a.runTo(from + Math.round(at * 1e6));
    a.key(H.keyCode(key));
  }
  a.runTo(from + span);
  const rec = a.stopRecording();

  // Played back into a machine that has never seen any of it, in chunks that
  // line up with nothing.
  const b = open();
  await b.startPlaying(rec);
  // Where each input actually lands. A program is a blunt instrument for this:
  // rise-out polls the latch, so a key delivered late still reaches it on the
  // same poll. Measured — a player that does not stop the run loop on its next
  // event delivers these eight up to 92000 cycles late and the machine still
  // ends on the same PC with the same RAM. The stamps are what catch it.
  const landed = [];
  const inject = b.player.inject;
  b.player.inject = function (kind, x, y) {
    landed.push(b.machine.cpu.cycles);
    return inject.call(this, kind, x, y);
  };
  const chunks = [17000, 350000, 4321, 1200000, 99999];
  let midway = '';
  for (let i = 0; b.machine.cpu.cycles < rec.ended && i < 4000; i++) {
    b.runTo(Math.min(rec.ended, b.machine.cpu.cycles + chunks[i % chunks.length]));
    if (!midway && b.player && b.player.at() > 0.4) midway = line(b).pop();
  }
  check('and says how far into a replay it is', /^▶ 4\d%$/.test(midway));
  check('a replay that runs out leaves the machine held, as Pause would',
        b.paused === true && b.player === null);

  // And the same distance with nothing typed at all.
  const c = open();
  c.runTo(c.machine.cpu.cycles + per + span);

  const regs = (app) => {
    const m = app.machine;
    return [m.cpu.cycles, m.cpu.pc, m.cpu.a, m.cpu.x, m.cpu.y, m.cpu.s, m.cpu.p,
            m.rasterLine, m.kbdLatch];
  };
  // The screen as a number, because a game is in graphics and dumpText only
  // reads the text page: every pixel the video controller would put out.
  const video = new A.Video(model === 7 ? roms.font7 : roms.font9,
                            A.monitorPalette(), { m0: model === 7 ? 0x80 : 0x40 });
  const shot = (app) => {
    video.render(app.machine);
    let h = 2166136261;
    for (let i = 0; i < video.idx.length; i++) {
      h = Math.imul(h ^ video.idx[i], 16777619);
    }
    return (h >>> 0).toString(16);
  };
  const ramDiff = (x, y) => {
    for (let i = 0; i < x.machine.ram.length; i++) {
      if (x.machine.ram[i] !== y.machine.ram[i]) return i;
    }
    return -1;
  };

  console.log('image      ' + path.basename(target) + '  (' + sniffed.kind + ')');
  console.log('recorded   ' + rec.events.length + ' events over ' +
              ((rec.ended - rec.cycles) / 1.02e6).toFixed(1) + ' s, stopped: ' +
              rec.stopped);
  console.log('snapshot   ' + Math.round(JSON.stringify(rec.state).length / 1024) +
              'K at ' + hex(rec.state.cpu.pc));

  // The stamps the recording carries, as absolute cycles, against where the
  // replay put them. Late by up to an instruction is the honest answer — the
  // run loop stops on the cycle and the 6502 was in the middle of something —
  // and early is not an answer at all.
  const want = [];
  let at = rec.cycles;
  for (const e of rec.events) { at += e[0]; want.push(at); }
  const late = landed.map((c, i) => c - want[i]);
  check('every input was played back', landed.length === want.length);
  check('none of them early', late.every((n) => n >= 0));
  check('none of them more than an instruction late, whatever the chunking',
        late.every((n) => n <= 7));
  console.log('landed     ' + late.length + ' inputs, ' +
              Math.max(0, ...late) + ' cycles late at worst');

  same('the clock and the registers', regs(a), regs(b));
  same('the screen', shot(a), shot(b));
  check('RAM, byte for byte', ramDiff(a, b) < 0);
  check('the replay ran to the end of the recording', !b.player);
  check('a session with no keys in it goes somewhere else',
        shot(c) !== shot(a) || ramDiff(a, c) >= 0);

  // The doors are shut while a replay runs: a key pressed then is a key the
  // machine never sees, or a take-over nobody asked for.
  const d = open();
  await d.startPlaying(rec);
  const latch = d.machine.kbdLatch;
  d.key(0x41);
  d.mouseButtons(3);
  check('a key pressed during a replay does not reach the machine',
        d.machine.kbdLatch === latch);

  // And a write ends a take, because the disk a replay would find is the disk
  // as it stands now and not as it stood when this began.
  const e = open();
  await e.startRecording();
  e.runTo(e.machine.cpu.cycles + 10000);
  const media = e.machine.cards[H.fddSlot(e.machine)]
    ? e.machine.cards[H.fddSlot(e.machine)].mediaAt(0) : null;
  const disk = media || (function () {
    for (let n = 0; n < 8; n++) {
      const card = e.machine.cards[n];
      if (card && card.mediaAt && card.mediaAt(0)) return card.mediaAt(0);
    }
    return null;
  })();
  check('a disk to write to', !!disk);
  if (disk) {
    disk.markWritten(0);
    e.runTo(e.machine.cpu.cycles + 10000);
    check('a write ends the take', e.recorder === null &&
          e.recording.stopped === 'write');
  }

  // Out through the container and back. A take is only useful if it survives
  // being written to a file, so the one that plays here is the one a save
  // wrote and a load read — packed snapshot, relative stamps and all.
  const text = await A.agc.build({
    title: 'a take', model: model, ram: a.machine.ramSize >> 10,
    recordings: [rec],
    media: [{ name: 'disk', bytes: (sniffed.agc ? sniffed.agc.media[0].bytes
                                                : sniffed.payload) }],
  });
  const back = await A.agc.parse(Buffer.from(text, 'utf8'), 'take.agc');
  check('the container carries the take', (back.recordings || []).length === 1);
  const f = open();
  await f.startPlaying(back.recordings[0]);
  while (f.machine.cpu.cycles < rec.ended && f.player) {
    f.runTo(Math.min(rec.ended, f.machine.cpu.cycles + 250000));
  }
  // The editor's path over the same file: respec is what carries a field no
  // editor touches, and a take is now one of those.
  const edited = await A.agc.parse(Buffer.from(await A.agc.build(
    Object.assign(A.agc.respec(back), { title: 'renamed' })), 'utf8'), 'edited.agc');
  check('an edit carries the take through',
        (edited.recordings || []).length === 1 &&
        edited.recordings[0].events.length === rec.events.length);

  same('a take read back out of a container', regs(a), regs(f));
  check('...down to the RAM', ramDiff(a, f) < 0);
  console.log('container  ' + Math.round(text.length / 1024) + 'K with the take in it');

  // A take belongs to the program it is of. Through a real App, because it is
  // the load path that has to drop it and nothing shorter stands for that.
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ createImageData: () => ({ data: [] }),
                         putImageData: () => {} }),
  };
  ctx.requestAnimationFrame = () => {};
  const bytes = (f) => ctx.Uint8Array.from(
    fs.readFileSync(path.join(H.ROOT, 'examples', f)));
  const page = new A.App({ canvas, model: 7, onStatus() {} });
  page.roms = roms;
  page.build();
  await page.load(bytes('rise-out.agc'), 'rise-out.agc');
  page.recording = rec;
  await page.load(bytes('snake.agc'), 'snake.agc');
  check('another program clears the take', page.recording === null);

  // And the page's own two ends of it: a container arrives carrying a take, and
  // Save writes back the one the session holds.
  await page.load(ctx.Uint8Array.from(Buffer.from(text, 'utf8')), 'take.agc');
  check('a container brings its take in',
        !!page.recording && page.recording.events.length === rec.events.length);
  const saved = await A.agc.parse(
    Buffer.from(await page.toAgc(), 'utf8'), 'saved.agc');
  check('and Save writes it back out', (saved.recordings || []).length === 1);

  // Saving in the middle of a take writes the take as it stands. Writing the
  // one before it instead would look like the button had failed.
  await page.startRecording();
  page.runTo(page.machine.cpu.cycles + 100000);
  page.key(0xc1);
  const mid = await A.agc.parse(
    Buffer.from(await page.toAgc(), 'utf8'), 'mid.agc');
  check('a save made mid-take writes the take so far',
        (mid.recordings || []).length === 1 && mid.recordings[0].events.length === 1);

  console.log(bad ? 'DIVERGED' : 'OK - in step');
  process.exit(bad ? 1 : 0);
}

// A snapshot is only worth anything if the machine it restores goes on running
// the same program the same way, and two machines that agree at the moment of
// the restore and disagree a second later is exactly the failure this can have.
// So: boot one, run it, save it, restore into a second, and then run *both* the
// same distance again and require them to still agree — on the clock, on the
// screen, and on every byte of RAM.
//
// The disk is not in a snapshot — a container carries what was written to it as
// patches instead — so the media is copied across by hand here, which is what
// the container does by another route and what leaves this measuring the state
// machinery alone.
if (cmd === 'state') {
  H.loadRoms(ctx).then(stateCmd).catch(die);
  return;
}

async function stateCmd(roms) {
  const A = ctx.AGAT;
  const target = rest[0];
  const cycles = Number(rest[1] || 40e6);
  if (!target) die('need an image');
  const sniffed = await H.sniffFile(ctx, target);
  const model = flags.model ? Number(flags.model) : (H.modelOf(sniffed) || 9);
  const agc = sniffed.agc;
  const build = () => {
    const m = H.makeMachine(ctx, roms, { model: model, agc: agc });
    const at = H.mountAll(ctx, m, sniffed);
    let slot = at < 0 ? H.fddSlot(m) : at;
    if (flags.slot) slot = Number(flags.slot);
    m.reset();
    if (!flags.cold) m.bootSlot(slot);
    return { m, slot };
  };
  const run = (m, n) => {
    const end = m.cpu.cycles + n;
    while (m.cpu.cycles < end && !m.cpu.halted) m.cpu.step();
  };
  // `slots` beside `machine` is the whole of what state.js asks of an App, so a
  // two-field stand-in does here as it does for writeBack.
  const app = (m) => ({ machine: m, slots: m.slots });

  const a = build();
  run(a.m, cycles);
  const saved = await A.state.save(app(a.m));
  const text = JSON.stringify(saved);

  const b = build();
  const media = a.m.cards[a.slot] && a.m.cards[a.slot].media;
  if (media) {
    b.m.cards[b.slot].media.bytes.set(media.bytes);
    if (media.attrs) b.m.cards[b.slot].media.attrs.set(media.attrs);
  }
  await A.state.restore(app(b.m), JSON.parse(text));

  console.log('image      ' + path.basename(target) + '  (' + sniffed.kind + ')' +
              (agc ? '  .agc "' + agc.title + '"' : ''));
  console.log('machine    Agat-' + model + ', boot slot ' + a.slot);
  console.log('saved      ' + Math.round(text.length / 1024) + 'K at ' +
              hex(saved.cpu.pc) + ', ' + (saved.cycles / 1.02e6).toFixed(2) + ' s in');

  let bad = 0;
  const same = (what, x, y) => {
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    bad++;
    console.log('DIFFERS    ' + what + '\n  saved   ' + JSON.stringify(x) +
                '\n  restored ' + JSON.stringify(y));
  };
  const shot = (m) => A.Video.dumpText(m);
  const regs = (m) => [m.cpu.cycles, m.cpu.pc, m.cpu.a, m.cpu.x, m.cpu.y,
                       m.cpu.s, m.cpu.p, m.rasterLine];
  same('the machine it came back as', regs(a.m), regs(b.m));
  same('the screen it came back with', shot(a.m), shot(b.m));

  // And then the half that only running can answer.
  run(a.m, cycles);
  run(b.m, cycles);
  same('the machine after another ' + (cycles / 1.02e6).toFixed(1) + ' s',
       regs(a.m), regs(b.m));
  same('the screen after it', shot(a.m), shot(b.m));
  let ram = -1;
  for (let i = 0; i < a.m.ram.length; i++) {
    if (a.m.ram[i] !== b.m.ram[i]) { ram = i; break; }
  }
  if (ram >= 0) {
    bad++;
    console.log('DIFFERS    RAM, first at ' + hex(ram, 5) + ': ' +
                hex(a.m.ram[ram], 2) + ' vs ' + hex(b.m.ram[ram], 2));
  }
  console.log('pc         ' + hex(a.m.cpu.pc) + ' both');
  console.log(bad ? 'DIVERGED' : 'OK - in step');
  process.exit(bad ? 1 : 0);
}

// --- everything else boots a machine ----------------------------------------

const target = rest[0];
const cycles = Number(rest[1] || 40e6);
if (!target) { console.error('need an image'); process.exit(2); }

H.loadRoms(ctx).then(async (roms) => {
  const sniffed = await H.sniffFile(ctx, target);
  const model = flags.model ? Number(flags.model) : (H.modelOf(sniffed) || 9);
  const agc = sniffed.agc;
  const m = H.makeMachine(ctx, roms, { model: model, agc: agc });
  const at = H.mountAll(ctx, m, sniffed);
  let slot = at < 0 ? H.fddSlot(m) : at;
  if (flags.slot) slot = Number(flags.slot);
  // The page makes this a click on the drive. Nothing writes until it happens,
  // so a `write` run that forgot it would report an honest but useless nothing.
  if (cmd === 'write') {
    const disk = m.cards[slot];
    if (!disk || !disk.media) { console.error('no disk in slot ' + slot); process.exit(2); }
    disk.media.locked = false;
  }

  const seen = [];
  const pages = new Float64Array(256);
  if (cmd === 'trace') {
    let n = 0;
    m.trace = (rw, a, v, pc) => {
      if (n++ < 4000) seen.push(rw + ' ' + hex(a) + ' = ' + hex(v, 2) + '  pc=' + hex(pc));
    };
  }
  if (cmd === 'pages') {
    const orig = ctx.AGAT.Machine.prototype.write;
    m.write = function (a, v) { if (a < 0xc000) pages[a >> 8]++; orig.call(m, a, v); };
  }

  m.reset();
  if (!flags.cold) m.bootSlot(slot);
  // A container may carry the machine it was saved in the middle of, and then
  // this runs on from there rather than from the boot ROM — the same thing the
  // page does, so that what a tool reports is what a browser would show.
  const resumed = flags.cold ? '' : await H.resume(ctx, m, agc);

  const cpu = m.cpu;
  const end = cpu.cycles + cycles;
  // Keys go in before the watchdog below, because a program sitting at a prompt
  // is spinning on the keyboard and that is exactly what the watchdog calls
  // stuck. Nothing is typed unless --keys asked for it.
  if (flags.keys) {
    const per = Number(flags.per || 4e6);
    const run = (n) => { const e = cpu.cycles + n; while (cpu.cycles < e && !cpu.halted) cpu.step(); };
    run(per * 2);
    for (const c of flags.keys) { m.keyDown(H.keyCode(c)); run(per); }
  }
  let lastPC = -1, stuck = 0, stuckAt = -1;
  while (cpu.cycles < end && !cpu.halted) {
    cpu.step();
    if (cpu.pc === lastPC) { if (++stuck > 200000) { stuckAt = cpu.pc; break; } }
    else { stuck = 0; lastPC = cpu.pc; }
  }

  console.log('image      ' + path.basename(target) + '  (' + sniffed.kind + ')' +
              (agc ? '  .agc "' + agc.title + '"' : ''));
  console.log('machine    Agat-' + model + (flags.cold ? ', cold start' : ', boot slot ' + slot) +
              (flags.irq ? ', irq ' + flags.irq : ''));
  if (resumed) console.log('state      ' + resumed);
  console.log('cycles     ' + cpu.cycles + ' (' + (cpu.cycles / 1.02e6).toFixed(2) + ' s)');
  console.log('pc         ' + hex(cpu.pc) + '   a=' + hex(cpu.a, 2) + ' x=' + hex(cpu.x, 2) +
              ' y=' + hex(cpu.y, 2) + ' s=' + hex(cpu.s, 2) + ' p=' + hex(cpu.p, 2));
  if (cpu.halted) console.log('HALTED     illegal opcode ' + hex(cpu.jamOpcode, 2) + ' at ' + hex(cpu.jamPC));
  if (stuckAt >= 0) console.log('SPINNING   tight loop at ' + hex(stuckAt));
  const card = m.cards[slot];
  if (card && card.hasDisk && card.hasDisk()) {
    console.log('disk head  track ' + card.track + ', byte ' + card.pos);
  }

  if (cmd === 'write') {
    const media = m.cards[slot].media;
    const tracks = [];
    for (let t = 0; t < media.tracks; t++) if (media.written[t]) tracks.push(t);
    console.log('written    ' + (tracks.length ? 'tracks ' + tracks.join(' ') : 'nothing'));
    // The save path itself, with no App around it: writeBack reads the disk it
    // is handed — the file as it arrived, and the media a drive has been
    // writing to — and nothing else. A container is unwrapped by sniffFile, so
    // its packed bytes are what a save writes back.
    const from = sniffed.agc && sniffed.agc.media[0];
    const disk = {
      name: from ? from.name : path.basename(target),
      bytes: from ? from.bytes : new ctx.Uint8Array(fs.readFileSync(target)),
      patches: from ? from.patches : [],
      kind: sniffed.kind,
      offset: sniffed.offset || 0,
      prodos: !!sniffed.prodos,
      media: media,
    };
    const back = ctx.AGAT.App.prototype.writeBack.call({ machine: m }, disk);
    const off = disk.offset;
    console.log('save       ' + back.name + ', ' +
                (back.name === disk.name
                   ? back.patches.length + ' patch' + (back.patches.length === 1 ? '' : 'es')
                   : 'as nibbles — a track would not decode back to sectors'));
    for (const p of back.patches.slice(0, 24)) {
      const n = p.bytes.length;
      const per = { dsk140: 4096, dsk840: 21 * 256 }[sniffed.kind];
      const where = per
        ? '  T' + Math.floor((p.at - off) / per) +
          ' S' + Math.floor(((p.at - off) % per) / 256) : '';
      console.log('  at ' + String(p.at).padStart(7) + '  ' + String(n).padStart(4) +
                  ' bytes' + where);
    }
    if (back.patches.length > 24) console.log('  … ' + (back.patches.length - 24) + ' more');
  }
  if (cmd === 'io') {
    console.log('--- $C0xx accesses ---');
    for (const k of Object.keys(m.ioSeen).sort()) {
      console.log('  ' + k[0] + ' $' + k.slice(1).toUpperCase() + '  ' + m.ioSeen[k]);
    }
  }
  if (cmd === 'trace') console.log(seen.join('\n'));
  if (cmd === 'pages') {
    const rows = [];
    for (let p = 0; p < 256; p++) if (pages[p]) rows.push([p, pages[p]]);
    rows.sort((a, b) => b[1] - a[1]);
    console.log('--- busiest pages ---');
    for (const r of rows.slice(0, 20)) console.log('  ' + hex(r[0] * 256) + '  ' + r[1]);
  }
}).catch((e) => { console.error(e); process.exit(1); });
