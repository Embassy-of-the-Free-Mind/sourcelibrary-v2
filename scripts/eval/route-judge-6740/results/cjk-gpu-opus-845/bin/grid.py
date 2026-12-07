# grid overlays of the cell-test leaves (kor, jpr) for by-eye text-block crops. Lines every 5%, labels every 10%.
import json,sys
from PIL import Image,ImageDraw,ImageFont
S=json.load(open('/root/jobs/cjk-gpu-cell-845/cell/sample.json'))
rows=[r for r in S if not r.get('excluded') and r['cell'] in ('kor','jpr')]
H=1000
font=ImageFont.load_default(size=22)
thumbs=[]
for i,r in enumerate(rows):
  im=Image.open(r['leaf_file']).convert('RGB'); w,h=im.size; W=int(w*H/h); im=im.resize((W,H))
  d=ImageDraw.Draw(im)
  for k in range(1,20):
    c=(255,0,0) if k%2==0 else (0,160,255)
    x=int(W*k/20); y=int(H*k/20)
    d.line([(x,0),(x,H)],fill=c,width=1); d.line([(0,y),(W,y)],fill=c,width=1)
    if k%2==0: d.text((x+2,2),str(k*5),fill=(255,0,0),font=font); d.text((2,y+2),str(k*5),fill=(255,0,0),font=font)
  d.text((W//2-40,H-30),f"#{i} {r['cell']}",fill=(0,0,255),font=font)
  thumbs.append(im)
json.dump([{'i':i,'unit':r['unit'],'cell':r['cell'],'page_id':r['page_id']} for i,r in enumerate(rows)],open('/root/jobs/cjk-gpu-opus-845/prep/grid/index.json','w'),indent=0)
for g in range(0,len(thumbs),3):
  ts=thumbs[g:g+3]; M=Image.new('RGB',(sum(t.size[0] for t in ts)+20*len(ts),H),'white'); x=0
  for t in ts: M.paste(t,(x,0)); x+=t.size[0]+20
  M.save(f'/root/jobs/cjk-gpu-opus-845/prep/grid/g{g//3:02d}.jpg',quality=80)
print(len(rows))
