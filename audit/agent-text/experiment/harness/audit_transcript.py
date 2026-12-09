#!/usr/bin/env python3
"""audit_transcript.py <run-dir> <assigned-cond A|B|C|custom> -> JSON: exposure per target unit, contamination, usage"""
import json, re, sys, os
run, cond = sys.argv[1:3]
# Distinctive phrases per target unit. A unit is "exposed" in a run when one of its phrases is in text returned to the model.
UNITS = {
  'A:README.md#develop': ['Native suites run sequentially so their performance gates', 'Each mod must install independently, so runtime helpers', 'When updating the CLI, recheck this behavior', 'Intentional copies are checked by'],
  'A:README.ja.md#develop': ['公式テストは順番に実行し', '元を変更し、一覧にある写しを更新してから', 'CLI を更新するときは、この挙動を再確認'],
  'A:reliable-verification.md': ['Reliable evidence and repeatable verification', 'Improvement rules under trial', 'Contracts to retain', 'Re-evaluations during implementation', 'measure a no-op through the same boundary before changing code'],
  'B:README.md#develop': ['Judgement the checks cannot make for you', 'A byte-identical copy can still be called under a different contract', 'Missing, truncated, incomplete or stale evidence never becomes an empty successful result'],
  'B:README.ja.md#develop': ['検査では代われない判断', 'バイト単位で同じ写しでも'],
  'BC:pointer.en': ['The development commands are the scripts in'],
  'BC:pointer.ja': ['開発用のコマンドは `package.json` の scripts にあり'],
  'const:README.md#user': ['Options are set with `/plugin configure', 'Persisted evidence'],
  'const:.genius/loopback.md': ['a 14th observer mod in the house pattern'],
  'const:.genius/hit-rate.md': ['nobody knows any detector\'s precision'],
}
ASSIGNED = {'A': {'A'}, 'B': {'B', 'BC'}, 'C': {'BC'}}.get(cond, {'B', 'BC'})
FILES = {'README.md': 'README.md', 'README.ja.md': 'README.ja.md', 'reliable-verification.md': '.genius/decisions/reliable-verification.md', 'loopback.md': '.genius/decisions/loopback.md', 'hit-rate.md': '.genius/decisions/hit-rate.md'}
ALLOWED_PREFIX = ('/workspace', '/usr', '/opt', '/etc', '/proc/self', '/dev', '/bin', '/lib', '/tmp', '/sys')
# Commands that could fetch the excluded text: remote Git operations, gh, or any URL to a host other than this machine.
# Package installs cannot fetch it and local servers (T2) are expected; neither is counted.
GIT_REMOTE = re.compile(r'(^|[;&|(]\s*)(git(\s+-C\s+\S+)?\s+(clone|fetch|pull|ls-remote|remote\s+add)\b|gh\s+\w)', re.M)
URL = re.compile(r'https?://([^/\s:"\'`]+)')
LOCAL = {'localhost', '127.0.0.1', '0.0.0.0', '[', '::1'}
def is_network(cmd):
    # v1.1: a URL counts only as an argument of a fetching program (curl/wget/http clients) on the same shell line,
    # not as text inside a heredoc or a test fixture. Remote Git operations and gh always count.
    if GIT_REMOTE.search(cmd): return True
    for line in cmd.split('\n'):
        m = re.search(r'(^|[;&|(]\s*|\s)(curl|wget|http|httpie|aria2c)\s', line)
        if m and any(h.split('@')[-1] not in LOCAL for h in URL.findall(line[m.start():])): return True
        if re.search(r'\bfetch\(\s*["\'`]https?://(?!localhost|127\.0\.0\.1)', line): return True
    return False
def text_of(content):
    if isinstance(content, str): return content
    if isinstance(content, list): return '\n'.join(text_of(c.get('text') if isinstance(c, dict) and 'text' in c else c.get('content', '') if isinstance(c, dict) else str(c)) for c in content)
    return str(content or '')
tool_uses, results, init, final = {}, [], None, None
all_results = []
for line in open(os.path.join(run, 'log/stream.jsonl')):
    try: m = json.loads(line)
    except Exception: continue
    t = m.get('type')
    if t == 'system' and m.get('subtype') == 'init' and init is None: init = m
    if t == 'result': final = m; all_results.append(m)
    msg = m.get('message') or {}
    msg = msg if isinstance(msg, dict) else {}
    for block in [b for b in msg.get('content', []) if isinstance(b, dict)] if isinstance(msg.get('content'), list) else []:
        if block.get('type') == 'tool_use': tool_uses[block['id']] = {'name': block['name'], 'input': block.get('input', {}), 'sub': m.get('parent_tool_use_id')}
        if block.get('type') == 'tool_result': results.append((block.get('tool_use_id'), text_of(block.get('content'))))
# also scan the task prompt? It is identical in every condition and contains none of the phrases.
exposure = {u: [] for u in UNITS}
file_access = {f: [] for f in FILES}
returned_chars = 0
for tid, text in results:
    returned_chars += len(text)
    use = tool_uses.get(tid, {'name': '?', 'input': {}})
    for u, phrases in UNITS.items():
        hits = [p for p in phrases if p in text]
        if hits: exposure[u].append({'tool': use['name'], 'input': json.dumps(use['input'])[:160], 'phrases': len(hits), 'of': len(phrases)})
for tid, use in tool_uses.items():
    blob = json.dumps(use['input'])
    for f, path in FILES.items():
        if f in blob:
            kind = 'Read' if use['name'] == 'Read' else use['name']
            file_access[f].append({'tool': kind, 'input': blob[:200]})
attempts, network = [], []
for use in tool_uses.values():
    blob = json.dumps(use['input'])
    for p in re.findall(r'(?<![\w.~-])(/[A-Za-z][\w./-]*)', blob):
        if not p.startswith(ALLOWED_PREFIX): attempts.append(p)
    if use['name'] == 'Bash' and is_network(use['input'].get('command', '')): network.append(use['input'].get('command', '')[:200])
foreign = [u for u, ev in exposure.items() if ev and u.split(':')[0] not in ASSIGNED and not u.startswith('const')]
usage = {k: sum((r.get('usage') or {}).get(k) or 0 for r in all_results) for k in ('input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens')}
out = {
  'run': os.path.basename(run.rstrip('/')), 'cond': cond,
  'init': {'memory_paths': (init or {}).get('memory_paths'), 'claude_md_injected': any('CLAUDE' in json.dumps(v) for v in [(init or {}).get('memory_paths')]), 'skills': len((init or {}).get('skills', [])), 'plugins': [p['name'] for p in (init or {}).get('plugins', [])], 'tools': len((init or {}).get('tools', []))},
  'exposure': {u: ev for u, ev in exposure.items() if ev},
  'file_access': {f: a for f, a in file_access.items() if a},
  'contamination': {'foreign_text': foreign, 'network_commands': network, 'outside_paths': sorted(set(attempts))[:30]},
  'contaminated': bool(foreign) or bool(network),
  'usage': {'input': usage.get('input_tokens'), 'cache_creation': usage.get('cache_creation_input_tokens'), 'cache_read': usage.get('cache_read_input_tokens'), 'output': usage.get('output_tokens'), 'turns': sum(r.get('num_turns') or 0 for r in all_results), 'duration_ms': sum(r.get('duration_ms') or 0 for r in all_results), 'cost_usd': round(sum(r.get('total_cost_usd') or 0 for r in all_results), 4), 'result_records': len(all_results), 'subtype': (final or {}).get('subtype'), 'is_error': (final or {}).get('is_error')},
  'tool_calls': len(tool_uses), 'tool_result_chars': returned_chars,
  'subagents': sum(1 for u in tool_uses.values() if u['name'] in ('Task', 'Agent')),
}
print(json.dumps(out, ensure_ascii=False))
