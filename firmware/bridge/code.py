# code.py — BRIDGE node for telemetry-demo
#
# Line-JSON bridge (see PROTOCOL.md). Decodes the 16-byte telemetry
# payload: raw echo microseconds and the distance worked out from them. A
# distance of 0xFFFF means "no echo" (out of range / sensor blocked), which the
# page shows as a dropout rather than a bogus zero.
#
# It only passes on frames that start with MAGIC, come from node NODE_ID (0 =
# any) and carry msg_type 0x30. Everything else is counted in the `stats`
# line as ignored. The page sets the filter with:
#   MAGIC <0-255>
#   NODE <0-255>       0 = any node
#
# Wi-Fi: the channel is pinned by a soft access point (see the note in the
# sensor firmware). AP_PASSWORD "" makes it an OPEN network; the Firmware tab
# sets a random WPA2 password unless you choose the open option. The hello /
# cfg lines report which ("ap": "wpa2" | "open").
#
# Swapped the sensor? Change VALUE_NAME / VALUE_UNITS / VALUE_MAX below; the
# page takes its labels and chart range from the hello / cfg lines.

import time
import struct
import binascii
import json
import sys
import supervisor
import wifi
import espnow

PROTO = 2
CHANNEL = 6
IDLE_MS = 750
MAGIC = 0xA5           # the Firmware tab sets this; MAGIC <n> changes it live
NODE_ID = 1            # node to accept, 0 = any; NODE <n> changes it live
MSG_TYPE = 0x30
VALUE_NAME = "distance"
VALUE_UNITS = "mm"
VALUE_MAX = 4000       # the HC-SR04 tops out around 4 m
AP_PASSWORD = ""       # "" = open AP; the Firmware tab sets this

def start_ap(ssid):
    """Pin the channel with a soft AP: WPA2 with AP_PASSWORD, open without. Returns "wpa2" or "open"."""
    if AP_PASSWORD:
        wifi.radio.start_ap(ssid=ssid, password=AP_PASSWORD, channel=CHANNEL,
                            authmode=(wifi.AuthMode.WPA2, wifi.AuthMode.PSK))
        return "wpa2"
    wifi.radio.start_ap(ssid=ssid, channel=CHANNEL)
    return "open"

wifi.radio.enabled = True
AP_MODE = "none"
try:
    AP_MODE = start_ap("telemetry-br")
except Exception as ex:
    print("warning: could not pin channel", CHANNEL, "-", ex)

e = espnow.ESPNow(buffer_size=2048)

def emit(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")))
    sys.stdout.write("\n")

def cfg(t="cfg"):
    emit({"t": t, "role": "bridge", "proto": PROTO, "channel": CHANNEL, "magic": MAGIC, "node": NODE_ID,
          "ap": AP_MODE, "value": {"name": VALUE_NAME, "units": VALUE_UNITS, "max": VALUE_MAX}})

cfg("hello")

def decode(msg):
    """Fields and CRC check of an accepted frame, or None if it isn't one of ours."""
    if len(msg) != 16 or msg[0] != MAGIC or msg[3] != MSG_TYPE:
        return None, False
    if NODE_ID and msg[2] != NODE_ID:
        return None, False
    body, crc_rx = msg[:12], struct.unpack_from("<I", msg, 12)[0]
    crc_ok = (binascii.crc32(body) & 0xFFFFFFFF) == crc_rx
    magic, ver, node_id, msg_type, seq, echo_us, dist_mm = struct.unpack_from("<BBBB I H H", body, 0)
    valid = dist_mm != 0xFFFF
    fields = {
        "node_id": node_id, "seq": seq,
        "echo_us": echo_us,
        "dist_mm": (dist_mm if valid else None),
        "valid": valid,
    }
    return fields, crc_ok

def command(line):
    global MAGIC, NODE_ID, last_seq
    parts = line.split()
    try:
        if len(parts) == 2 and parts[0].upper() in ("MAGIC", "NODE"):
            n = int(parts[1], 0)
            if not 0 <= n <= 255:
                raise ValueError
            if parts[0].upper() == "MAGIC":
                MAGIC = n
            else:
                NODE_ID = n
            last_seq = None          # a different sender: don't count a gap across it
            cfg()
        elif len(parts) == 1 and parts[0].upper() == "CFG?":
            cfg()
        else:
            emit({"t": "error", "msg": "commands: MAGIC <0-255> | NODE <0-255> | CFG?"})
    except ValueError:
        emit({"t": "error", "msg": "value must be 0-255"})

last_seq = None
last_rx = time.monotonic_ns() // 1_000_000
idle_sent = False
ignored = 0
STATS_NS = 2_000_000_000
next_stats = time.monotonic_ns() + STATS_NS
line = ""

while True:
    now = time.monotonic_ns() // 1_000_000
    if e:
        p = e.read()
        if p is not None:
            msg = bytes(p.msg)
            fields, crc_ok = decode(msg)
            if fields is None:
                ignored += 1
            else:
                idle_sent = False
                last_rx = now
                seq = fields["seq"]
                gap = 0
                # A frame that failed its CRC has an untrustworthy seq: report it,
                # but don't let it move the gap counter.
                if crc_ok:
                    if last_seq is not None:
                        gap = (seq - last_seq - 1) & 0xFFFFFFFF
                        if gap > 1000:
                            gap = 0
                    last_seq = seq
                emit({
                    "t": "pkt", "seq": seq, "mac": binascii.hexlify(bytes(p.mac)).decode(),
                    "rssi": p.rssi, "len": len(msg), "hex": binascii.hexlify(msg).decode(),
                    "crc_ok": crc_ok, "ms": p.time, "fields": fields, "gap": gap,
                })

    if (now - last_rx) > IDLE_MS and not idle_sent:
        emit({"t": "idle", "ms": now})
        idle_sent = True
    if time.monotonic_ns() >= next_stats:
        next_stats = time.monotonic_ns() + STATS_NS
        emit({"t": "stats", "ignored": ignored, "overflow": e.read_failure})

    while supervisor.runtime.serial_bytes_available:
        c = sys.stdin.read(1)
        if not c:
            break
        if c in "\r\n":
            if line.strip():
                command(line.strip())
            line = ""
        elif len(line) < 80:
            line += c
    if not e:
        time.sleep(0.002)
