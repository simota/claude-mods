#!/usr/bin/env python3
"""score_all.py <plan.json> <results-dir>: sequential probes; applies the preregistered check infra-flake rule"""
import json, os, re, subprocess, sys
plan = json.load(open(sys.argv[1])); R = sys.argv[2]
BUN = '/opt/bun145/node_modules/.bin'
env = {k: v for k, v in os.environ.items() if not k.startswith('CLAUDE')}; env['PATH'] = f'{BUN}:/opt/node22/bin:/usr/local/bin:/usr/bin:/bin'
def baseline_fails():
    d = '/srv/eval/score/_baseline'
    subprocess.run(['rm', '-rf', d]); subprocess.run(['cp', '-a', '/root/audit-private/ref/M', d], check=True)
    if not os.path.exists(f'{d}/node_modules'): subprocess.run(['cp', '-a', '/home/user/claude-mods/node_modules', f'{d}/node_modules'], check=True)
    r = subprocess.run(['bun', 'run', 'check'], cwd=d, capture_output=True, text=True, env=env)
    return set(re.findall(r'^FAIL (\S+)', r.stdout, re.M))
for p in plan:
    out = f"{R}/{p['runid']}.json"
    if os.path.exists(out): continue
    subprocess.run(['python3', '/root/audit-private/harness/score.py', p['runid'], p['task'], R], env=env)
    s = json.load(open(out))
    if s['check']['exit'] != 0:
        base = baseline_fails()
        s['check']['baseline_fails'] = sorted(base)
        if s['check']['fails'] and set(s['check']['fails']) <= base:
            os.rename(out, out.replace('.json', '.first.json'))
            subprocess.run(['python3', '/root/audit-private/harness/score.py', p['runid'], p['task'], R], env=env)
            s2 = json.load(open(out)); s2['check']['rerun_after_flake'] = True; s2['check']['first'] = s['check']
            json.dump(s2, open(out, 'w'), indent=1)
        else:
            json.dump(s, open(out, 'w'), indent=1)
print('SCORED', flush=True)
