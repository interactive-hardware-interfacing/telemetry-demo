# telemetry-demo

A browser demo of wireless sensor telemetry: an ultrasonic distance sensor on
one Seeed XIAO ESP32-C3 streams its reading to another over ESP-NOW, and the
page shows the live distance **and the raw bytes that carried it, side by
side**. Over Web Serial, no install, no server.

**Live page:** <https://interactive-hardware-interfacing.github.io/telemetry-demo/>
· **Try without hardware** runs the whole page against a built-in simulator.

Part of [Interactive Hardware Interfacing](https://interactive-hardware-interfacing.github.io/).
Self-contained — copies nothing from the other demos at runtime.

## What you see

- **Distance over time** — a live line chart (holds, doesn’t zero, on dropouts).
- **A moving bar** that tracks the current reading (the “hand”).
- **The number & its bytes** — the big decoded value next to the raw payload
  hex with the distance field highlighted.

## Hardware

- **Bridge** — XIAO C3 into the laptop; runs [`firmware/bridge/code.py`](firmware/bridge/code.py).
- **Sensor** — XIAO C3 with an HC-SR04 on a level shifter (the HC-SR04 is 5 V);
  runs [`firmware/sensor/code.py`](firmware/sensor/code.py). No libraries:
  it times the echo pulse itself with CircuitPython's built-in `pulseio`.

The sensor is swappable: change `read_sensor()` in the sensor firmware, and
`VALUE_NAME` / `VALUE_UNITS` / `VALUE_MAX` in the bridge firmware so the page
labels it. Wiring (including the level
shifter) is in [`wiring/`](wiring/); the payload is in [`PROTOCOL.md`](PROTOCOL.md).

## Putting the firmware on a board

The page does it. Open the **Firmware** tab, plug in a XIAO ESP32-C3, click
**Install bridge** or **Install sensor**, pick the port. The page writes
`code.py` through CircuitPython's raw REPL over Web Serial (the C3 has no
`CIRCUITPY` drive, so this is the only USB path), verifies size and CRC32 on
the board, reboots it, and waits for the firmware's first line.

Both files are installed with the page's **magic byte** and **node ID** (the
first byte of every frame, and the sender's id), and a **Wi-Fi password** for
the access point each board starts to pin its channel. The password is random
and on by default; untick it to install an open access point when the demo is
about why that's a bad idea. The new `code.py` is written beside the old one
and only swapped in once its size and CRC check out. On the instrument the same two
values are the bridge's filter: frames that don't match are ignored and
counted. Neither board needs a library.

A board that has never run CircuitPython needs it installed once: download
the `.bin` for the XIAO ESP32-C3 from
[circuitpython.org](https://circuitpython.org/board/seeed_xiao_esp32c3/),
pick it on the Firmware tab, click **Flash CircuitPython**. That path uses
[esptool-js](https://github.com/espressif/esptool-js), kept in
[`flasher/`](flasher/) under its own licence.

## What's in the repo

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/app.js` | The page: instrument, plus Hardware / Firmware / About views (`js/views.js`). |
| `js/bridge.js`, `js/sim.js` | Web Serial reader for the bridge's line-JSON, and a simulator that waves a hand. |
| `js/install.js`, `js/device/`, `js/wifi-ap.js` | The Firmware tab: CircuitPython raw REPL over Web Serial (write, verify, swap, reboot), and the Wi-Fi password setting. |
| `flasher/` | CircuitPython flashing for a bare board (esptool-js). Apache-2.0, see `LICENSES.md`. |
| `firmware/bridge/code.py`, `firmware/sensor/code.py` | One CircuitPython file per role. |
| `tests/`, `.github/workflows/check.yml` | Automated checks; see [Checks](#checks). |
| `fonts/`, `favicon.svg` | Self-hosted fonts (OFL-1.1, see `LICENSES.md`) and the tab icon. |
| `PROTOCOL.md`, `wiring/` | The serial contract and the hookup. |

## Logging data

The **Data logging** panel records while connected (simulator included) and
hands over one `.zip`: `samples.csv` (every packet: seq, distance in mm, raw
echo µs, valid flag, RSSI, gap, payload hex) and `marks.csv` (labelled
events from the **Mark** box — "hand at 20 cm", "sensor covered"). Marks
also draw as ticks on the chart. Nothing touches disk until you click
Download.

**Presenter** (or press `P`) hides the log and settings and enlarges the
chart and the number for a projector. `Esc` leaves it; the choice is
remembered.

## Run locally

```
python -m http.server 8000
```

then open <http://localhost:8000/>. Web Serial needs HTTPS or localhost.

## Checks

`.github/workflows/check.yml` runs on every push and pull request (the Pages
deploy is separate). None of it needs a board:

| check | runs |
|---|---|
| page files | `node tests/check_imports.mjs`: every module in `js/` and `flasher/` parses, every relative import exists, every `$('#id')` is in `index.html`, every stylesheet and font file is in the repo, nothing loads from another site, and the vendored esptool-js matches its recorded hash |
| settings | `node tests/settings_test.mjs`: hostile values in localStorage can't reach `code.py`; the Wi-Fi password line is always one valid Python string |
| file write | `node tests/repl_write_test.mjs`: the installer's write/verify/swap Python runs against a stand-in board; a write that dies or arrives corrupted leaves the old `code.py` |
| firmware | `python tests/firmware_test.py`: the bridge and two sensor firmware run together against a simulated ESP-NOW radio (`tests/airsim.py`, CircuitPython modules mocked) and the test checks what the bridge prints: echo time to distance, no-echo dropouts, 10 Hz rate, the node and magic filters, gap counting on a lossy radio, bad-CRC frames, open vs WPA2 access point |
| page | `python tests/page_test.py`: opens the page in headless Chrome, runs the simulator and clicks through it; fails on any script or console error or any request to another site (`pip install playwright` to run it yourself) |

The hardware test is still you and the boards.

## Browser support

Chrome or Edge on a laptop/desktop. The simulator works anywhere.

## License

GPL-3.0 (see [`LICENSE`](LICENSE)), except `flasher/`, which keeps
Apache-2.0 like the esptool-js it bundles — see [`LICENSES.md`](LICENSES.md).
Maintained by [LC Linkous](https://github.com/LC-Linkous).
