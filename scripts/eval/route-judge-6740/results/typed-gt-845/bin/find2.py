# Pass 2: named editions for pages pass 1 missed (title hints from the brief and the catalogue), whole works enumerated.
import json,re,sys,os,collections,html as H
sys.path.insert(0,'/root/jobs/typed-gt-845/bin'); sys.path.insert(0,'/root/jobs/typed-gt-845/py')
from net import get,getjson,q
from fold import fold
from find_cjk import best_window, anchors, kr_text, KRCAT
W='/root/jobs/typed-gt-845/work'
pages={p['page_id']:p for p in json.load(open(W+'/pages.json'))}
HINTS=json.load(open('/root/jobs/typed-gt-845/bin/hints2.json'))
def ws_pages(lang,prefix):
    out=[];cont=''
    while True:
        j=getjson(f'https://{lang}.wikisource.org/w/api.php?action=query&list=allpages&apprefix={q(prefix)}&aplimit=500&format=json{cont}')
        if not j: break
        out+=[x['title'] for x in j['query']['allpages']]
        if 'continue' in j: cont='&apcontinue='+q(j['continue']['apcontinue'])
        else: break
    return out
def ws_text(lang,ti):
    t=get(f'https://{lang}.wikisource.org/w/index.php?title={q(ti)}&action=raw') or ''
    return re.sub(r'<ref[^>]*>.*?</ref>','',t,flags=re.S)
res=json.load(open(W+'/find2.json')) if os.path.exists(W+'/find2.json') else {}
for suf,specs in HINTS.items():
    pid=[k for k in pages if k.endswith(suf)][0]
    if pid in res: continue
    p=pages[pid]; A,F=anchors(p); probe=max(F.values(),key=len)
    cands=[]
    for sp in specs:
        if 'kr' in sp:
            full=next((f for k,_,f in KRCAT if k==sp['kr']),sp['kr'])
            for j,t in kr_text(sp['kr']): cands.append(dict(source='Kanripo',doc=f"{sp['kr']} {full} juan {j}",url=f"https://github.com/kanripo/{sp['kr']}/blob/master/{sp['kr']}_{j:03d}.txt",licence='CC BY-SA (Kanripo; version not stated)',text=t))
        if 'cbeta' in sp:
            for ju in range(1,sp.get('juans',1)+1):
                j=getjson(f"https://cbdata.dila.edu.tw/stable/juans?work={sp['cbeta']}&juan={ju}")
                h=((j or {}).get('results') or [''])[0]
                cands.append(dict(source='CBETA',doc=f"{sp['cbeta']} juan {ju}",url=f"https://cbetaonline.dila.edu.tw/{sp['cbeta']}_{ju:03d}",licence='CC BY-NC-SA 3.0 TW (cbeta.org/copyright)',text=H.unescape(re.sub(r'<[^>]+>','',h))))
        if 'ws' in sp:
            titles=sp.get('titles') or ws_pages(sp['ws'],sp['prefix'])
            for ti in titles[:sp.get('max',80)]:
                cands.append(dict(source=f"{sp['ws']}.wikisource",doc=ti,url=f"https://{sp['ws']}.wikisource.org/wiki/{q(ti)}",licence='Public domain text (Wikisource; CC BY-SA 4.0 site terms)',text=ws_text(sp['ws'],ti)))
    scored=[]
    for c in cands:
        E=fold(c['text']); w=best_window(E,probe); win=E[w['start']:w['end']]
        scored.append(dict({k:v for k,v in c.items() if k!='text'},overlap=round(w['overlap'],3),anchors15=sum(1 for a in A if a in win)))
    scored.sort(key=lambda x:(-x['anchors15'],-x['overlap']))
    res[pid]=dict(cell=p['cell'],title=p.get('title'),best=scored[:3],n_cands=len(cands),pass2=True)
    b=scored[0] if scored else {}
    print(p['cell'],suf,(p.get('title') or '')[:20],len(cands),b.get('doc','')[:40],b.get('overlap'),b.get('anchors15'),flush=True)
    json.dump(res,open(W+'/find2.json','w'),ensure_ascii=False,indent=1)
