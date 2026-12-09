#!/usr/bin/env python3
"""compare_manifests.py a.manifest.json b.manifest.json -> lists differing paths; exit 1 if any path outside the allowed set differs"""
import json, sys
ALLOWED = {'README.md', 'README.ja.md', '.genius/decisions/reliable-verification.md'}
a, b = (json.load(open(p)) for p in sys.argv[1:3])
diff = sorted(p for p in set(a) | set(b) if a.get(p) != b.get(p))
bad = [p for p in diff if p not in ALLOWED]
print(json.dumps({'differs': diff, 'disallowed': bad}))
sys.exit(1 if bad else 0)
