# Step 3: CER of every stored route output against its page's edition span, raw and folded, plus invented lines.
# raw    = the scored letters (CJK: Han+kana+hangul; Persian: Arabic-script letters), no folding, punctuation/space dropped
# folded = CJK: Kanripo variant table + OpenCC jp2t + t2s, kana fold (kata->hira, small->full, dakuten dropped);
#          Persian: the two-read fold (ی/ک/ه/ا letter variants, hamza seats, diacritics, ZWNJ, tatweel)
# CER = Levenshtein(read, span) / len(span) (the span is the page's exact text, start and end checked by eye).
# invented line = a read line of >= 6 letters whose best fitting alignment anywhere in the span +-200 letters
#                 has CER >= 0.5 (it is not on the page's text at all).
import json,sys,os,re,statistics as S
sys.path.insert(0,'/root/jobs/typed-gt-845/bin'); sys.path.insert(0,'/root/jobs/typed-gt-845/py')
from locate import fetch,letter_map,hyp_fold,fa_letters,is_cjk_letter
from fold import letters as cjk_letters
from align import fit_align,lev
W='/root/jobs/typed-gt-845/work'
pages={p['page_id']:p for p in json.load(open(W+'/pages.json'))}
spans=json.load(open(W+'/spans.json'))
extra={}  # new arms (opus-alone, bandit, bandit>opus): {page_id: {route: text}}
if os.path.exists(W+'/new-arms.json'): extra=json.load(open(W+'/new-arms.json'))
def rawl(t,cjk): return cjk_letters(t) if cjk else fa_letters(t)
rows=[]
for pid,s in spans.items():
    if s.get('rejected'): continue
    p=pages[pid]; cjk=p['cell'] in ('kor','jms','jpr')
    t=fetch(s); t,pos,L,F=letter_map(t,cjk)
    import unicodedata
    lo=pos.index(s['char_from']); hi=pos.index(s['char_to']-1)+1
    refR=L[lo:hi]; refF=F[lo:hi]
    ctxF=F[max(0,lo-200):hi+200]
    routes={k:dict(text=r['text'],verdicts=r['verdicts'],run=r['run']) for k,r in p['routes'].items()}
    for k,txt in extra.get(pid,{}).items(): routes[k]=dict(text=txt,verdicts={},run='typed-gt-845')
    for k,r in routes.items():
        hR=rawl(r['text'],cjk); hF=hyp_fold(r['text'],cjk)
        inv=0; nlines=0
        for line in r['text'].split('\n'):
            lf=hyp_fold(line,cjk)
            if len(lf)<6: continue
            nlines+=1
            a=fit_align(lf,ctxF)
            if a['d']/len(lf)>=0.5: inv+=1
        v=r['verdicts'] or {}
        rows.append(dict(page_id=pid,cell=p['cell'],route=k,run=r['run'],ref_letters=len(refR),hyp_letters=len(hR),
            cer_raw=round(lev(hR,refR)/len(refR),4),cer_fold=round(lev(hF,refF)/len(refF),4),
            invented_lines=inv,lines=nlines,
            opus_accept=(v.get('opus') or {}).get('accept'),gemini_accept=(v.get('gemini') or {}).get('accept')))
json.dump(rows,open(W+'/scores.json','w'),ensure_ascii=False,indent=0)
print(len(rows),'rows')
