#!/usr/bin/env python3
"""
firmware_test.py — runs the bridge and node firmware together against a fake
ESP-NOW radio (tests/airsim.py) and checks what the bridge prints.
CircuitPython modules are mocked; this checks logic, not the radio.
    python tests/firmware_test.py
"""
import os, re, sys, time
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
errs = air.stop()
check(not errs, 'no board raised: %s' % errs)

print('\n%d failure(s)' % len(failures) if failures else '\nall firmware checks passed')
sys.exit(1 if failures else 0)
