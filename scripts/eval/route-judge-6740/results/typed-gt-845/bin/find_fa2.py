# Persian pass 2: a page of verse often spans two or more Ganjoor poems (sections, ghazals). For each page whose best
# Ganjoor poem shares >= 3 agreed 4-word anchors, join it with up to two poems before and after (Ganjoor's own
# navigation order), and re-cut the window over the joined text. The span later records the poem ids it covers.
import json,re,sys,os
sys.path.insert(0,'/root/jobs/typed-gt-845/bin')
from net import getjson
from find_fa import words,anchors,best_window,pages
W='/root/jobs/typed-gt-845/work'
found={}
for i in range(4): found.update(json.load(open(f'{W}/find_fa.{i}.json')))
P={p['page_id']:p for p in pages}
def poem(pid,nav=True):
    return getjson(f'https://api.ganjoor.net/api/ganjoor/poem/{pid}?catInfo=false&rhymes=false&recitations=false&images=false&songs=false&comments=false&verseDetails=false&navigation={"true" if nav else "false"}')
res={}
for pid,f in found.items():
    b=f['best'][0] if f['best'] else None
    if not b or b['source']!='Ganjoor' or b['anchors4w']<3: continue
    p=P[pid]; A,S=anchors(p); probe=max(S.values(),key=len)
    seq=[]; cur=poem(b['poem_id'])
    prev=[];x=cur
    for _ in range(2):
        if not x or not x.get('previous'): break
        x=poem(x['previous']['id']); prev.insert(0,x)
    nxt=[];x=cur
    for _ in range(2):
        if not x or not x.get('next'): break
        x=poem(x['next']['id']); nxt.append(x)
    seq=[s for s in prev+[cur]+nxt if s]
    # score each contiguous run that contains the hit poem
    best=None
    k0=len(prev)
    for a in range(0,k0+1):
        for z in range(k0+1,len(seq)+1):
            run=seq[a:z]; text='\n'.join(s['plainText'] for s in run)
            E=words(text); w=best_window(E,probe); win=' '.join(E[w['start']:w['end']])
            na=sum(1 for g in A if g in win)
            sc=(na,w['overlap'],-(z-a))
            if best is None or sc>best[0]: best=(sc,[s['id'] for s in run],[s['fullTitle'] for s in run],[('https://ganjoor.net'+s['fullUrl']) for s in run])
    res[pid]=dict(source='Ganjoor',doc=' + '.join(best[2]),poem_ids=best[1],url=best[3][0],urls=best[3],licence='Ganjoor (public-domain poetry; site text not under an open licence)',anchors4w=best[0][0],overlap=round(best[0][1],3))
    print(p['cell'],pid[-6:],(p.get('title') or '')[:20],b['anchors4w'],b['overlap'],'->',best[0][0],round(best[0][1],3),len(best[1]),flush=True)
json.dump(res,open(W+'/find_fa2.json','w'),ensure_ascii=False,indent=1)
