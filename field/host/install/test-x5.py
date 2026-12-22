import json, re, subprocess, time
p = subprocess.Popen(['/opt/robot360-x5/robot360-x5'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
n = 0
def ask(op):
    global n
    n += 1; t = time.time()
    p.stdin.write(json.dumps({'id': n, 'op': op}) + '\n'); p.stdin.flush()
    for line in p.stdout:
        try: r = json.loads(line)
        except ValueError: print('  ', line.rstrip()[:300]); continue
        if r.get('id') == n: break
    else: r = {'ok': False, 'error': 'helper ended'}
    print(time.strftime('%H:%M:%S'), op, '%.1fs' % (time.time() - t), re.sub(r'X5 [A-Z0-9]{6}\b', 'X5 ******', json.dumps({k: r.get(k) for k in ('ok', 'woke', 'recording', 'battery', 'file', 'error') if k in r})), flush=True)
    return r
r = ask('wake')
if r.get('ok') and r.get('recording') is False:
    if ask('start').get('ok'):
        time.sleep(5); ask('status'); time.sleep(5)
        ask('stop'); time.sleep(1); ask('status')
elif r.get('recording'): print('The X5 is already recording, so start and stop were not tried.')
p.stdin.close()
try: p.wait(15)
except subprocess.TimeoutExpired: p.kill()
