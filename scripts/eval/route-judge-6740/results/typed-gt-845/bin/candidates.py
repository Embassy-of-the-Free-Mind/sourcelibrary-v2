import json,os,re,glob,collections
W='/root/jobs/typed-gt-845/work'
pages=json.load(open(W+'/pages.json'))
found={}
for f in glob.glob(W+'/find_cjk.?.json')+glob.glob(W+'/find_fa.?.json'): found.update(json.load(open(f)))
f2=json.load(open(W+'/find2.json')); fa2=json.load(open(W+'/find_fa2.json'))
spans=json.load(open(W+'/spans.json'))
NOTES=json.load(open('/root/jobs/typed-gt-845/bin/no_edition_notes.json')) if os.path.exists('/root/jobs/typed-gt-845/bin/no_edition_notes.json') else {}
NS=json.load(open('/root/jobs/typed-gt-845/bin/nospan_notes.json'))
rows=[]
for p in pages:
    pid=p['page_id']; s=spans.get(pid)
    cands=[c for c in (found.get(pid,{}).get('best') or [])]+[c for c in (f2.get(pid,{}).get('best') or [])]+([fa2[pid]] if pid in fa2 else [])
    cands=[c for c in cands if c.get('anchors15',c.get('anchors4w',0))>=1]
    cands.sort(key=lambda c:(-c.get('anchors15',c.get('anchors4w',0)),-c['overlap']))
    if s and not s.get('rejected'):
        st=s.get('status','span-cut'); src,doc,url,lic=s['source'],s['doc'],s['url'],s.get('licence')
    elif s and s.get('rejected'):
        st='rejected by eye: '+s['eye']['reason'].replace('\t',' ').replace('\n',' '); src,doc,url,lic=s['source'],s['doc'],s['url'],s.get('licence')
    elif cands:
        c=cands[0]; st='no-span: '+NS.get(pid[-6:],'reads do not align <0.5 CER'); src,doc,url,lic=c['source'],c['doc'],c['url'],c.get('licence')
    else:
        st='no-edition'+(': '+NOTES[pid[-6:]] if pid[-6:] in NOTES else ' found in the searched sources'); src=doc=url=lic=''
    rows.append([p['cell'],p['book_id'],pid,str(p['page_number']),(p.get('title') or '').replace('\t',' '),doc,src,url,lic or '',st,'reserve' if p.get('reserve') else ''])
with open('/root/jobs/typed-gt-845/out/candidates.tsv','w') as f:
    f.write('cell\tbook_id\tpage_id\tpage\ttitle\twork\tsource\turl\tlicence\tstatus\tdraw\n')
    for r in rows: f.write('\t'.join(r)+'\n')
c=collections.Counter((r[0],r[9].split(':')[0].split(',')[0]) for r in rows)
for k,v in sorted(c.items()): print(k,v)
