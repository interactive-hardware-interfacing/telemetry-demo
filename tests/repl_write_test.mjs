// repl_write_test.mjs — ReplDevice.writeText against a stand-in board.
//
// The board's raw REPL is replaced by a real Python process working in a temp
// folder, so the exact Python the page sends (open, f.write chunks, verify,
// remove + rename) runs for real. Checks that a good write lands, and that a
// write which dies half way or arrives corrupted leaves the old code.py as it
// was, with no temp file behind.
//   node tests/repl_write_test.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReplDevice } from '../js/device/repl-device.js';

const here = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (ok, what) => { console.log((ok ? '  ok    ' : '  FAIL  ') + what); if (!ok) failures++; };

// One Python process per board: reads length-prefixed code blocks, runs them in one
// namespace (so `f` survives between blocks like on the board), answers with stdout/stderr.
const BOARD_PY = String.raw`
import sys, io, json, os, traceback, contextlib
os.chdir(sys.argv[1]); g = {}
inp = sys.stdin.buffer
while True:
    n = inp.readline()
    if not n: break
    code = inp.read(int(n)).decode()
    out, err = io.StringIO(), ''
    try:
        with contextlib.redirect_stdout(out): exec(code, g)
    except Exception:
        err = traceback.format_exc()
    sys.stdout.write(json.dumps({'out': out.getvalue(), 'err': err}) + '\n'); sys.stdout.flush()
`;

function fakeBoard(dir, { failOnWrite = 0, corrupt = false } = {}) {
  const py = spawn('python3', ['-I', '-c', BOARD_PY, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  let pending = [], buf = '';
  py.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); pending.shift()(JSON.parse(line)); } });
  const run = code => new Promise(res => { pending.push(res); const b = Buffer.from(code); py.stdin.write(b.length + '\n'); py.stdin.write(b); });
  let writes = 0;
  const repl = {
    async exec(code, { soft = false } = {}) {
      if (code.startsWith('f.write(')) {
        writes++;
        if (failOnWrite && writes === failOnWrite) throw new Error('timeout waiting for "OK" (cable pulled)');
        if (corrupt && writes === 1) code = code.replace("b'", "b'X");      // one byte too many, wrong CRC
      }
      const { out, err } = await run(code);
      if (err && !soft) throw new Error(err.trim().split('\n').pop());
      return { out, err };
    },
    async exitRaw() {},
  };
  return { repl, stop: () => py.stdin.end() };
}

async function scenario(name, opts, expectOk) {
  const dir = mkdtempSync(join(tmpdir(), 'board-'));
  writeFileSync(join(dir, 'code.py'), 'print("old firmware")\n');
  const board = fakeBoard(dir, opts);
  const dev = new ReplDevice({ close: async () => {} }, () => {});
  dev.repl = board.repl;
  const text = readFileSync(join(here, '..', 'firmware', 'bridge', 'code.py'), 'utf8') + '# ' + "quote ' backslash \\ é\n";
  let error = null;
  try { await dev.writeText('code.py', text, () => {}); } catch (e) { error = e; }
  const now = readFileSync(join(dir, 'code.py'), 'utf8');
  console.log(name);
  if (expectOk) {
    check(!error, 'write succeeds' + (error ? ': ' + error.message : ''));
    check(now === text, 'code.py on the board is byte-for-byte what was sent');
  } else {
    check(!!error, 'write reports the failure' + (error ? ` (${error.message.slice(0, 70)}…)` : ''));
    check(now === 'print("old firmware")\n', 'the old code.py is untouched');
  }
  check(!existsSync(join(dir, 'code.py.tmp')), 'no code.py.tmp left behind');
  board.stop(); rmSync(dir, { recursive: true, force: true });
}

await scenario('good write', {}, true);
await scenario('cable pulled on the 3rd chunk', { failOnWrite: 3 }, false);
await scenario('corrupted on the wire (CRC mismatch)', { corrupt: true }, false);
console.log(failures ? `\n${failures} failure(s)` : '\nall write checks passed');
process.exit(failures ? 1 : 0);
