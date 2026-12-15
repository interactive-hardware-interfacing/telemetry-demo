'use strict';

/*
 * sim.js — fake sensor bridge for telemetry-demo. Emits the bridge's line-JSON
 * (proto 2) with a 16-byte telemetry payload. The "distance" swings like a
 * hand waving in front of the sensor, wanders out past a metre now and then,
 * and occasionally drops to no-echo so the dropout shows.
 *
 * The simulated sensor was "installed" with the magic byte and node ID the
 * page had when the simulator started. Change the filter afterwards and the
 * bridge ignores its frames (and says so in `stats`), as real hardware would.
 */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
const US_PER_CM = 58.0;

const MM_PER_US = 0.1715;

function buildPayload(magic, node, seq, echoUs, distMm) {
  const b = new Uint8Array(16), dv = new DataView(b.buffer);
  b[0] = magic; b[1] = 1; b[2] = node; b[3] = 0x30;
  dv.setUint32(4, seq >>> 0, true);
  dv.setUint16(8, echoUs & 0xffff, true);
  dv.setUint16(10, distMm & 0xffff, true);
  dv.setUint32(12, crc32(b.subarray(0, 12)), true);
  return b;
}
const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

export class SimBridge {
  constructor({ magic = 0xa5, node = 1 } = {}) {
    this.onLine = () => {}; this.onRaw = () => {}; this.onClose = () => {}; this._t = null; this.connected = false;
    this.tx = { magic, node };              // what the simulated sensor was installed with
    this.magic = magic; this.node = node;   // the bridge's filter
    this.ignored = 0;
  }

  async connect() {
    this.connected = true; this.seq = 0; this.lastSeq = null; this.phase = 0;
    this._emit(this._cfg('hello'));
    this._t = setInterval(() => this._tick(), 100); // 10 Hz
    this._s = setInterval(() => this._emit({ t: 'stats', ignored: this.ignored, overflow: 0 }), 2000);
    return true;
  }
  _cfg(t) { return { t, role: 'bridge', proto: 2, channel: 6, magic: this.magic, node: this.node, ap: 'wpa2', value: { name: 'distance', units: 'mm', max: 4000 }, simulated: true }; }
  _emit(o) { if (!this.connected) return; this.onRaw(JSON.stringify(o) + '\n'); this.onLine(o); }

  _tick() {
    this.seq++;
    this.phase += 0.08;
    // Hand wave: 40..400 mm, plus a brief "blocked" dropout every ~6 s.
    let distMm, echoUs, valid = true;
    const blocked = (this.seq % 60) >= 56;  // ~4 of every 60 samples
    if (blocked) { distMm = 0xFFFF; echoUs = 0; valid = false; }
    else {
      // A hand waving 4–40 cm away, and every ~25 s someone walks back to ~1.5 m.
      const walk = Math.max(0, Math.sin(this.phase / 12)) ** 4 * 120;
      const cm = 22 + 18 * Math.sin(this.phase) + walk + (Math.random() * 2 - 1);
      echoUs = Math.round(cm * US_PER_CM);
      distMm = Math.max(20, Math.round(echoUs * MM_PER_US));
    }
    if (this.tx.magic !== this.magic || (this.node && this.tx.node !== this.node)) { this.ignored++; return; }
    const b = buildPayload(this.tx.magic, this.tx.node, this.seq, echoUs, distMm & 0xffff);
    let gap = 0; if (this.lastSeq !== null) gap = this.seq - this.lastSeq - 1;
    this.lastSeq = this.seq;
    this._emit({
      t: 'pkt', seq: this.seq, mac: '7c9ebda10f20', rssi: -48 + Math.round(Math.random() * 6 - 3),
      len: 16, hex: hex(b), crc_ok: true, ms: this.seq * 100,
      fields: { node_id: this.tx.node, seq: this.seq, echo_us: echoUs, dist_mm: valid ? distMm : null, valid }, gap,
    });
  }

  async send(text) {
    const line = text.trim();
    if (/^CFG\?$/i.test(line)) { this._emit(this._cfg('cfg')); return; }
    const m = /^(MAGIC|NODE)\s+(\S+)$/i.exec(line);
    if (!m) { this._emit({ t: 'error', msg: 'commands: MAGIC <0-255> | NODE <0-255> | CFG?' }); return; }
    const n = Number(m[2]);
    if (!Number.isInteger(n) || n < 0 || n > 255) { this._emit({ t: 'error', msg: 'value must be 0-255' }); return; }
    if (m[1].toUpperCase() === 'MAGIC') this.magic = n; else this.node = n;
    this.lastSeq = null;
    setTimeout(() => this._emit(this._cfg('cfg')), 15);
  }
  async disconnect() { this.connected = false; clearInterval(this._t); clearInterval(this._s); this._t = null; }
}
