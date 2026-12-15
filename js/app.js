'use strict';

/*
 * app.js — telemetry-demo UI.
 * Shows a wireless sensor reading three ways:
 *  - a live distance line chart
 *  - a moving bar that tracks the current distance (the "hand")
 *  - a bytes->number panel: the raw payload hex with the distance bytes
 *    highlighted, right next to the big decoded number, so the link between
 *    "the bytes on the air" and "the value" is explicit.
 * A dropout (sensor blocked / out of range) breaks the line and flags, rather
 * than drawing a false zero.
 *
 * The chart's range follows the readings (up to the bridge's VALUE_MAX), and
 * the labels come from the bridge's hello, so a swapped sensor is labelled
 * by changing three constants in the bridge firmware.
 */

import { Bridge, FIELD_MAP } from './bridge.js';
import { SimBridge } from './sim.js';
import { initViews } from './views.js';
import { initInstall } from './install.js';
import { initPresenter } from './presenter.js';
import { CaptureLogger, bindLogPanel } from './logger.js';
import { createIdent, hex2 } from './ident.js';
import { createApSetting } from './wifi-ap.js';

const $ = s => document.querySelector(s);
const logEl = $('#log');
function log(t) { logEl.textContent += t; if (logEl.textContent.length > 20000) logEl.textContent = logEl.textContent.slice(-15000); logEl.scrollTop = logEl.scrollHeight; }
function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

let bridge = null, simulated = false;
// What the value is, from the bridge's hello/cfg (defaults: the HC-SR04).
let VALUE = { name: 'distance', units: 'mm', max: 4000 };
let chartMax = 500;              // chart ceiling: follows the data, in 500-unit steps

// ---- packet identity / bridge filter ----
const ident = createIdent('telemetry-demo', { anyNode: true });
ident.bind($('#identMagic'), $('#identNode'));
ident.bind($('#fwMagic'), $('#fwNode'));
ident.onChange(async () => {
  if (!bridge) return;
  try { await ident.sendToBridge(bridge); log(`→ MAGIC ${ident.get().magic} / NODE ${ident.get().node}\n`); } catch (e) { log('[error] ' + e.message + '\n'); }
});
let ignored0 = null, overflow0 = null;
// Everything below arrives over serial from whatever port was picked, so it is
// checked like user input and only ever reaches the page as text, never HTML.
const shortText = (v, fallback) => typeof v === 'string' && v.trim() ? v.trim().slice(0, 24) : fallback;
const isByte = n => Number.isInteger(n) && n >= 0 && n <= 255;
function cleanValue(v) {
  if (!v || typeof v !== 'object') return VALUE;
  const max = Number(v.max);
  return { name: shortText(v.name, VALUE.name), units: shortText(v.units, VALUE.units), max: Number.isFinite(max) && max > 0 ? Math.min(max, 1e6) : VALUE.max };
}
function applyCfg(o) {
  const line = $('#identline');
  if (isByte(o.magic)) {
    line.textContent = `bridge accepts magic ${hex2(o.magic)}, ${isByte(o.node) && o.node ? 'node ' + o.node : 'any node'}` + (o.ap === 'open' ? ' · its Wi-Fi AP is OPEN' : '');
    line.classList.toggle('warn', o.ap === 'open');
  }
  if (o.value) {
    VALUE = cleanValue(o.value);
    document.querySelectorAll('.vname').forEach(el => { el.textContent = VALUE.name; });
    document.querySelectorAll('.vunits').forEach(el => { el.textContent = VALUE.units; });
    drawChart();
  }
}
let lastValid = null;            // last good distance for the flatline hold

// ---- line chart ----
const chart = $('#chart'), cctx = chart.getContext('2d');
const data = []; const MAXPTS = 260; let dataCount = 0; // {mm|null}
// Size the canvas bitmap to its on-screen size × devicePixelRatio so text and
// lines stay crisp. CSS controls the layout size; this just follows it.
function fitCanvas(c, ctx) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(c.clientWidth * dpr)), h = Math.max(1, Math.round(c.clientHeight * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { W: c.clientWidth, H: c.clientHeight };
}
new ResizeObserver(() => drawChart()).observe(chart);
function drawChart() {
  const { W, H } = fitCanvas(chart, cctx);
  cctx.clearRect(0, 0, W, H);
  // Range follows the readings on screen, so walking away doesn't pin the line to the top.
  const top = Math.max(0, ...data.filter(v => v != null));
  chartMax = Math.min(Math.max(500, Math.ceil(top * 1.1 / 500) * 500), Math.max(500, VALUE.max));
  const MAX_MM = chartMax, step = MAX_MM > 2000 ? 500 : MAX_MM > 1000 ? 250 : 100;
  cctx.strokeStyle = cssVar('--grid'); cctx.fillStyle = cssVar('--muted'); cctx.font = '11px system-ui, sans-serif';
  for (let mm = 0; mm <= MAX_MM; mm += step) {
    const y = H - mm / MAX_MM * H;
    cctx.globalAlpha = 0.5; cctx.beginPath(); cctx.moveTo(0, y); cctx.lineTo(W, y); cctx.stroke(); cctx.globalAlpha = 1;
    cctx.fillText(mm + ' ' + VALUE.units, 4, y - 2);
  }
  // draw segments; break the line on dropouts (null)
  cctx.strokeStyle = cssVar('--accent'); cctx.lineWidth = 1.5;
  let pen = false;
  data.forEach((v, i) => {
    const x = i / (MAXPTS - 1) * W;
    if (v == null) { pen = false; return; }
    const y = H - Math.min(MAX_MM, v) / MAX_MM * H;
    if (!pen) { cctx.beginPath(); cctx.moveTo(x, y); pen = true; } else cctx.lineTo(x, y);
  });
  if (pen) cctx.stroke();
  // mark dropouts with faint red ticks
  cctx.fillStyle = cssVar('--err');
  data.forEach((v, i) => { if (v == null) { const x = i / (MAXPTS - 1) * W; cctx.fillRect(x, 0, 1, H); } });
  // labelled marks from the logging panel
  cctx.save(); cctx.strokeStyle = cssVar('--magenta'); cctx.fillStyle = cssVar('--magenta'); cctx.font = '10px system-ui, sans-serif';
  for (const m of markTicks) { const idx = m.at - (dataCount - data.length); if (idx < 0 || idx > data.length) continue; const x = idx / (MAXPTS - 1) * W; cctx.beginPath(); cctx.moveTo(x, 0); cctx.lineTo(x, H); cctx.stroke(); cctx.fillText(m.label, x + 3, 10); }
  cctx.restore();
}

// ---- moving bar ("hand") ----
const barEl = $('#distbar');
function drawBar(mm, valid) {
  const pct = mm == null ? 0 : Math.min(100, mm / chartMax * 100);
  barEl.style.width = pct + '%';
  barEl.style.background = valid ? cssVar('--accent') : cssVar('--err');
}

// ---- bytes->number panel ----
// Built from DOM nodes and textContent: `hex` and the units come over serial.
const hexEl = $('#payhex');
const isPayloadHex = h => typeof h === 'string' && /^(?:[0-9a-f]{2}){16}$/i.test(h);
function el(tag, text, cls) { const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; return e; }
function renderBytes(hexStr, highlightKey) {
  const fm = FIELD_MAP.find(f => f.key === highlightKey);
  const spans = [];
  for (let i = 0; i < hexStr.length / 2; i++) {
    const inField = fm && i >= fm.off && i < fm.off + fm.len;
    spans.push(el('span', hexStr.slice(i * 2, i * 2 + 2), 'hb' + (inField ? ' hot' : '')));
  }
  hexEl.replaceChildren(...spans);
}

// The bytes -> number step written out: little-endian u16, low byte first.
const u16 = (hexStr, off) => ({ lo: hexStr.substr(off * 2, 2), hi: hexStr.substr(off * 2 + 2, 2), v: parseInt(hexStr.substr(off * 2 + 2, 2) + hexStr.substr(off * 2, 2), 16) });
function renderMath(hexStr) {
  const d = u16(hexStr, 10), e = u16(hexStr, 8);
  const distLine = d.v === 0xffff
    ? ['bytes 10–11: ', el('b', `${d.lo} ${d.hi}`), ` → 0x${(d.hi + d.lo).toUpperCase()} = 65535, the “no echo” marker`]
    : ['bytes 10–11: ', el('b', `${d.lo} ${d.hi}`), ` → swap (little-endian) → 0x${(d.hi + d.lo).toUpperCase()} → `, el('b', String(d.v)), ` ${VALUE.units}`];
  const echoLine = ['bytes 8–9: ', el('b', `${e.lo} ${e.hi}`), ` → 0x${(e.hi + e.lo).toUpperCase()} → ${e.v} µs` +
    (e.v && VALUE.name === 'distance' ? ` × 0.1715 mm/µs = ${Math.round(e.v * 0.1715)} mm` : '')];
  $('#bytemath').replaceChildren(...distLine, document.createElement('br'), ...echoLine);
}

// ---- stats + link ----
function setLink(up) { const el = $('#link'); el.textContent = up ? 'LINK UP' : 'LINK LOST'; el.className = up ? 'ok' : 'bad'; }

function onLine(obj) {
  if (obj.t === 'hello') {
    log(`[bridge] channel ${obj.channel}, proto ${obj.proto ?? 1}${obj.simulated ? ' (sim)' : ''}${obj.ap ? ', wifi ap ' + obj.ap : ''}\n`);
    if (obj.ap === 'open') log('[warn] the bridge broadcasts an OPEN Wi-Fi access point (telemetry-br). Reinstall with a password from the Firmware tab unless that is the point of the demo.\n');
    if (!(obj.proto >= 2)) log('[warn] older bridge firmware (no magic/node filter). Reinstall it from the Firmware tab.\n');
    applyCfg(obj);
    const v = ident.get();
    if (obj.magic != null && (obj.magic !== v.magic || obj.node !== v.node)) ident.sendToBridge(bridge).catch(() => {});
    return;
  }
  if (obj.t === 'cfg') { applyCfg(obj); return; }
  if (obj.t === 'error') { log(`[bridge error] ${obj.msg}\n`); return; }
  if (obj.t === 'stats') {
    if (ignored0 == null) { ignored0 = obj.ignored; overflow0 = obj.overflow; }
    const ig = obj.ignored - ignored0, ov = obj.overflow - overflow0;
    const el = $('#filterstat');
    el.textContent = ig || ov ? `${ig ? ig + ' frames ignored (other magic byte, node or type)' : ''}${ig && ov ? ' · ' : ''}${ov ? ov + ' lost to a full bridge buffer' : ''}` : '';
    return;
  }
  if (obj.t === 'idle') { setLink(false); return; }
  if (obj.t !== 'pkt') return;
  setLink(true);

  const f = obj.fields || {};
  const badCrc = obj.crc_ok === false;
  const valid = !badCrc && f.valid !== false && f.dist_mm != null;
  const mm = valid ? f.dist_mm : null;

  data.push(mm); dataCount++; while (data.length > MAXPTS) data.shift();
  logger.push('samples', [new Date().toISOString(), obj.seq, mm, f.echo_us, valid ? 1 : 0, obj.rssi, obj.gap || 0, isPayloadHex(obj.hex) ? obj.hex : '']);
  drawChart();
  drawBar(valid ? mm : (lastValid ?? 0), valid);
  if (valid) lastValid = mm;

  // big decoded number + raw bytes with the distance field highlighted
  $('#distnum').textContent = valid ? mm : '—';
  $('#distcm').textContent = valid ? (VALUE.units === 'mm' ? (mm / 10).toFixed(1) + ' cm' : VALUE.units) : badCrc ? 'bad CRC, ignored' : 'no echo';
  $('#echo').textContent = f.echo_us ?? '—';
  $('#distnum').classList.toggle('bad', !valid);
  if (isPayloadHex(obj.hex)) { renderBytes(obj.hex, 'dist_mm'); renderMath(obj.hex); }
  $('#dropout').hidden = valid;
}

// ---- controls ----
function setStatus(t, c) { if (!c && logger.recording) logger.stop(); paintLog(logger); $('#status').textContent = t; $('#status').className = c ? 'ok' : ''; $('#connect').disabled = c; $('#sim').disabled = c; $('#disconnect').disabled = !c; if (!c) { $('#identline').textContent = ''; $('#identline').classList.remove('warn'); } }

async function start(useSim) {
  simulated = useSim;
  bridge = useSim ? new SimBridge(ident.get()) : new Bridge();
  ignored0 = overflow0 = null; $('#filterstat').textContent = '';
  bridge.onLine = onLine;
  bridge.onRaw = t => { if (!useSim) log(t); };
  bridge.onClose = e => { log(`\n[closed] ${e?.message || ''}\n`); setStatus('Disconnected', false); setLink(false); bridge = null; };
  try {
    log(useSim ? '[sim] starting\n' : '[serial] requesting port\n');
    await bridge.connect();
    setStatus(useSim ? 'Simulator running' : 'Bridge connected', true);
    // A bridge that was already running never says hello: send the filter and ask for the rest.
    await ident.sendToBridge(bridge);
  } catch (e) { log(`[error] ${e.message}\n`); setStatus(e.message, false); bridge = null; }
}
async function stop() { if (bridge) { try { await bridge.disconnect(); } catch {} } bridge = null; setStatus('Not connected', false); setLink(false); log('[disconnected]\n'); }

$('#connect').addEventListener('click', () => start(false));
$('#sim').addEventListener('click', () => start(true));
$('#disconnect').addEventListener('click', stop);
async function sendRaw() {
  const cmd = $('#logcmd').value.trim(); if (!cmd) return;
  if (!bridge) { log('(not connected)\n'); return; }
  $('#logcmd').value = '';
  try { await bridge.send(cmd); log('→ ' + cmd + '\n'); } catch (e) { log('[error] ' + e.message + '\n'); }
}
$('#logsend').addEventListener('click', sendRaw);
$('#logcmd').addEventListener('keydown', e => { if (e.key === 'Enter') sendRaw(); });

// ---- doc views + firmware install ----
initViews(
  $('#instrument'),
  { hardware: $('#hardware'), firmware: $('#firmware'), about: $('#about') },
  [...document.querySelectorAll('nav a[data-view]')],
);
initInstall({
  ident,
  ap: createApSetting({ secure: $('#fwApSecure'), password: $('#fwApPassword'), regen: $('#fwApNew'), note: $('#fwApNote') }),
  installBridge: $('#fwInstallBridge'), installSensor: $('#fwInstallSensor'), status: $('#fwStatus'), bar: $('#fwBar'), log: $('#fwLog'), noRepl: $('#fwNoRepl'),
  cpFile: $('#cpFile'), cpLoad: $('#cpLoad'), cpName: $('#cpName'), cpFlash: $('#cpFlash'),
}, { releaseSerial: async () => { if (bridge && !simulated) await stop(); } });

if (!navigator.serial) $('#nowebserial').hidden = false;
// ---- presenter mode + data logging ----
initPresenter($('#presenter'));
const logger = new CaptureLogger({
  samples: ['iso_time', 'seq', 'dist_mm', 'echo_us', 'valid', 'rssi_dbm', 'gap', 'hex'],
}, 'telemetry-demo');
const paintLog = bindLogPanel(logger, $, {
  isConnected: () => !!bridge,
  meta: () => ({ source: simulated ? 'simulator' : 'board', notes: 'samples.csv: one row per received packet. dist_mm is empty on a no-echo sample (valid = 0); hex is the raw 16-byte payload.' }),
  log,
});
const markTicks = [];
window.addEventListener('logmark', e => { markTicks.push({ at: dataCount, label: e.detail.label }); drawChart(); });

setStatus('Not connected', false); setLink(false); drawChart();
log('Ready. "Try without hardware" for the simulator, or "Connect bridge".\n');
