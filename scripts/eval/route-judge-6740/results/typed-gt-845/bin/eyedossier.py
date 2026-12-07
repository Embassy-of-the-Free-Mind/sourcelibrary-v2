# Write one dossier per span for the by-eye check: image path(s), the edition span with 120 letters of context either
# side (raw source text), and every route read. Scratch only (edition text is not committed).
import json,sys,os
sys.path.insert(0,'/root/jobs/typed-gt-845/bin'); sys.path.insert(0,'/root/jobs/typed-gt-845/py')
from locate import fetch,letter_map
W='/root/jobs/typed-gt-845/work'
pages={p['page_id']:p for p in json.load(open(W+'/pages.json'))}
spans=json.load(open(W+'/spans.json'))
for pid,s in spans.items():
    p=pages[pid]; cjk=p['cell'] in ('kor','jms','jpr')
    t=fetch(s); t,pos,L,F=letter_map(t,cjk)
    a,b=s['char_from'],s['char_to']
    if not os.path.exists(p.get('image_file') or ''): p['image_file']='/root/jobs/persian-makhzan-851/cell/img/'+pid+'.jpg'
    crop='/root/jobs/cjk-gpu-opus-845/prep/crop/'+pid+'.jpg'
    o=[f"PAGE {pid} cell={p['cell']} title={p.get('title')} page={p.get('page_number')}",
       f"IMAGE {p.get('image_file')}"+(f"\nCROP {crop}" if os.path.exists(crop) else ''),
       f"EDITION {s['source']} {s['doc']} {s['url']}",
       "=== EDITION CONTEXT BEFORE (not in span) ===",t[max(0,a-400):a],
       "=== EDITION SPAN (chars %d-%d) ==="%(a,b),t[a:b],
       "=== EDITION CONTEXT AFTER (not in span) ===",t[b:b+400]]
    for k,r in p['routes'].items(): o+=[f"=== READ {k} ===",r['text'].strip()]
    open(f"{W}/eye/{pid}.txt",'w').write('\n'.join(o))
    print(pid,p['cell'],os.path.exists(p.get('image_file') or ''),os.path.exists(crop))
