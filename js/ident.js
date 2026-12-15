'use strict';

/*
 * ident.js — the kit's packet identity: the magic byte every frame starts with,
 * and (where the demo has one) the sender's node ID.
 *
 * Two places use it:
 *  - the Firmware tab bakes the values into code.py before writing it, by
 *    rewriting the `MAGIC = 0x..` and `NODE_ID = ..` lines (patchFirmware);
 *  - the instrument sends them to the bridge as `MAGIC <n>` / `NODE <n>` so the
 *    bridge only passes on frames that match (sendToBridge).
 *
 * Change one without the other and the bridge drops every frame. That is the
 * exercise: the bridge's `stats` line counts what it ignored, so the page can
 * show why the link went quiet. This is a filter, not security: anyone who
 * reads the first byte of a frame knows the magic.
 *
 * Values live in localStorage per demo, and every bound input pair (the
 * instrument's and the Firmware tab's) stays in step. localStorage is shared
 * by every page on this origin (all of the org's GitHub Pages demos), so what
 * comes back from it is validated like user input: anything that is not an
 * integer 0..255 falls back to the default. patchFirmware checks again before
 * a value goes into code.py.
 */

const DEFAULTS = { magic: 0xa5, node: 1 };

/** "A5", "0xA5", "a5h" or "165" -> 0..255, or null. Bare two-digit text is read as hex. */
export function parseByte(s, { hexDefault = true } = {}) {
  const t = String(s ?? '').trim().toLowerCase();
  let n = null;
  if (/^0x[0-9a-f]{1,2}$/.test(t)) n = parseInt(t.slice(2), 16);
  else if (/^[0-9a-f]{1,2}h$/.test(t)) n = parseInt(t.slice(0, -1), 16);
  else if (hexDefault && /^[0-9a-f]{1,2}$/.test(t)) n = parseInt(t, 16);
  else if (/^\d{1,3}$/.test(t)) n = parseInt(t, 10);
  return n != null && n >= 0 && n <= 255 ? n : null;
}
export const hex2 = n => '0x' + n.toString(16).toUpperCase().padStart(2, '0');
/** True for an integer 0..255 (a number, not a numeric string). */
export const isByte = n => Number.isInteger(n) && n >= 0 && n <= 255;

/** Stored settings → { magic, node }, each validated; bad or missing values become the defaults. */
export function sanitizeIdent(raw, { anyNode = false } = {}) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const magic = isByte(o.magic) ? o.magic : DEFAULTS.magic;
  const node = isByte(o.node) && (o.node >= 1 || anyNode) ? o.node : DEFAULTS.node;
  return { magic, node };
}

/**
 * @param {string} prefix  localStorage key prefix (the demo's name)
 * @param {object} o
 * @param {boolean} [o.node=true]     this demo has a node ID
 * @param {boolean} [o.anyNode=false] node ID 0 is allowed and means "any node" to the bridge
 */
export function createIdent(prefix, { node = true, anyNode = false } = {}) {
  const key = prefix + ':ident';
  let stored = null;
  try { stored = JSON.parse(localStorage.getItem(key) || 'null'); } catch {}
  let v = sanitizeIdent(stored, { anyNode });
  const pairs = [], listeners = [];

  function paint() {
    for (const p of pairs) {
      if (document.activeElement !== p.magic) p.magic.value = hex2(v.magic);
      if (p.node && document.activeElement !== p.node) p.node.value = String(v.node);
    }
  }
  function set(next) {
    v = sanitizeIdent({ ...v, ...next }, { anyNode });
    try { localStorage.setItem(key, JSON.stringify(v)); } catch {}
    paint();
    for (const f of listeners) f(get());
  }
  const get = () => ({ magic: v.magic, node: node ? v.node : null });

  return {
    get,
    set,
    onChange(f) { listeners.push(f); },
    /** Bind a magic input (and optionally a node input); invalid text is refused and repainted. */
    bind(magicEl, nodeEl = null) {
      const p = { magic: magicEl, node: node ? nodeEl : null };
      pairs.push(p);
      magicEl.addEventListener('change', () => {
        const m = parseByte(magicEl.value);
        if (m == null) { magicEl.classList.add('bad'); setTimeout(() => magicEl.classList.remove('bad'), 800); paint(); return; }
        set({ magic: m });
      });
      if (p.node) p.node.addEventListener('change', () => {
        const n = parseByte(p.node.value, { hexDefault: false });
        if (n == null || (n < 1 && !anyNode)) { p.node.classList.add('bad'); setTimeout(() => p.node.classList.remove('bad'), 800); paint(); return; }
        set({ node: n });
      });
      paint();
    },
    /** Rewrite the MAGIC (and NODE_ID) lines of a firmware file. Throws if a line is missing. */
    patchFirmware(text, { nodeId = node } = {}) {
      // Only integers 0..255 ever reach code.py, whatever localStorage held.
      if (!isByte(v.magic) || !isByte(v.node)) throw new Error('magic byte / node ID must be 0-255');
      const magicLine = `MAGIC = ${hex2(v.magic)}`, nodeLine = `NODE_ID = ${v.node}`;
      if (!/^MAGIC\s*=\s*\S+/m.test(text)) throw new Error('could not find the MAGIC line in the firmware');
      let out = text.replace(/^MAGIC\s*=\s*\S+/m, () => magicLine);
      if (nodeId) {
        if (!/^NODE_ID\s*=\s*\S+/m.test(out)) throw new Error('could not find the NODE_ID line in the firmware');
        out = out.replace(/^NODE_ID\s*=\s*\S+/m, () => nodeLine);
      }
      return out;
    },
    describe() { return node ? `magic ${hex2(v.magic)}, node ${v.node}` : `magic ${hex2(v.magic)}`; },
    /** Tell a connected bridge (or the simulator) what to accept. */
    async sendToBridge(bridge) {
      if (!bridge) return;
      await bridge.send(`MAGIC ${v.magic}`);
      if (node) await bridge.send(`NODE ${v.node}`);
    },
  };
}
