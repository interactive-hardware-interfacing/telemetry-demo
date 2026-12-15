// Static checks a browser would otherwise only report at run time:
// every module parses, every relative import points at a file that exists,
// every element id the scripts look up with $('#id') is in index.html, every
// stylesheet / script / font the page loads is in the repo, and nothing is
// loaded from another site (the page has to work offline). Covers js/ and
// flasher/ (not the vendored esptool-js bundle, which is checked against its
// pinned VERSION by hash instead: see flasher/vendor/esptool-js/SHA256).
//   node tests/check_imports.mjs
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const walk = d => readdirSync(d).filter(f => f !== '.git' && f !== 'node_modules').flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = [...walk(join(root, 'js')), ...walk(join(root, 'flasher')).filter(f => !f.includes('/vendor/'))].filter(f => f.endsWith('.js'));
const html = readFileSync(join(root, 'index.html'), 'utf8');
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
let bad = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { console.error(`✗ ${f}: ${e.stderr}`); bad++; }
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/(?:import|from)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
    if (!existsSync(resolve(dirname(f), m[1]))) { console.error(`✗ ${f}: import ${m[1]} not found`); bad++; }
  }
  // Code from another site: a remote import, import(), fetch() or Worker, by literal or by a URL constant.
  for (const m of src.matchAll(/(?:import\s*\(|from\s*|fetch\s*\(|new\s+(?:Shared)?Worker\s*\()\s*['"`](https?:)?\/\/[^'"`]+/g)) { console.error(`✗ ${f}: loads ${m[0]} from another site`); bad++; }
  for (const m of src.matchAll(/['"`](https?:\/\/[^'"`\s]+\.m?js)\b/g)) { console.error(`✗ ${f}: names remote script ${m[1]}`); bad++; }
  if (f.includes('/flasher/')) continue;     // the flasher has no page elements of its own
  for (const m of src.matchAll(/\$\('#([\w-]+)'\)/g)) {
    if (!ids.has(m[1])) { console.error(`✗ ${f}: #${m[1]} is not in index.html`); bad++; }
  }
}
for (const m of html.matchAll(/<script[^>]+src="([^"?]+)/g)) if (!existsSync(join(root, m[1]))) { console.error(`✗ index.html: ${m[1]} not found`); bad++; }
for (const m of html.matchAll(/<link[^>]+href="([^"?#]+)/g)) {
  if (/^https?:/.test(m[1])) { console.error(`✗ index.html loads ${m[1]} from another site`); bad++; }
  else if (!existsSync(join(root, m[1]))) { console.error(`✗ index.html: ${m[1]} not found`); bad++; }
}
const cssFiles = walk(root).filter(f => f.endsWith('.css') && !f.includes('/.git/') && !f.includes('/node_modules/'));
for (const f of cssFiles) {
  for (const m of readFileSync(f, 'utf8').matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
    if (/^(data:|#)/.test(m[1])) continue;
    if (/^https?:/.test(m[1])) { console.error(`✗ ${f}: loads ${m[1]} from another site`); bad++; }
    else if (!existsSync(resolve(dirname(f), m[1]))) { console.error(`✗ ${f}: ${m[1]} not found`); bad++; }
  }
}
// The vendored esptool-js must be the release named in VERSION, unmodified.
{
  const dir = join(root, 'flasher', 'vendor', 'esptool-js');
  const [want, ver] = readFileSync(join(dir, 'SHA256'), 'utf8').trim().split(/\s+/);
  const got = createHash('sha256').update(readFileSync(join(dir, 'bundle.js'))).digest('hex');
  const version = readFileSync(join(dir, 'VERSION'), 'utf8').trim();
  if (got !== want) { console.error(`✗ flasher/vendor/esptool-js/bundle.js: sha256 ${got} is not the recorded ${want}`); bad++; }
  if (ver !== `esptool-js@${version}`) { console.error(`✗ flasher/vendor/esptool-js/SHA256 is for ${ver}, VERSION says ${version}`); bad++; }
  const fl = readFileSync(join(root, 'flasher', 'flasher.js'), 'utf8');
  if (!fl.includes(`ESPTOOL_VERSION = '${version}'`)) { console.error(`✗ flasher/flasher.js ESPTOOL_VERSION is not ${version}`); bad++; }
}
console.log(`${files.length} modules, ${ids.size} ids checked${bad ? `, ${bad} problem(s)` : ', all good'}`);
process.exit(bad ? 1 : 0);
