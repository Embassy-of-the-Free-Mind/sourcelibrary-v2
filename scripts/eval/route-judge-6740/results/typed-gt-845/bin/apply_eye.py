# Apply the by-eye verdicts (work/eye/*.out.json) to work/spans.json: reject -> rejected+reason; adjust -> recut the span
# between new_head and new_tail found in the edition text (nearest occurrence to the old span).
import json,sys,glob,hashlib
sys.path.insert(0,'/root/jobs/typed-gt-845/bin'); sys.path.insert(0,'/root/jobs/typed-gt-845/py')
from locate import fetch,letter_map
W='/root/jobs/typed-gt-845/work'
spans=json.load(open(W+'/spans.json'))
for fn in glob.glob(W+'/eye/*.out.json'):
    for v in json.load(open(fn)):
        s=spans[v['page_id']]; s['eye']=dict(verdict=v['verdict'],reason=v['reason'],diffs=v.get('edition_diffs'))
        s['rejected']=v['verdict']=='reject'
        if v['verdict']=='adjust':
            cjk=s['cell'] in ('kor','jms','jpr'); t=fetch(s); t,pos,L,F=letter_map(t,cjk)
            a,b=s['char_from'],s['char_to']
            if v.get('new_head'):
                occ=[i for i in range(len(t)) if t.startswith(v['new_head'],i)]; a=min(occ,key=lambda i:abs(i-a))
            if v.get('new_tail'):
                occ=[i+len(v['new_tail']) for i in range(len(t)) if t.startswith(v['new_tail'],i)]; b=min(occ,key=lambda i:abs(i-b))
            # snap to letters
            lo=next(i for i,p in enumerate(pos) if p>=a); hi=max(i for i,p in enumerate(pos) if p<b)+1
            s.update(char_from=pos[lo],char_to=pos[hi-1]+1,letters=hi-lo,head=L[lo:lo+25],tail=L[hi-25:hi],
                     span_sha256=hashlib.sha256(t[pos[lo]:pos[hi-1]+1].encode()).hexdigest(),manual=True)
            print('adjusted',v['page_id'][-6:],s['letters'])
json.dump(spans,open(W+'/spans.json','w'),ensure_ascii=False,indent=1)
print(sum(1 for s in spans.values() if not s.get('rejected')),'kept of',len(spans))
