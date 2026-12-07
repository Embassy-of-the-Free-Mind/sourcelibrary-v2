# Per-cell route tables from work/scores.json, plus the judge-vs-CER check where Opus and Gemini disagreed.
import json,statistics as S,collections
r=json.load(open('/root/jobs/typed-gt-845/work/scores.json'))
by=collections.defaultdict(list)
for x in r: by[(x['cell'],x['route'])].append(x)
print('| cell | route | n | median CER (folded) | mean CER (folded) | median CER (raw) | pages CER>10% (folded) | invented lines | Opus accept | Gemini accept |')
print('|---|---|---|---|---|---|---|---|---|---|')
for (c,k),v in sorted(by.items(),key=lambda kv:(kv[0][0],S.median([x['cer_fold'] for x in kv[1]]))):
    f=[x['cer_fold'] for x in v]; raw=[x['cer_raw'] for x in v]
    oa=[x['opus_accept'] for x in v if x['opus_accept'] is not None]; ga=[x['gemini_accept'] for x in v if x['gemini_accept'] is not None]
    print(f"| {c} | {k} | {len(v)} | {S.median(f):.3f} | {S.mean(f):.3f} | {S.median(raw):.3f} | {sum(1 for z in f if z>0.10)} | {sum(x['invented_lines'] for x in v)} | {sum(oa)}/{len(oa)} | {sum(ga)}/{len(ga)} |")
# judge split: within each page, among routes with both verdicts, does accept go with lower CER?
print('\nJudge vs CER: pairs (same page, two routes) where one judge accepts route A and rejects route B')
for judge in ('opus_accept','gemini_accept'):
    agree=dis=tie=0
    pages=collections.defaultdict(list)
    for x in r: pages[x['page_id']].append(x)
    for pid,v in pages.items():
        for a in v:
            for b in v:
                if a[judge] is True and b[judge] is False:
                    if a['cer_fold']<b['cer_fold']-0.005: agree+=1
                    elif a['cer_fold']>b['cer_fold']+0.005: dis+=1
                    else: tie+=1
    print(f"  {judge}: accepted route has lower CER {agree}, higher {dis}, within 0.5pt {tie}")
print('\nSplit verdicts (Opus accept, Gemini reject) vs (both accept) vs (both reject): median folded CER')
g=collections.defaultdict(list)
for x in r:
    if x['opus_accept'] is None or x['gemini_accept'] is None: continue
    g[(x['opus_accept'],x['gemini_accept'])].append(x['cer_fold'])
for k,v in sorted(g.items()): print(f"  opus={k[0]} gemini={k[1]}: n={len(v)} median CER {S.median(v):.3f} mean {S.mean(v):.3f}")
