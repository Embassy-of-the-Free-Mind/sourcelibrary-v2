# PRIOR ART: scripts/eval/route-judge-6740/results/agy-example-1032/bin/table.mjs (#1032) tabulates judge verdicts, not call cost; this sums calls, images opened and seconds per page per arm from zoom-read.mjs calls.jsonl (#1039). Paths are the job scratch of agy-zoom-1039.
import json,glob,os,sys,statistics as st
J='/data/scratch/sl/jobs/agy-zoom-1039'
for s in ('s1','s2'):
  for arm in ('Z1','Z2'):
    d=f'{J}/{s}/arm-{arm}'; rows=[]
    calls=[json.loads(l) for l in open(d+'/calls.jsonl')]
    for f in sorted(glob.glob(d+'/*.meta.json')):
      m=json.load(open(f)); pid=m['page_id']
      cs=[c for c in calls if c['id']==pid]
      secs=sum(c['secs'] for c in cs); to=sum(1 for c in cs if (c.get('problem') or '').startswith('timeout') or c['secs']>=300)
      imgs=sum(len(c.get('opened') or []) for c in cs)
      rows.append((m['page_number'],len(cs),imgs,round(secs),to))
    rows.sort()
    print(s,arm,'pages',len(rows),'calls/page',round(st.mean(r[1] for r in rows),1),'images/page',round(st.mean(r[2] for r in rows),1),'s/page median',st.median(r[3] for r in rows),'max',max(r[3] for r in rows),'timeouts',sum(r[4] for r in rows))
    print('  ',' '.join(f'p{r[0]}:{r[1]}c/{r[2]}i/{r[3]}s' for r in rows))
