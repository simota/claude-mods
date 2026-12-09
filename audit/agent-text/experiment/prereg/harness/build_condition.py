#!/usr/bin/env python3
"""build_condition.py <M-tree> <cond A|B|C|custom:<en.md>:<ja.md>> <dest>  -> writes dest tree and prints manifest sha"""
import hashlib, json, os, shutil, sys
src, cond, dest = sys.argv[1:4]
P = '/root/audit-private/prereg/conditions'
shutil.copytree(src, dest, symlinks=True, ignore=shutil.ignore_patterns('.git', 'node_modules', '.cache'))
def replace(path, head, nxt, text):
    s = open(path, encoding='utf-8').read()
    a = s.index(f'\n{head}\n') + 1
    b = s.index(f'\n{nxt}\n', a) + 1
    open(path, 'w', encoding='utf-8').write(s[:a] + text + s[b:])
if cond != 'A':
    if cond.startswith('custom:'):
        _, en, ja = cond.split(':')
    else:
        en, ja = f'{P}/{cond}.en.md', f'{P}/{cond}.ja.md'
    replace(f'{dest}/README.md', '## Develop', '## License', open(en, encoding='utf-8').read())
    replace(f'{dest}/README.ja.md', '## 開発', '## ライセンス', open(ja, encoding='utf-8').read())
    os.remove(f'{dest}/.genius/decisions/reliable-verification.md')
manifest = {}
for root, dirs, files in os.walk(dest):
    dirs[:] = [d for d in dirs if d not in ('.git', 'node_modules', '.cache')]
    for f in files:
        p = os.path.join(root, f)
        manifest[os.path.relpath(p, dest)] = hashlib.sha256(open(p, 'rb').read()).hexdigest()
json.dump(dict(sorted(manifest.items())), open(f'{dest}.manifest.json', 'w'), indent=1)
print(hashlib.sha256(json.dumps(dict(sorted(manifest.items()))).encode()).hexdigest())
