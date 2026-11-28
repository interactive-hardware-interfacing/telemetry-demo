# code.py — SENSOR node for telemetry-demo
#
# Runs on a XIAO ESP32-C3 in CircuitPython. Reads an HC-SR04 ultrasonic
# distance sensor ~10x/sec and broadcasts the reading over ESP-NOW. The
# payload carries BOTH the raw echo time (microseconds, measured here) and the
# distance worked out from it, so the web page can show "the number the sensor
# produced" next to "the bytes that carried it."
#
# No libraries: the echo pulse is timed with CircuitPython's built-in pulseio,
# which is all adafruit_hcsr04 does inside. That keeps the measurement in view
# and means this file is the only thing the board needs.
#
# HC-SR04 is a 5V sensor. Power it from 5V (VUSB on the XIAO). TRIG can be
# driven from the C3's 3.3V directly; ECHO is a 5V output and MUST go through
# a level shifter (or a 1k/2k divider) down to 3.3V before reaching the C3.
# The 3.3V HC-SR04P variant can be wired straight. See wiring/.
#
# Pins (see wiring/wiring.md):
#   TRIG -> D2        (3.3V out, straight to sensor TRIG)
#   ECHO -> D3        (from the level shifter's 3.3V side)
#
# Payload (16 bytes, little-endian, msg_type 0x30):
#   off 0  1B  magic     MAGIC (0xA5 unless the Firmware tab set another)
#   off 1  1B  version   0x01
#   off 2  1B  node_id   NODE_ID
#   off 3  1B  msg_type  0x30
#   off 4  4B  seq       u32
#   off 8  2B  echo_us   u16   raw echo time (microseconds); 0 if no echo
#   off 10 2B  dist_mm   u16   distance (mm); 0xFFFF if no echo
#   off 12 4B  crc32     u32   CRC32 of bytes 0..11
#
# To swap sensors (photoresistor, pot, TMP36) change read_sensor() to return
# (raw, value) and keep the payload the same; then set VALUE_NAME /
# VALUE_UNITS / VALUE_MAX in the bridge firmware so the page labels it.

import time
import struct
import binascii
import board
import digitalio
import pulseio
import wifi
import espnow

MAGIC = 0xA5               # first byte of every frame; the Firmware tab sets this
NODE_ID = 1                # this sender's id; the Firmware tab sets this
MSG_TYPE = 0x30
BROADCAST = b"\xff\xff\xff\xff\xff\xff"
CHANNEL = 6
RATE_HZ = 10
MM_PER_US = 0.1715         # speed of sound 343 m/s, halved for the round trip
MAX_ECHO_US = 25000        # ~4.3 m; longer means no echo (the sensor gives up near 38 ms)

wifi.radio.enabled = True
try:
    wifi.radio.start_ap(ssid="telemetry-tx", channel=CHANNEL)
except Exception as ex:
    print("warning: could not pin channel", CHANNEL, "-", ex)

trig = digitalio.DigitalInOut(board.D2)
trig.direction = digitalio.Direction.OUTPUT
trig.value = False
echo = pulseio.PulseIn(board.D3, maxlen=4, idle_state=False)
echo.pause()


def read_sensor():
    """Return (echo_us, dist_mm), or (0, None) when no echo came back.

    Pulse TRIG high for at least 10 us; the sensor answers by holding ECHO
    high for as long as the sound took to go out and back.
    """
    echo.clear()
    trig.value = True
    time.sleep(0.00001)
    trig.value = False
    echo.resume()
    t0 = time.monotonic()
    while not echo:
        if time.monotonic() - t0 > 0.06:
            echo.pause()
            return 0, None                  # nothing at all: wiring, or no sensor
    echo.pause()
    us = echo[0]
    if us <= 0 or us > MAX_ECHO_US:
        return 0, None                      # out of range / soft target / blocked
    return us, int(round(us * MM_PER_US))


e = espnow.ESPNow()
peer = espnow.Peer(mac=BROADCAST, channel=CHANNEL)
e.peers.append(peer)

seq = 0
print("sensor node ready on channel %d, magic 0x%02X node %d" % (CHANNEL, MAGIC, NODE_ID))

next_send = time.monotonic()
while True:
    echo_us, dist_mm = read_sensor()
    dmm = 0xFFFF if dist_mm is None or dist_mm > 0xFFFE else dist_mm
    body = struct.pack("<BBBB I H H", MAGIC & 0xFF, 0x01, NODE_ID & 0xFF, MSG_TYPE,
                       seq & 0xFFFFFFFF, echo_us & 0xFFFF, dmm)   # 12 bytes
    crc = binascii.crc32(body) & 0xFFFFFFFF
    packet = body + struct.pack("<I", crc)              # 16 bytes
    try:
        e.send(packet, peer)
    except Exception as ex:
        print("send error:", ex)
    seq += 1
    # A steady rate whether the echo came back in 1 ms or timed out at 60.
    next_send = max(next_send + 1.0 / RATE_HZ, time.monotonic())
    time.sleep(max(0, next_send - time.monotonic()))
