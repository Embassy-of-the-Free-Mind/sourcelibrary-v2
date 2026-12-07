import json,re,collections,sys
O=json.load(open('/root/jobs/typed-gt-845/work/outputs.json'))
MARGIN_BLOCKS=re.compile(r'<(vocab|warning|page-num|language|script|page-type|columns|header|footer|sig|signature|catchword|meta|image-desc|scan-quality|summary|keywords|detected-images|margin|marginalia|footnote|footnotes|figure|caption)\b[^>]*>[\s\S]*?</\1>',re.I)
def body(t):
    # scripts/eval/ground-truth-5935/lib.mjs bodyText: margin and metadata blocks are not body; <gloss>/<note> are
    t=MARGIN_BLOCKS.sub('\n',t)
    t=re.sub(r'</?[a-zA-Z][^<>]*>',' ',t)
    t=re.sub(r'^#+\s*','',t,flags=re.M)
    t=re.sub(r'&[a-z]{2,8};|&#\d+;',' ',t,flags=re.I)
    return t
CJK=re.compile(r'[぀-ヿ㐀-鿿豈-﫿\U00020000-\U0002ffff가-힯]')
def cjkonly(t): return ''.join(CJK.findall(t))
AR=re.compile(r'[؀-ۿﭐ-﷿ﹰ-﻿]+')
def fold_fa(t):
    t=t.replace('ي','ی').replace('ى','ی').replace('ك','ک').replace('ة','ه').replace('ۀ','ه').replace('أ','ا').replace('إ','ا').replace('آ','ا').replace('ؤ','و').replace('ئ','ی')
    t=re.sub(r'[ً-ٰٟـ‌‍]','',t)
    return t
pages=collections.OrderedDict()
for o in O:
    p=pages.setdefault(o['page_id'],dict(page_id=o['page_id'],book_id=o['book_id'],cell=o['cell'],page_number=o['page_number'],image_file=o.get('image_file'),routes={}))
    b=body(o['text'])
    key=o['route'] if o['route'] not in p['routes'] or p['routes'][o['route']]['text']==b else o['route']+'@'+o['run']
    p['routes'][key]=dict(text=b,run=o['run'],verdicts=o['verdicts'])
def anchors_cjk(texts,L=15):
    # substrings of length L (on cjk-only) present in >=2 different route texts
    S=[cjkonly(t) for t in texts]
    seen=collections.defaultdict(set)
    for i,s in enumerate(S):
        for j in range(len(s)-L+1): seen[s[j:j+L]].add(i)
    good=[g for g,v in seen.items() if len(v)>=2]
    return good
def anchors_fa(texts,W=4):
    S=[AR.findall(fold_fa(t)) for t in texts]
    seen=collections.defaultdict(set)
    for i,ws in enumerate(S):
        for j in range(len(ws)-W+1): seen[' '.join(ws[j:j+W])].add(i)
    return [g for g,v in seen.items() if len(v)>=2]
if __name__=='__main__':
    meta={}
    s=json.load(open('/root/worktrees/job-typed-gt-845/scripts/eval/route-judge-6740/results/cjk-gpu-cell-845/sample.json'))
    for x in s: meta[x['page_id']]=dict(title=x['title'],year=x['year'],reserve=x['reserve'])
    m=json.load(open('/root/worktrees/job-typed-gt-845/scripts/eval/route-judge-6740/results/persian-makhzan-851/sample.json'))
    for c,v in m['cells'].items():
        for x in v['pages']: meta[x['page_id']]=dict(title=x['title'],year=x.get('year'),reserve=False)
    out=[]
    for pid,p in pages.items():
        p.update(meta.get(pid,{}))
        texts=list({r['text'] for r in p['routes'].values()})
        if p['cell'] in('kor','jms','jpr'): a=anchors_cjk(texts)
        else: a=anchors_fa(texts)
        p['n_anchors']=len(a)
        # merge anchors into maximal-ish spans: keep a few spread
        p['anchors_sample']=a[::max(1,len(a)//8)][:8]
        out.append(p)
    json.dump(out,open('/root/jobs/typed-gt-845/work/pages.json','w'),ensure_ascii=False)
    c=collections.Counter(p['cell'] for p in out); print(c)
    for p in out: print(p['cell'],p['page_id'][-6:],p.get('reserve'),p['n_anchors'],len(p['routes']),p.get('title','?')[:30],p['anchors_sample'][:2])
