// settings_test.mjs — what the Firmware tab may write into code.py.
// Stored settings (localStorage is shared by every page on the origin) must
// never put anything but a 0..255 integer into MAGIC / NODE_ID, and the Wi-Fi
// password line must stay a single Python string literal.
//   node tests/settings_test.mjs
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const store = {};
globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
globalThis.document = { activeElement: null };
const { createIdent, sanitizeIdent } = await import('../js/ident.js');
const { patchApPassword, validPassword, randomPassword } = await import('../js/wifi-ap.js');

let failures = 0;
const check = (ok, what) => { console.log((ok ? '  ok    ' : '  FAIL  ') + what); if (!ok) failures++; };
const fw = readFileSync(new URL('../firmware/bridge/code.py', import.meta.url), 'utf8');
const lines = (t, name) => t.split('\n').filter(l => l.startsWith(name));
const value = (t, name) => (lines(t, name + ' =')[0] || '').replace(/#.*$/, '').trim();   // 'MAGIC = 0xA5'
const compiles = src => { try { execFileSync('python3', ['-I', '-c', 'import sys; compile(sys.stdin.read(), "code.py", "exec")'], { input: src, stdio: ['pipe', 'pipe', 'pipe'] }); return true; } catch { return false; } };

console.log('stored magic / node');
const hostile = [
  { magic: 0xa5, node: '1\nwhile True: pass  # 1' },
  { magic: '0xA5\nimport os', node: 1 },
  { magic: 300, node: -1 },
  { magic: 1.5, node: '2' },
  'not an object',
];
for (const h of hostile) {
  store['telemetry-demo:ident'] = JSON.stringify(h);
  const ident = createIdent('telemetry-demo', { anyNode: true });
  const out = ident.patchFirmware(fw, { nodeId: true });
  const ok = out.split('\n').length === fw.split('\n').length && value(out, 'MAGIC') === 'MAGIC = 0xA5' && value(out, 'NODE_ID') === 'NODE_ID = 1';
  check(ok, `falls back to the defaults for ${JSON.stringify(h).slice(0, 50)}`);
}
store['telemetry-demo:ident'] = 'not json{';
check(createIdent('telemetry-demo').get().magic === 0xa5, 'unparseable storage falls back to the defaults');
store['telemetry-demo:ident'] = JSON.stringify({ magic: 0x42, node: 7 });
const good = createIdent('telemetry-demo', { anyNode: true }).patchFirmware(fw, { nodeId: true });
check(value(good, 'MAGIC') === 'MAGIC = 0x42' && value(good, 'NODE_ID') === 'NODE_ID = 7', 'valid stored values are used');
check(sanitizeIdent({ magic: 5, node: 0 }).node === 1 && sanitizeIdent({ magic: 5, node: 0 }, { anyNode: true }).node === 0, 'node 0 only where "any node" is allowed');
const ident = createIdent('telemetry-demo', { anyNode: true });
ident.set({ node: '3\nimport os' });
check(ident.get().node === 1, 'set() refuses a non-integer too');

console.log('Wi-Fi password line');
const tricky = 'a"b\\c\'d #e $& $1 x';
for (const pw of ['', 'correct-horse-42', tricky, randomPassword()]) {
  const out = patchApPassword(fw, pw);
  const line = lines(out, 'AP_PASSWORD =')[0];
  check(out.split('\n').length === fw.split('\n').length && compiles(out), `${JSON.stringify(pw)}: one line, file still compiles`);
  const back = execFileSync('python3', ['-I', '-c', 'import sys; ns={}; exec(sys.stdin.read(), ns); print(ns["AP_PASSWORD"], end="")'], { input: line }).toString();
  check(back === pw, `${JSON.stringify(pw)}: Python reads back the same password`);
}
for (const bad of ['short', 'x'.repeat(64), 'new\nline-xxxx', 'tab\there-xxx', 'café-café-café']) {
  let threw = false; try { patchApPassword(fw, bad); } catch { threw = true; }
  check(threw && !validPassword(bad), `refuses ${JSON.stringify(bad).slice(0, 30)}`);
}
check(randomPassword().length === 16 && validPassword(randomPassword()), 'random passwords are valid');

console.log(failures ? `\n${failures} failure(s)` : '\nall settings checks passed');
process.exit(failures ? 1 : 0);
