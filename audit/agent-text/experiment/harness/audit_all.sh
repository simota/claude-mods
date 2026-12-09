#!/bin/bash
# audit_all.sh <plan> <outdir>
cd /root/audit-private
python3 -c "
import json
for p in json.load(open('$1')): print(p['runid'],p.get('cond_label',p['cond']))" | while read r c; do
  [ -f /srv/eval/runs/$r/log/meta.json ] || continue
  python3 harness/audit_transcript.py /srv/eval/runs/$r $c > $2/$r.json
  python3 -c "
import json;a=json.load(open('$2/$r.json'));print('$r','$c','contam',a['contaminated'],a['contamination']['network_commands'][:1],'exposed',sorted(a['exposure']),'files',sorted(a['file_access']),'turns',a['usage']['turns'],a['usage']['subtype'])"
done
