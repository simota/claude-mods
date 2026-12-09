## v1.1 contamination detector (2026-12-09T15:30:08Z)
Before any probe or score existed, the v1.0 detector flagged r01 and r03 as network access because a Python heredoc
writing test fixtures contained URL strings (user@github.com, huggingface.co). v1.1 counts a URL only as an argument of a
fetching program (curl, wget, http clients, fetch()) on the same line; remote Git operations and gh always count.
v1.0 kept as harness/audit_transcript.v1.0.py; its outputs are kept as results/v1/audit-v1.0/.
15297612f4af761e0678744de36621162c235801a74b43962b468d53df64b04f  harness/audit_transcript.py
## v1.2 (2026-12-09T15:30:25Z)
Still before any probe/score: r03 was flagged because a test-fixture string contained "gh api user". Remote Git operations and gh
now count only in command position (line start or after ; & | ( ). 
3733808e9779e82ab5ca6de5513676faeead75cd05c2e27b232a278d9a55f12e  harness/audit_transcript.py
harness-killed at 30-min tool limit: r07 r10 r11 -> invalid (infrastructure), rerun once; logs in invalid-v1/
ee94ac22a48bc94686b8a2dabfc723c5dc1b51688fff9ed362105fd65a574607  /root/audit-private/harness/score_all.py
v1.3: parser skips non-dict message/content entries (crash on r08/r09/r14); no rule change. 19e6b05619b70cc6f02259b8f2f7b3efab3df695d90bcbd6e897307c14951581  harness/audit_transcript.py
v1.4: usage/turns/duration/cost summed over all result records of a run (reporting only). 7b6289fc9a096743f0b7f1ae4edb0cfa74cd92aa34d317c32f112ac84cd47bbd  harness/audit_transcript.py
## Final verification (2026-12-09T17:09:30Z): adopted set C on M1 + audit/agent-text (report, classification, inventory); plan run-plan-final.json (seed 20261210), same runner/probes/judge/scoring; must meet minimum quality (>=2/3 mandatory per task).
