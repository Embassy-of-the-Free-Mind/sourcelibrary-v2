# Full-resolution leaves for cjk-gpu-opus-845: re-extract each leaf's box from the ORIGINAL photo (cjk-gpu-cell-845
# resized leaves to 2744 px long side), crop kor/jpr to the by-eye text block (crops.json), cut 2x2 overlapping tiles
# for the corrector (t1 right-top, t2 right-bottom, t3 left-top, t4 left-bottom: vertical columns read right to left).
import json, os, sys, io, urllib.request, hashlib
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
J='/root/jobs/cjk-gpu-opus-845'; P=J+'/prep'
S=[r for r in json.load(open('/root/jobs/cjk-gpu-cell-845/cell/sample.json')) if not r.get('excluded')]
C=json.load(open(J+'/bin/crops.json')); idx={r['unit']:r['i'] for r in json.load(open(P+'/grid/index.json'))}
for d in ('orig','full','crop','tiles'): os.makedirs(f'{P}/{d}',exist_ok=True)
out=[]
for r in S:
    o=f"{P}/orig/{r['page_id']}.jpg"
    if not os.path.exists(o):
        import time
        for t in range(6):
            try:
                req=urllib.request.Request(r['photo'],headers={'User-Agent':'sourcelibrary-eval/845'})
                buf=urllib.request.urlopen(req,timeout=120).read(); break
            except Exception as e:
                print('retry',r['unit'],e,flush=True); time.sleep(5*(t+1))
        else: buf=b''
        if len(buf)>1000: open(o,'wb').write(buf)
    try: im=Image.open(o).convert('RGB'); x0,y0,x1,y1=r['box']; leaf=im.crop((x0,y0,x1,y1)); src='original'
    except Exception:
        # the host refused the original (empty body): fall back to the cell-845 leaf, which is full size when the
        # original's long side was under 2744 px
        im=leaf=Image.open(r['leaf_file']).convert('RGB'); src='cell-845 leaf (original fetch failed)'
    full=f"{P}/full/{r['unit']}.jpg"; leaf.save(full,quality=92)
    rec={'src':src,'unit':r['unit'],'page_id':r['page_id'],'cell':r['cell'],'orig_size':im.size,'leaf_size':leaf.size,'full':full}
    if r['cell'] in ('kor','jpr'):
        i=idx[r['unit']]; a,b,c,d=C[str(i)]; W,H=leaf.size
        cr=leaf.crop((int(W*a/100),int(H*b/100),int(W*c/100),int(H*d/100))); cf=f"{P}/crop/{r['page_id']}.jpg"; cr.save(cf,quality=92)
        w,h=cr.size; ox,oy=int(w*0.06),int(h*0.06); mx,my=w//2,h//2
        boxes=[(mx-ox,0,w,my+oy),(mx-ox,my-oy,w,h),(0,0,mx+ox,my+oy),(0,my-oy,mx+ox,h)]
        tf=[]
        for k,bx in enumerate(boxes,1):
            f=f"{P}/tiles/{r['page_id']}-t{k}.jpg"; cr.crop(bx).save(f,quality=92); tf.append(f)
        rec.update(grid_i=i,crop_pct=C[str(i)],crop=cf,crop_size=cr.size,crop_sha256=hashlib.sha256(open(cf,'rb').read()).hexdigest(),tiles=tf)
    out.append(rec); print(rec['cell'],rec['unit'],rec['leaf_size'],rec.get('crop_size'),flush=True)
json.dump(out,open(P+'/prep.json','w'),indent=0)
