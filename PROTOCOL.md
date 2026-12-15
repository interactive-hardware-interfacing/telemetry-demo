# Protocol — telemetry-demo

Two parts: the **bridge serial format** (line-JSON over USB) that the page
reads, and the **16-byte payload** the sensor node sends over ESP-NOW.
Everything the page needs is defined here.

## Link

- USB serial (native USB Serial/JTAG on the XIAO C3), **115200 baud, 8N1**.
- The bridge prints line-JSON and accepts a few one-line commands (below).
- Both boards pin **Wi-Fi channel 6** by starting a soft access point on it
  (`telemetry-tx` on the sensor, `telemetry-br` on the bridge). With
  `AP_PASSWORD` set (8–63 characters) the AP is WPA2; with `AP_PASSWORD = ""`
  it is open. The Firmware tab writes a random password unless you untick
  its box, which is there for demonstrating an open network on purpose.
- If pinning fails a board prints a `warning: could not pin channel …` line
  (not JSON; the page logs it).

## Magic byte, node ID and the bridge's filter

Every frame starts with the kit's **magic byte** (default `0xA5`) and names
its sender in byte 2 (**node ID**, default 1). The Firmware tab writes both
into the `MAGIC = …` / `NODE_ID = …` lines of each file. The bridge passes on
only frames with its magic byte, its node ID (0 = any) and msg_type 0x30;
the rest are counted in `stats.ignored`. It is a "is this frame ours?" check,
not security.

## Page → bridge commands

One per line:

```
MAGIC <0-255>     accept frames whose byte 0 is this
NODE <0-255>      ... and whose byte 2 is this; 0 = any node
CFG?              repeat the current settings (a `cfg` line)
```

A bridge that was already running when the page connects never sends its
`hello`, so the page sends `MAGIC` and `NODE` right after connecting.

## Bridge → page: line-JSON

One compact JSON object per line, newline-terminated. The page parses each line
and **ignores unknown `t` values and extra keys**. Partial lines are buffered
until the newline arrives; lines that aren't valid JSON are skipped.

### `hello` — once at startup
```json
{"t":"hello","role":"bridge","proto":2,"channel":6,"magic":165,"node":1,
 "ap":"wpa2","value":{"name":"distance","units":"mm","max":4000}}
```
`ap` is how the bridge's channel-pinning access point came up: `"wpa2"`,
`"open"`, or `"none"` if it could not start. The page warns on `"open"`.
`value` is what the page labels the reading and how high its chart may go
(`VALUE_NAME`, `VALUE_UNITS`, `VALUE_MAX` in the bridge firmware). Change them
when you swap the sensor.

### `cfg` — answer to MAGIC / NODE / CFG?
Same fields as `hello`, with `"t":"cfg"`.

### `stats` — every 2 s
```json
{"t":"stats","ignored":0,"overflow":0}
```
- `ignored` — frames that failed the filter (since boot).
- `overflow` — frames dropped because the bridge's receive buffer was full
  (`espnow.ESPNow.read_failure`). They show up as gaps, but they're not radio loss.

### `pkt` — one per received ESP-NOW packet
```json
{"t":"pkt","seq":1234,"mac":"7c9ebda10f20","rssi":-42,
 "len":16,"hex":"a501...","crc_ok":true,"ms":987654,
 "fields":{"node_id":1,"seq":1234,"echo_us":1160,"dist_mm":200,"valid":true},"gap":0}
```
Only frames that pass the filter are sent. A frame whose CRC fails is still
sent (with `crc_ok: false`, so the page can show it and ignore its value),
but its `seq` is not trusted: it does not move the gap count.

- `seq` — sequence number from the payload.
- `mac` — sender MAC, hex, no separators.
- `rssi` — radio RSSI in **dBm**, from the ESP-NOW packet metadata.
- `len` / `hex` — payload length and the full raw payload as hex. The page
  highlights the `dist_mm` bytes in this string.
- `crc_ok` — did the payload's CRC32 check out.
- `ms` — the **bridge's** clock (ms since it booted) when the frame arrived.
- `gap` — packets missing since the last good-CRC one (seq delta − 1; 0 on
  the first packet, after a MAGIC/NODE change, after a jump of more than
  1000 such as a sensor reboot, and on a bad-CRC frame).
- `fields` — the decoded payload (below): `node_id`, `seq`, `echo_us`,
  `dist_mm`, `valid`.

### `idle` — heartbeat when nothing arrives
```json
{"t":"idle","ms":987654}
```
Sent after ~750 ms of silence so the page can show **LINK LOST** instead of
freezing.

## Payload (16 bytes, little-endian, msg_type 0x30)

| Off | Len | Field      | Type | Notes                                      |
|-----|-----|------------|------|--------------------------------------------|
| 0   | 1   | `magic`    | u8   | kit magic byte, default 0xA5               |
| 1   | 1   | `version`  | u8   | 0x01                                       |
| 2   | 1   | `node_id`  | u8   | sender id                                  |
| 3   | 1   | `msg_type` | u8   | 0x30 = telemetry                           |
| 4   | 4   | `seq`      | u32  | sequence number                            |
| 8   | 2   | `echo_us`  | u16  | echo pulse width measured with `pulseio`, µs; 0 on no-echo |
| 10  | 2   | `dist_mm`  | u16  | `echo_us × 0.1715` (343 m/s, halved), mm; **0xFFFF = no echo** |
| 12  | 4   | `crc32`    | u32  | CRC32 (zlib) of bytes 0..11                |

The bridge emits `fields.echo_us`, `fields.dist_mm` (null when no echo), and
`fields.valid` (false on no echo).

## The "bytes → number" link

`echo_us` and `dist_mm` are the **same measurement**: the HC-SR04 produces the
echo time, and the sensor firmware works out distance as
`echo_us × 0.1715` mm (343 m/s, halved for the round trip; the same as
`echo_us / 58.3` cm, close to the `/ 58` rule of thumb in HC-SR04 datasheets). The page highlights the `dist_mm` bytes
(offset 10, 2 bytes) in the raw payload next to the decoded number, so the
"these bytes are that number" point is literal.

## No-echo handling

When the sensor times out (blocked, out of range, or moving), the firmware
sends `dist_mm = 0xFFFF` and `echo_us = 0`. The bridge reports
`dist_mm: null, valid: false`; the page holds the line and flags a dropout
rather than plotting a false zero.

## Checking it by hand

Plug in the bridge and open the page's serial log — the raw JSON lines stream
past. Or open any serial monitor at 115200 to read them directly.

## Installing (the Firmware tab)

Not part of the demo protocol — this is how the page gets `code.py` onto a
board. Same port, 115200 8N1 (the C3's USB-JTAG/serial ignores the rate).
It is CircuitPython's raw REPL, the exchange Thonny and mpremote use:

| step | page sends | expects |
|---|---|---|
| interrupt | `\r\x03\x03` (up to 4×, with `\r` and `\x02` fallbacks) | `>>> ` |
| enter raw | `\r\x01` | `raw REPL; CTRL-B to exit\r\n>` |
| exec | code in 128-byte chunks, 8 ms apart, then `\x04` | `OK` · stdout · `\x04` · stderr · `\x04` · `>` |
| exit raw | `\r\x02` | `>>> ` |
| soft reboot | `\x04` at the friendly prompt | boot output until the role's first line (15 s max) |

The page sends `firmware/bridge/code.py` or `firmware/sensor/code.py`,
whichever role was clicked, with its `MAGIC = …` and `NODE_ID = …` lines set
to the page's values, and its `AP_PASSWORD = …` line set to the Firmware tab's
Wi-Fi choice. The write never leaves a half-written `code.py`:

1. `f=open('code.py.tmp','wb')`, one `f.write(b'…')` per 384-byte chunk, `f.close()`;
2. the board prints `os.stat` size and `binascii.crc32` of `code.py.tmp`,
   read back in 512-byte pieces; both must match what was sent;
3. only then `os.remove('code.py')` and `os.rename('code.py.tmp', 'code.py')`
   (FAT cannot rename over a file), and the size and CRC are checked again.

If any step fails the page closes and removes `code.py.tmp` and the old
`code.py` keeps running.

After the reboot the bridge is expected to print its `{"t":"hello"}` line;
the sensor prints `sensor node ready on channel 6, magic 0xA5 node 1, wifi ap wpa2`, or a
traceback (for example if D3 can't be opened for `pulseio`).

A bare board (no REPL answers) gets CircuitPython first through
`flasher/` — the ROM bootloader protocol, handled by the vendored esptool-js
(never a CDN copy). The page asks before flashing, because it erases the
whole board.
