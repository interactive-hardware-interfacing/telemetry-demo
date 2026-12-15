'use strict';

/*
 * wifi-ap.js — the boards' channel-pinning Wi-Fi access point, secured or open.
 *
 * ESP-NOW needs both boards on the same channel, and the simple way to pin it
 * in CircuitPython is to start a soft access point on that channel. That AP
 * is a real network anyone nearby can see (telemetry-tx, telemetry-br).
 *
 * The Firmware tab writes the `AP_PASSWORD = "…"` line of each code.py:
 *  - secured (the default): a random WPA2 password. Nobody ever needs to join
 *    the AP, so the password only has to exist, not be remembered;
 *  - open (the checkbox off): AP_PASSWORD = "". Kept on purpose, so a demo
 *    can show what an open network looks like from a phone and why it is a
 *    bad default.
 *
 * Only the on/off choice is remembered (per browser); the password is made
 * fresh on each page load and can be edited.
 */

const KEY = 'telemetry-demo:ap';
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** WPA2 passphrase rules: 8..63 printable ASCII characters. */
export const validPassword = p => typeof p === 'string' && /^[\x20-\x7e]{8,63}$/.test(p);

export function randomPassword(n = 16) {
  const r = new Uint32Array(n);
  crypto.getRandomValues(r);
  return Array.from(r, x => ALPHABET[x % ALPHABET.length]).join('');
}

/**
 * Rewrite the AP_PASSWORD line of a firmware file. '' means an open AP.
 * Throws on a password WPA2 would refuse, or if the file has no such line.
 */
export function patchApPassword(text, password) {
  if (password !== '' && !validPassword(password)) throw new Error('Wi-Fi password must be 8-63 printable characters');
  const re = /^AP_PASSWORD\s*=.*$/m;
  if (!re.test(text)) throw new Error('could not find the AP_PASSWORD line in the firmware');
  // JSON.stringify of printable ASCII is a valid Python string literal (it escapes only " and \).
  const line = `AP_PASSWORD = ${JSON.stringify(password)}   # set by the Firmware tab; "" = open AP`;
  return text.replace(re, () => line);
}

/**
 * Bind the Firmware tab's controls.
 * @param {{ secure: HTMLInputElement, password: HTMLInputElement, regen: HTMLButtonElement, note: HTMLElement }} ui
 */
export function createApSetting(ui) {
  let secure = true;
  try { secure = localStorage.getItem(KEY) !== 'open'; } catch {}
  ui.password.value = randomPassword();

  function paint() {
    ui.secure.checked = secure;
    ui.password.disabled = ui.regen.disabled = !secure;
    ui.password.classList.toggle('bad', secure && !validPassword(ui.password.value));
    ui.note.className = 'note apnote' + (secure ? '' : ' warn');
    ui.note.textContent = secure
      ? 'Each board starts a Wi-Fi access point (telemetry-tx, telemetry-br) only to pin ESP-NOW to channel 6. Nobody needs to join it, so a random WPA2 password is all it needs.'
      : 'Open: the boards will broadcast telemetry-tx and telemetry-br with no password, and anyone nearby can join them. Use this to show why an open network is a bad default.';
  }
  ui.secure.addEventListener('change', () => {
    secure = ui.secure.checked;
    try { localStorage.setItem(KEY, secure ? 'wpa2' : 'open'); } catch {}
    paint();
  });
  ui.password.addEventListener('input', paint);
  ui.regen.addEventListener('click', () => { ui.password.value = randomPassword(); paint(); });
  paint();

  return {
    get secure() { return secure; },
    /** The AP_PASSWORD to install: '' when open. Throws if the typed password is not usable. */
    password() {
      if (!secure) return '';
      const p = ui.password.value;
      if (!validPassword(p)) throw new Error('Wi-Fi password must be 8-63 printable characters (or untick the box for an open AP)');
      return p;
    },
    patch(text) { return patchApPassword(text, this.password()); },
    describe() { return secure ? 'Wi-Fi AP: WPA2, password set' : 'Wi-Fi AP: OPEN, no password'; },
  };
}
