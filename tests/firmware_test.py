#!/usr/bin/env python3
"""
firmware_test.py — runs the bridge and node firmware together against a fake
ESP-NOW radio (tests/airsim.py) and checks what the bridge prints.
CircuitPython modules are mocked; this checks logic, not the radio.
    python tests/firmware_test.py
"""
import os, re, struct, sys, time, types, zlib
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import airsim
airsim.install()
from airsim import Air, wait_for, json_lines

FW = os.path.join(HERE, '..', 'firmware')
failures = []


def check(cond, msg):
    print(('  ok    ' if cond else '  FAIL  ') + msg)
    if not cond:
        failures.append(msg)


def of(board, t):
    return [o for o in json_lines(board) if o.get('t') == t]


def setline(name, value):
    """Rewrite a `NAME = ...` line the way the page's installer does."""
    return lambda s: re.sub(r'^%s\s*=\s*\S+' % name, '%s = %s' % (name, value), s, count=1, flags=re.M)


def chain(*fs):
    def f(s):
        for g in fs:
            s = g(s)
        return s
    return f

print('telemetry: bridge + sensor (pulse from the mock sensor) + a second sensor (node 2)')
pulse = {'us': 1166}
air = Air()
br = air.board('bridge', FW + '/bridge/code.py')
s1 = air.board('sensor', FW + '/sensor/code.py', pins={'D3:pulse': lambda: pulse['us']})
s2 = air.board('sensor2', FW + '/sensor/code.py', setline('NODE_ID', 2), pins={'D3:pulse': lambda: 500})
air.start()
check(wait_for(lambda: len(of(br, 'pkt')) >= 5), 'bridge decodes packets')
hello = of(br, 'hello')
check(hello and hello[0]['proto'] == 2 and hello[0]['value']['units'] == 'mm', 'hello has proto 2 and value labels')
f = of(br, 'pkt')[0]['fields']
check(f['echo_us'] == 1166 and f['dist_mm'] == 200, 'echo 1166 us -> 200 mm (%s)' % f)
check(all(o['fields']['node_id'] == 1 for o in of(br, 'pkt')), 'only node 1 passes the default filter')
check(all(o['crc_ok'] for o in of(br, 'pkt')), 'CRC ok')
t0 = time.monotonic(); n0 = len(of(br, 'pkt')); time.sleep(2.0)
rate = (len(of(br, 'pkt')) - n0) / (time.monotonic() - t0)
check(7 <= rate <= 12, 'about 10 packets/s (%.1f)' % rate)
pulse['us'] = 38000
check(wait_for(lambda: not of(br, 'pkt')[-1]['fields']['valid']), 'a 38 ms pulse (sensor gave up) is "no echo"')
check(of(br, 'pkt')[-1]['fields']['dist_mm'] is None, '... with dist_mm null')
pulse['us'] = None
time.sleep(0.5)
check(not of(br, 'pkt')[-1]['fields']['valid'], 'no pulse at all is "no echo" too')
br.write('NODE 2\n')
check(wait_for(lambda: any(o['fields']['node_id'] == 2 for o in of(br, 'pkt'))), 'NODE 2 switches to the other sensor')
check(not any(o['gap'] for o in of(br, 'pkt')), 'no false gap when switching sensors')
check(wait_for(lambda: of(br, 'stats') and of(br, 'stats')[-1]['ignored'] > 0, 3), 'stats counts the ignored sensor')
check(br.ap and br.ap['open'] and s1.ap['open'], 'AP_PASSWORD "" leaves the channel-pinning AP open')
check(hello and hello[0].get('ap') == 'open', 'hello reports "ap": "open"')
check(any('telemetry-tx is OPEN' in l for l in s1.lines()), 'the sensor warns that its AP is open')
br.write('MAGIC 0x42\n')
check(wait_for(lambda: of(br, 'cfg') and of(br, 'cfg')[-1]['magic'] == 0x42), 'MAGIC 0x42 is accepted and confirmed in cfg')
time.sleep(0.4); n0 = len(of(br, 'pkt')); time.sleep(0.6)
check(len(of(br, 'pkt')) == n0, 'no frames pass while the magic byte does not match')
br.write('MAGIC 300\n')
check(wait_for(lambda: any(o.get('t') == 'error' for o in json_lines(br))), 'MAGIC 300 is refused')
errs = air.stop()
check(not errs, 'no board raised: %s' % errs)


def frame(seq, magic=0xA5, node=1, good_crc=True):
    body = struct.pack('<BBBB I H H', magic, 1, node, 0x30, seq, 1166, 200)
    crc = zlib.crc32(body) & 0xFFFFFFFF
    return body + struct.pack('<I', crc if good_crc else crc ^ 0xFFFFFFFF)


print('\nbridge: a frame with a bad CRC does not move the gap counter')
air = Air()
br = air.board('bridge', FW + '/bridge/code.py')
air.start()
wait_for(lambda: of(br, 'hello'))
fake = types.SimpleNamespace(name='fake', mac=bytes.fromhex('7c9ebd0000aa'))
for seq, ok in [(10, True), (11, True), (500, False), (12, True), (14, True)]:
    air.deliver(fake, b'\xff' * 6, frame(seq, good_crc=ok))
    time.sleep(0.05)
wait_for(lambda: len(of(br, 'pkt')) >= 5)
pk = of(br, 'pkt')
check([o['crc_ok'] for o in pk] == [True, True, False, True, True], 'bad CRC is reported as crc_ok false (%s)' % [o['crc_ok'] for o in pk])
check([o['gap'] for o in pk] == [0, 0, 0, 0, 1], 'gaps ignore the corrupt frame and count the real loss (%s)' % [o['gap'] for o in pk])
errs = air.stop()
check(not errs, 'no board raised: %s' % errs)

print('\nbridge + sensor on a lossy radio: gap equals the seq jump')
air = Air(loss=0.3, seed=7)
br = air.board('bridge', FW + '/bridge/code.py')
s1 = air.board('sensor', FW + '/sensor/code.py', pins={'D3:pulse': lambda: 1166})
air.start()
check(wait_for(lambda: len(of(br, 'pkt')) >= 20), 'packets arrive through 30% loss')
pk = of(br, 'pkt')
pairs = list(zip(pk, pk[1:]))
check(all(b['gap'] == b['seq'] - a['seq'] - 1 for a, b in pairs), 'every gap is seq delta - 1')
check(sum(b['gap'] for a, b in pairs) > 0, 'some loss was counted')
errs = air.stop()
check(not errs, 'no board raised: %s' % errs)

print('\nAP_PASSWORD set: the access point is WPA2')
air = Air()
pw = setline('AP_PASSWORD', '"correct-horse-42"')
br = air.board('bridge', FW + '/bridge/code.py', pw)
s1 = air.board('sensor', FW + '/sensor/code.py', pw, pins={'D3:pulse': lambda: 1166})
air.start()
check(wait_for(lambda: of(br, 'hello')), 'bridge starts with a password')
check(br.ap and br.ap['password'] == 'correct-horse-42' and not br.ap['open'], 'bridge AP has the password')
check(s1.ap and s1.ap['password'] == 'correct-horse-42', 'sensor AP has the password')
check(of(br, 'hello')[0].get('ap') == 'wpa2', 'hello reports "ap": "wpa2"')
check(wait_for(lambda: any('wifi ap wpa2' in l for l in s1.lines())), 'sensor ready line says wpa2')
errs = air.stop()
check(not errs, 'no board raised: %s' % errs)

print('\n%d failure(s)' % len(failures) if failures else '\nall firmware checks passed')
sys.exit(1 if failures else 0)
