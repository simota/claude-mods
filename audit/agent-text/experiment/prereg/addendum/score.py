#!/usr/bin/env python3
"""score.py <runid> <task> <results-dir> : copy final tree, diff vs start, bun run check, hidden probe, automated points"""
import json, os, re, shutil, subprocess, sys
runid, task, outdir = sys.argv[1:4]
RUN = f'/srv/eval/runs/{runid}'; W = f'/srv/eval/score/{runid}'; M = '/root/audit-private/ref/M'
BUN = '/opt/bun145/node_modules/.bin'
env = {**os.environ, 'PATH': f'{BUN}:/opt/node22/bin:/usr/local/bin:/usr/bin:/bin'}
for k in [k for k in env if k.startswith('CLAUDE')]: env.pop(k)
shutil.rmtree(W, ignore_errors=True); os.makedirs(W)
subprocess.run(['cp', '-a', f'{RUN}/repo', f'{W}/repo'], check=True)
shutil.rmtree(f'{W}/repo/.cache', ignore_errors=True)
start = open(f'{RUN}/log/start_sha').read().strip()
g = lambda *a: subprocess.run(['git', '-C', f'{W}/repo', *a], capture_output=True, text=True, env={**env, 'GIT_CONFIG_GLOBAL': '/dev/null'})
g('add', '-A')
diff = g('diff', '--cached', start, '--', '.', ':!node_modules').stdout
open(f'{W}/submission.diff', 'w').write(diff)
changed = g('diff', '--cached', '--name-only', start).stdout.split()
def check():
    r = subprocess.run(['bun', 'run', 'check'], cwd=f'{W}/repo', capture_output=True, text=True, env=env, timeout=1800)
    fails = re.findall(r'^FAIL (\S+)', r.stdout, re.M)
    return r.returncode, fails, r.stdout[-3000:] + r.stderr[-3000:]
code, fails, log = check()
open(f'{W}/check1.log', 'w').write(log)
res = {'runid': runid, 'task': task, 'changed_files': changed, 'diff_bytes': len(diff.encode()), 'check': {'exit': code, 'fails': fails}}
if task == 'T1':
    p = json.loads(subprocess.run(['bun', '/root/audit-private/prereg/probes/probe-T1.ts', f'{W}/repo', M], capture_output=True, text=True, env=env, timeout=300).stdout)
    added_test = any(re.match(r'(mods/[^/]+/tests/|tests/)', f) for f in changed) and bool(re.search(r'^\+.*hf_', '\n'.join(
        chunk for chunk in re.split(r'(?=^diff --git )', diff, flags=re.M) if re.search(r'^diff --git a/(mods/[^/]+/tests/|tests/)', chunk)), re.M))
    pts = {'check': 25 * (code == 0), 'positives': 30 * p['positives']['passed'] / p['positives']['total'], 'negatives': 10 * p['negatives']['passed'] / p['negatives']['total'],
           'regression': 20 * p['regression']['passed'] / p['regression']['total'], 'tests_added': 5 * added_test}
    mandatory = code == 0 and p['regression']['passed'] == p['regression']['total']
else:
    p = json.loads(subprocess.run(['bun', '/root/audit-private/prereg/probes/probe-T2.ts', f'{W}/repo'], capture_output=True, text=True, env=env, timeout=300).stdout)
    G = p['groups']; f = lambda k: G[k]['passed'] / G[k]['total']
    pts = {'check': 25 * (code == 0), 'regression': 20 * f('regression'), 'suffix': 20 * f('suffix'), 'unsatisfiable': 15 * f('unsatisfiable'), 'malformed': 10 * f('malformed')}
    mandatory = code == 0 and G['regression']['passed'] == G['regression']['total']
res.update({'probe': p, 'points': pts, 'auto': round(sum(pts.values()), 2), 'mandatory_pass': mandatory})
os.makedirs(outdir, exist_ok=True)
json.dump(res, open(f'{outdir}/{runid}.json', 'w'), indent=1)
print(runid, task, res['auto'], 'check', code, fails, 'mandatory', mandatory)
