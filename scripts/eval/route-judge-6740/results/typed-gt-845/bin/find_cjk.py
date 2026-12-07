# Step 1+2 candidate search for the CJK pages: which typed edition holds the page's text, and where.
import json,re,sys,os,collections,html as H
sys.path.insert(0,'/root/jobs/typed-gt-845/bin')
from net import get,getjson,q
from fold import fold,letters
W='/root/jobs/typed-gt-845/work'
pages=[p for p in json.load(open(W+'/pages.json')) if p['cell'] in ('kor','jms','jpr')]
SH=os.environ.get('SHARD','0/1'); SI,SN=map(int,SH.split('/'))
only=sys.argv[1:]  # page_id suffixes
# Kanripo catalogue
KRCAT=[]
for f in os.listdir('/root/jobs/typed-gt-845/cache/krcat'):
    for line in open('/root/jobs/typed-gt-845/cache/krcat/'+f,encoding='utf8'):
        m=re.match(r'^\*\*\* (KR\w+) (.+)$',line.strip())
        if m: KRCAT.append((m.group(1),m.group(2).split('-')[0].strip(),m.group(2)))
TITLE_HINT=json.load(open('/root/jobs/typed-gt-845/bin/title_hints.json')) if os.path.exists('/root/jobs/typed-gt-845/bin/title_hints.json') else {}
def kr_cands(title):
    t=re.sub(r'\s*\d+[卷巻].*$','',title); t=re.sub(r'\[.*?\]|［.*?］|\(.*?\)','',t).strip()
    t=re.sub(r'^(新編音點|新編|増註|增註|諸儒標題註疏|須溪校本|唐段少卿)','',t)
    ft=fold(t); out=[]
    for kid,kt,full in KRCAT:
        fk=fold(kt)
        if fk and fk==ft: out.append((0,kid,full))
        elif fk and len(ft)>=3 and len(fk)>=3 and (fk in ft or ft in fk): out.append((1+abs(len(fk)-len(ft)),kid,full))
    out.sort()
    return [(k,f) for _,k,f in out][:3]
def kr_text(kid):
    parts=[]
    for j in range(1,61):
        t=get(f'https://raw.githubusercontent.com/kanripo/{kid}/master/{kid}_{j:03d}.txt')
        if t is None: break
        t=re.sub(r'^#.*$','',t,flags=re.M); t=re.sub(r'<pb:[^>]+>','',t); t=re.sub(r'¶','',t)
        parts.append((j,t))
    return parts
def grams(s,n=4):
    g=collections.defaultdict(list)
    for i in range(len(s)-n+1): g[s[i:i+n]].append(i)
    return g
def best_window(E,P):
    if len(E)<20 or len(P)<20: return dict(overlap=0,start=0,end=0)
    Eg=grams(E); Pg=grams(P); L=max(60,int(len(P)*1.3))
    votes=[0.0]*(len(E)+1)
    for g in Pg:
        pos=Eg.get(g)
        if not pos or len(pos)>50: continue
        for p in pos: votes[p]+=1/len(pos)
    best=0;at=0;run=0
    for i in range(len(votes)):
        run+=votes[i]
        if i>=L: run-=votes[i-L]
        if run>best: best=run;at=max(0,i-L+1)
    s=max(0,at-int(L*.15)); e=min(len(E),at+L+int(L*.15))
    Wg=set(grams(E[s:e]).keys())
    hit=sum(1 for g in Pg if g in Wg)
    return dict(overlap=hit/max(1,len(Pg)),start=s,end=e)
def anchors(p,L=15):
    F={k:fold(r['text']) for k,r in p['routes'].items()}
    seen=collections.defaultdict(set)
    for k,s in F.items():
        for j in range(len(s)-L+1): seen[s[j:j+L]].add(k)
    return {g for g,v in seen.items() if len(v)>=2}, F
def raw_queries(p,n=8,L=8):
    # raw substrings (unfolded letters) of the longest route that are also in another route
    texts=[letters(r['text']) for r in p['routes'].values()]
    texts.sort(key=len,reverse=True)
    base=texts[0]; others=texts[1:]
    cands=[]
    for i in range(0,max(0,len(base)-L),max(1,len(base)//(n*2))):
        s=base[i:i+L]
        if re.search(r'[ぁ-ヿ]',s) and p['cell']!='jms' : pass
        if any(s in o for o in others): cands.append(s)
    return cands[:n]
def cbeta(qs):
    votes=collections.Counter()
    for s in qs:
        j=getjson(f'https://cbdata.dila.edu.tw/stable/search?q={q(s)}&rows=5')
        seen=set()
        for r in (j or {}).get('results',[])[:5]:
            k=(r['work'],r['juan'],r.get('title'))
            if k in seen: continue
            seen.add(k); votes[k]+=1
    out=[]
    for (w,ju,ti),v in votes.most_common(3):
        if v<2: continue
        j=getjson(f'https://cbdata.dila.edu.tw/stable/juans?work={w}&juan={ju}')
        h=((j or {}).get('results') or [''])[0]
        txt=re.sub(r'<[^>]+>','',h)
        out.append(dict(source='CBETA',doc=f'{w} juan {ju} {ti}',url=f'https://cbetaonline.dila.edu.tw/{w}_{int(ju):03d}',licence='CC BY-NC-SA 3.0 TW (cbeta.org/copyright)',text=H.unescape(txt),votes=v))
    return out
def itkc(qs):
    votes=collections.Counter(); meta={}
    for s in qs:
        t=get(f'https://db.itkc.or.kr/openapi/search?secId=MO_AA&keyword={q(s)}&start=0&rows=5')
        if not t: continue
        for d in re.findall(r'<doc>(.*?)</doc>',t,re.S):
            f=dict(re.findall(r"<field name='([^']+)'>(.*?)</field>",d,re.S))
            k=f.get('자료ID'); 
            if not k: continue
            votes[k]+=1; meta[k]=f
    out=[]
    for k,v in votes.most_common(3):
        if v<2: continue
        t=get(f'https://db.itkc.or.kr/dir/node?dataId={k}&viewSync=OT')
        if not t: continue
        m=re.search(r'<div class="text_body[^"]*"[^>]*>(.*?)</div>\s*</div>',t,re.S)
        body=m.group(1) if m else t
        body=H.unescape(re.sub(r'<[^>]+>','',body))
        f=meta[k]
        out.append(dict(source='ITKC 한국문집총간',doc=f"{f.get('서명')} {f.get('권차명')} {f.get('기사명')}",url=f'https://db.itkc.or.kr/dir/item?itemId=MO#/dir/node?dataId={k}',licence='ITKC (공공누리; check per item)',text=body,votes=v))
    return out
def wikisource(lang,qs):
    votes=collections.Counter()
    for s in qs:
        j=getjson(f'https://{lang}.wikisource.org/w/api.php?action=query&list=search&srsearch=%22{q(s)}%22&format=json&srlimit=5')
        for r in ((j or {}).get('query') or {}).get('search',[]): votes[r['title']]+=1
    out=[]
    for ti,v in votes.most_common(3):
        if v<2: continue
        t=get(f'https://{lang}.wikisource.org/w/index.php?title={q(ti)}&action=raw')
        if not t: continue
        t=re.sub(r'<ref[^>]*>.*?</ref>','',t,flags=re.S)
        out.append(dict(source=f'{lang}.wikisource',doc=ti,url=f'https://{lang}.wikisource.org/wiki/{q(ti)}',licence='Public domain text (Wikisource; CC BY-SA 4.0 site terms)',text=t,votes=v))
    return out
def main():
    OUTF=W+f'/find_cjk.{SI}.json' if SN>1 else W+'/find_cjk.json'
    res={}
    for fn in [W+'/find_cjk.json',OUTF]:
        if os.path.exists(fn): res.update(json.load(open(fn)))
    for pi,p in enumerate(pages):
        if pi%SN!=SI: continue
        if only and not any(p['page_id'].endswith(o) for o in only): continue
        if p['page_id'] in res and not only: continue
        A,F=anchors(p)
        probe=max(F.values(),key=len)
        qs=raw_queries(p)
        title=TITLE_HINT.get(p['page_id'],{}).get('title') or p.get('title','')
        cands=[]
        krids=TITLE_HINT.get(p['page_id'],{}).get('kanripo') or [k for k,_ in kr_cands(title)]
        for kid in krids:
            full=next((f for k,_,f in KRCAT if k==kid),kid)
            for j,t in kr_text(kid):
                cands.append(dict(source='Kanripo',doc=f'{kid} {full} juan {j}',url=f'https://github.com/kanripo/{kid}/blob/master/{kid}_{j:03d}.txt',licence='CC BY-SA (Kanripo; version not stated)',text=t,votes=0))
        cands+=cbeta(qs)
        if p['cell']=='kor': cands+=itkc(qs)
        cands+=wikisource('zh',qs)
        if p['cell']!='kor': cands+=wikisource('ja',qs)
        scored=[]
        for c in cands:
            E=fold(c['text'])
            w=best_window(E,probe)
            win=E[w['start']:w['end']]
            na=sum(1 for a in A if a in win)
            scored.append(dict({k:v for k,v in c.items() if k!='text'},overlap=round(w['overlap'],3),anchors15=na,etext_len=len(E),start=w['start'],end=w['end']))
        scored.sort(key=lambda x:(-x['anchors15'],-x['overlap']))
        res[p['page_id']]=dict(cell=p['cell'],title=p.get('title'),probe_len=len(probe),n_agreed_anchors=len(A),queries=qs,best=scored[:3],n_cands=len(cands))
        b=scored[0] if scored else {}
        print(p['cell'],p['page_id'][-6:],(p.get('title') or '')[:20],len(cands),b.get('source'),b.get('doc','')[:40],b.get('overlap'),b.get('anchors15'),flush=True)
        json.dump(res,open(OUTF,'w'),ensure_ascii=False,indent=1)

if __name__=='__main__': main()
