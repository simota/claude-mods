#!/usr/bin/env python3
"""run_plan.py <plan.json> <workers> [runid-prefix-filter]: runs the plan with N workers in plan order"""
import json, subprocess, sys, threading, queue
plan = json.load(open(sys.argv[1])); workers = int(sys.argv[2])
q = queue.Queue()
for p in plan: q.put(p)
def work():
    while True:
        try: p = q.get_nowait()
        except queue.Empty: return
        cond = p.get('cond_dir') or f"/root/audit-private/conds/{p['cond']}"
        r = subprocess.run(['/root/audit-private/harness/run_one.sh', p['runid'], cond, f"/root/audit-private/prereg/tasks/{p['task']}.md", p.get('model', 'claude-sonnet-5-5')], capture_output=True, text=True)
        print(p['runid'], p['task'], r.stdout.strip()[-200:], r.stderr.strip()[-300:], flush=True)
ts = [threading.Thread(target=work) for _ in range(workers)]
for t in ts: t.start()
for t in ts: t.join()
print('ALL DONE', flush=True)
