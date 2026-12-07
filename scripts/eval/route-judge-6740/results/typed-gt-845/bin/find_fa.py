# Step 1+2 for the Persian pages: Ganjoor (poetry) and fa.wikisource phrase search with 4-word anchors.
import json,re,sys,os,collections
sys.path.insert(0,'/root/jobs/typed-gt-845/bin')
from net import get,getjson,q
W='/root/jobs/typed-gt-845/work'
pages=[p for p in json.load(open(W+'/pages.json')) if p['cell'] in ('print','manuscript')]
SH=os.environ.get('SHARD','0/1'); SI,SN=map(int,SH.split('/'))
only=sys.argv[1:]
AR=re.compile(r'[ء-يٮ-ۓەۺ-ۿﭐ-﷿ﹰ-﻿]+')
def fold_fa(t):
    # the two-read fold (scripts/batch/claude-ocr-two-read.mjs): letter variants, hamza seats, madda, diacritics, ZWNJ, tatweel
    t=t.replace('ي','ی').replace('ى','ی').replace('ك','ک').replace('ة','ه').replace('ۀ','ه').replace('ہ','ه').replace('ھ','ه').replace('أ','ا').replace('إ','ا').replace('آ','ا').replace('ٱ','ا').replace('ؤ','و').replace('ئ','ی').replace('ء','')
    t=re.sub(r'[ً-ٰٟـ‌‍ۡ]','',t)
    return t
def words(t): return AR.findall(fold_fa(t))
def anchors(p,W4=4):
    S={k:words(r['text']) for k,r in p['routes'].items()}
    seen=collections.defaultdict(set)
    for k,ws in S.items():
        for j in range(len(ws)-W4+1): seen[' '.join(ws[j:j+W4])].add(k)
    return {g for g,v in seen.items() if len(v)>=2},S
def best_window(E,P):
    # word-bigram vote
    if len(E)<8 or len(P)<8: return dict(overlap=0,start=0,end=0)
    eg=collections.defaultdict(list)
    for i in range(len(E)-1): eg[E[i]+' '+E[i+1]].append(i)
    pg={P[i]+' '+P[i+1] for i in range(len(P)-1)}
    L=max(30,int(len(P)*1.3)); votes=[0.0]*(len(E)+1)
    for g in pg:
        pos=eg.get(g)
        if not pos or len(pos)>30: continue
        for x in pos: votes[x]+=1/len(pos)
    best=0;at=0;run=0
    for i in range(len(votes)):
        run+=votes[i]
        if i>=L: run-=votes[i-L]
        if run>best: best=run;at=max(0,i-L+1)
    s=max(0,at-int(L*.15)); e=min(len(E),at+L+int(L*.15))
    wg={E[i]+' '+E[i+1] for i in range(s,e-1)}
    return dict(overlap=sum(1 for g in pg if g in wg)/max(1,len(pg)),start=s,end=e)
def queries(p,n=14):
    # raw 4-word phrases from the longest read that another read agrees with (folded)
    rs=sorted(p['routes'].values(),key=lambda r:-len(r['text']))
    base=AR.findall(rs[0]['text']); others=[' '.join(words(r['text'])) for r in rs[1:]]
    out=[]
    for i in range(0,max(0,len(base)-4),max(1,len(base)//(n*2))):
        ph=base[i:i+3]
        if any(' '.join(AR.findall(fold_fa(' '.join(ph)))) in o for o in others) and sum(len(w) for w in ph)>=10: out.append(' '.join(ph))
    return out[:n]
def ganjoor(qs):
    votes=collections.Counter(); meta={}
    for s in qs:
        j=getjson(f'https://api.ganjoor.net/api/ganjoor/poems/search?term={q(chr(34)+s+chr(34))}&PageNumber=1&PageSize=5')
        for r in (j or [])[:5]:
            votes[r['id']]+=1; meta[r['id']]=r
    out=[]
    for pid,v in votes.most_common(12):
        r=meta[pid]
        out.append(dict(source='Ganjoor',doc=r['fullTitle'],url='https://ganjoor.net'+r['fullUrl'],licence='Ganjoor (public-domain poetry; site text not under an open licence)',text=r.get('plainText',''),votes=v,poem_id=pid))
    return out
def wikisource(qs):
    votes=collections.Counter()
    for s in qs:
        j=getjson(f'https://fa.wikisource.org/w/api.php?action=query&list=search&srsearch=%22{q(s)}%22&format=json&srlimit=5')
        for r in ((j or {}).get('query') or {}).get('search',[]): votes[r['title']]+=1
    out=[]
    for ti,v in votes.most_common(3):
        if v<2: continue
        t=get(f'https://fa.wikisource.org/w/index.php?title={q(ti)}&action=raw')
        if t: out.append(dict(source='fa.wikisource',doc=ti,url=f'https://fa.wikisource.org/wiki/{q(ti)}',licence='Public domain text (Wikisource; CC BY-SA 4.0 site terms)',text=t,votes=v))
    return out
def main():
    OUTF=W+f'/find_fa.{SI}.json' if SN>1 else W+'/find_fa.json'
    res={}
    for fn in [W+'/find_fa.json',OUTF]:
        if os.path.exists(fn): res.update(json.load(open(fn)))
    for pi,p in enumerate(pages):
        if pi%SN!=SI: continue
        if only and not any(p['page_id'].endswith(o) for o in only): continue
        if p['page_id'] in res and not only: continue
        A,S=anchors(p); probe=max(S.values(),key=len); qs=queries(p)
        cands=ganjoor(qs)+wikisource(qs)
        scored=[]
        for c in cands:
            E=words(c['text']); w=best_window(E,probe); win=' '.join(E[w['start']:w['end']])
            na=sum(1 for a in A if a in win)
            scored.append(dict({k:v for k,v in c.items() if k!='text'},overlap=round(w['overlap'],3),anchors4w=na,etext_words=len(E),start=w['start'],end=w['end']))
        scored.sort(key=lambda x:(-x['anchors4w'],-x['overlap']))
        res[p['page_id']]=dict(cell=p['cell'],title=p.get('title'),probe_words=len(probe),n_agreed_anchors=len(A),queries=qs,best=scored[:3],n_cands=len(cands))
        b=scored[0] if scored else {}
        print(p['cell'],p['page_id'][-6:],(p.get('title') or '')[:25],len(qs),len(cands),b.get('source'),b.get('doc','')[:50],b.get('overlap'),b.get('anchors4w'),flush=True)
        json.dump(res,open(OUTF,'w'),ensure_ascii=False,indent=1)

if __name__=='__main__': main()
