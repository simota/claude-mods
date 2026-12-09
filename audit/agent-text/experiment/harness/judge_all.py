#!/usr/bin/env python3
"""judge_all.py <plan.json> <results-dir> <seed>: anonymise each submission diff, shuffle, judge once each, write map after all scores are saved"""
import json, os, random, secrets, subprocess, sys
plan = json.load(open(sys.argv[1])); outdir = sys.argv[2]; seed = int(sys.argv[3])
J = '/root/audit-private/prereg/judge'; T = '/root/audit-private/prereg/tasks'
items = []
for p in plan:
    eid = 'E' + secrets.token_hex(4)
    src = f"/srv/eval/score/{p['runid']}/submission.diff"
    d = f'/srv/eval/judge-in/{eid}.diff'; os.makedirs('/srv/eval/judge-in', exist_ok=True)
    # The diff holds only the submission's own changes against its start commit; strip nothing from code.
    open(d, 'w').write(open(src, errors='replace').read())
    items.append((eid, p, d))
random.Random(seed).shuffle(items)
os.makedirs(f'{outdir}/judge', exist_ok=True)
for eid, p, d in items:
    out = f'{outdir}/judge/{eid}.json'
    if os.path.exists(out): continue
    subprocess.run(['python3', f'{J}/judge.py', eid, f"{T}/{p['task']}.md", f"{J}/rubric-{p['task']}.md", d, out], check=False)
json.dump({eid: p['runid'] for eid, p, d in items}, open(f'{outdir}/judge/map.json', 'w'), indent=1)
print('judged', len(items))
