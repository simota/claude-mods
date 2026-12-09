#!/usr/bin/env python3
"""aggregate.py <plan.json> <results-dir> [conds...]: per-run totals, task medians, representative scores, preregistered decision"""
import json, statistics, sys, os
plan = json.load(open(sys.argv[1])); R = sys.argv[2]
order = sys.argv[3:] or ['C', 'B', 'A']  # smallest first
jm = json.load(open(f'{R}/judge/map.json')); inv = {v: k for k, v in jm.items()}
rows = []
for p in plan:
    s = json.load(open(f"{R}/{p['runid']}.json"))
    j = json.load(open(f"{R}/judge/{inv[p['runid']]}.json"))['scores']
    a = json.load(open(f"{R}/audit/{p['runid']}.json"))
    total = round(s['auto'] + j['J1'] + j['J2'] + j['J3'], 2)
    rows.append({**p, 'auto': s['auto'], 'judge': j['J1'] + j['J2'] + j['J3'], 'total': total, 'mandatory': s['mandatory_pass'], 'check_exit': s['check']['exit'],
                 'contaminated': a['contaminated'], 'usage': a['usage'], 'tool_calls': a['tool_calls'], 'exposure': sorted(a['exposure'])})
tasks = sorted({r['task'] for r in rows})
summary = {}
for c in order:
    per = {}
    for t in tasks:
        xs = [r for r in rows if r['cond'] == c and r['task'] == t]
        if not xs: continue
        sc = [r['total'] for r in xs]
        per[t] = {'scores': sc, 'median': statistics.median(sc), 'range': [min(sc), max(sc)], 'mandatory_pass_runs': sum(r['mandatory'] for r in xs), 'min_quality': sum(r['mandatory'] for r in xs) >= 2}
    summary[c] = {'tasks': per, 'rep': statistics.mean(v['median'] for v in per.values()), 'min_quality': all(v['min_quality'] for v in per.values())}
inc = order[0]; log = []
for c in order[1:]:
    a, b = summary[c], summary[inc]
    better = a['rep'] >= b['rep'] + 2 and all(a['tasks'][t]['median'] >= b['tasks'][t]['median'] for t in tasks) and a['min_quality']
    log.append(f"{c} vs {inc}: rep {a['rep']:.2f} vs {b['rep']:.2f}; per-task {[a['tasks'][t]['median'] for t in tasks]} vs {[b['tasks'][t]['median'] for t in tasks]}; min_quality {a['min_quality']} -> {'adopt ' + c if better else 'keep ' + inc}")
    if better: inc = c
print(json.dumps({'rows': rows, 'summary': summary, 'decision': {'adopted': inc, 'incumbent_min_quality': summary[inc]['min_quality'], 'log': log}}, indent=1))
