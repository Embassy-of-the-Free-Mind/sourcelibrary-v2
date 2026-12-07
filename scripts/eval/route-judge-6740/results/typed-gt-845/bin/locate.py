# Step 2: cut the edition span each page prints. Re-fetch the chosen candidate (cached), map letters to source offsets,
# align every stored route output (folded) inside the best window, and take the union of the spans of the reads that
# align at < 0.5 CER over >= 40 letters (scripts/eval/lib/edition-window.mjs alignTrimWindow, same rule).
import json,re,sys,os,html as H,hashlib,unicodedata
sys.path.insert(0,'/root/jobs/typed-gt-845/bin'); sys.path.insert(0,'/root/jobs/typed-gt-845/py')
from net import get,getjson,q
from fold import fold as cjk_fold, HAN,KANA,HANGUL
from align import fit_align
W='/root/jobs/typed-gt-845/work'
AR=re.compile(r'[ء-يٮ-ۓەۺ-ۿﭐ-﷿ﹰ-﻿]')
FA_MAP={'ي':'ی','ى':'ی','ك':'ک','ة':'ه','ۀ':'ه','ہ':'ه','ھ':'ه','أ':'ا','إ':'ا','آ':'ا','ٱ':'ا','ؤ':'و','ئ':'ی','ء':''}
FA_DROP=re.compile(r'[ً-ٰٟـۡ]')
def fa_letters(t): return ''.join(c for c in unicodedata.normalize('NFC',t) if AR.match(c) and not FA_DROP.match(c))
def fa_fold_char(c): return FA_MAP.get(c,c)
def fa_fold(t): return ''.join(fa_fold_char(c) for c in fa_letters(t))
def is_cjk_letter(c): return bool(HAN.match(c) or KANA.match(c) or HANGUL.match(c))
def fetch(c):
    s=c['source']; u=c['url']
    if s=='Kanripo':
        m=re.match(r'https://github.com/kanripo/(\w+)/blob/master/(.+)$',u)
        t=get(f'https://raw.githubusercontent.com/kanripo/{m.group(1)}/master/{m.group(2)}')
        t=re.sub(r'^#.*$','',t,flags=re.M); t=re.sub(r'<pb:[^>]+>','',t); return t
    if s=='CBETA':
        m=re.match(r'(\S+) juan (\d+)',c['doc'])
        j=getjson(f'https://cbdata.dila.edu.tw/stable/juans?work={m.group(1)}&juan={m.group(2)}')
        h=((j or {}).get('results') or [''])[0]; return H.unescape(re.sub(r'<[^>]+>','',h))
    if s.startswith('ITKC'):
        k=u.split('dataId=')[1]; t=get(f'https://db.itkc.or.kr/dir/node?dataId={k}&viewSync=OT')
        m=re.search(r'<div class="text_body[^"]*"[^>]*>(.*?)</div>\s*</div>',t,re.S); body=m.group(1) if m else t
        return H.unescape(re.sub(r'<[^>]+>','',body))
    if s.endswith('wikisource'):
        lang=s.split('.')[0]; t=get(f'https://{lang}.wikisource.org/w/index.php?title={q(c["doc"])}&action=raw')
        return re.sub(r'<ref[^>]*>.*?</ref>','',t,flags=re.S)
    if s=='Ganjoor':
        ids=c.get('poem_ids') or [c['poem_id']]
        return '\n'.join(getjson(f'https://api.ganjoor.net/api/ganjoor/poem/{i}?catInfo=false&rhymes=false&recitations=false&images=false&songs=false&comments=false&verseDetails=false&navigation=false')['plainText'] for i in ids)
    raise ValueError(s)
def letter_map(t,cjk):
    pos=[];L=[];F=[]
    t=unicodedata.normalize('NFC',t)
    for i,ch in enumerate(t):
        if cjk:
            if is_cjk_letter(ch):
                f=cjk_fold(ch)
                if f: pos.append(i);L.append(ch);F.append(f[0])
        else:
            if AR.match(ch) and not FA_DROP.match(ch):
                f=fa_fold_char(ch)
                if f: pos.append(i);L.append(ch);F.append(f)
    return t,pos,''.join(L),''.join(F)
def hyp_fold(text,cjk): return cjk_fold(text) if cjk else fa_fold(text)
if __name__=='__main__':
    pages={p['page_id']:p for p in json.load(open(W+'/pages.json'))}
    found={}
    for fn in os.listdir(W):
        if re.match(r'find_(cjk|fa)(\.\d)?\.json$',fn): found.update(json.load(open(W+'/'+fn)))
    for k,v in json.load(open(W+'/find2.json')).items():
        if v['best'] and (k not in found or not found[k]['best'] or (v['best'][0]['anchors15'],v['best'][0]['overlap'])>(found[k]['best'][0].get('anchors15',0),found[k]['best'][0]['overlap'])): found[k]=v
    for k,v in json.load(open(W+'/find_fa2.json')).items(): found[k]=dict(found[k],best=[v])
    choice=json.load(open(W+'/choice.json')) if os.path.exists(W+'/choice.json') else {}
    out=json.load(open(W+'/spans.json')) if os.path.exists(W+'/spans.json') else {}
    only=sys.argv[1:]
    for pid,f in found.items():
        if only and not any(pid.endswith(o) for o in only): continue
        p=pages[pid]; cjk=p['cell'] in ('kor','jms','jpr')
        ch=choice.get(pid)
        cands=f['best'] if ch is None else [c for c in f['best'] if c['doc']==ch.get('doc')] or ([ch] if ch.get('source') else [])
        if not cands: continue
        c=cands[0]
        na=c.get('anchors15',c.get('anchors4w',0)); ok=(na>=1 and c['overlap']>=0.2) or na>=5 or ch is not None
        if not ok: continue
        t=fetch(c); t,pos,L,F=letter_map(t,cjk)
        reads={k:hyp_fold(r['text'],cjk) for k,r in p['routes'].items()}
        # coarse window: probe = longest read, align it over the whole doc (cap doc at 200k letters)
        probe=max(reads.values(),key=len)
        if cjk and 'start' in c and c.get('end',0)>c['start']:
            lo0=max(0,c['start']-300); hi0=min(len(F),c['end']+300)
        else:
            a=fit_align(probe,F[:200000]); lo0=max(0,a['start']-300); hi0=min(len(F),a['end']+300)
        spans=[]
        for k,h in reads.items():
            if len(h)<40: continue
            b=fit_align(h,F[lo0:hi0]); n=b['end']-b['start']
            if n>=40 and b['d']/max(1,n)<0.5: spans.append((k,lo0+b['start'],lo0+b['end'],round(b['d']/n,3)))
        if not spans: 
            print('NOSPAN',p['cell'],pid[-6:],c['doc'][:40]); continue
        lo=min(s[1] for s in spans); hi=max(s[2] for s in spans)
        span_raw=t[pos[lo]:pos[hi-1]+1]
        out[pid]=dict(cell=p['cell'],title=p.get('title'),source=c['source'],doc=c['doc'],url=c['url'],licence=c.get('licence'),
            doc_sha256=hashlib.sha256(t.encode()).hexdigest(),char_from=pos[lo],char_to=pos[hi-1]+1,letters=hi-lo,
            span_sha256=hashlib.sha256(span_raw.encode()).hexdigest(),reads_used=spans,head=L[lo:lo+25],tail=L[hi-25:hi],
            manual=ch is not None)
        print(p['cell'],pid[-6:],c['source'],c['doc'][:30],'letters',hi-lo,[s[0]+':'+str(s[3]) for s in spans])
        json.dump(out,open(W+'/spans.json','w'),ensure_ascii=False,indent=1)
