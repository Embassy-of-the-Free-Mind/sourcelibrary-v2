import json
from PIL import Image, ImageDraw, ImageFont
P=json.load(open('/root/jobs/cjk-gpu-opus-845/prep/prep.json')); rows=[r for r in P if 'crop' in r]
f=ImageFont.load_default(size=28); H=900; th=[]
for r in rows:
    im=Image.open(r['crop']); w,h=im.size; im=im.resize((int(w*H/h),H)); d=ImageDraw.Draw(im); d.rectangle([0,0,im.size[0]-1,H-1],outline=(255,0,0),width=3); d.text((8,H-40),f"#{r['grid_i']}",fill=(255,0,0),font=f); th.append(im)
for g in range(0,len(th),5):
    ts=th[g:g+5]; M=Image.new('RGB',(sum(t.size[0]+15 for t in ts),H),'white'); x=0
    for t in ts: M.paste(t,(x,0)); x+=t.size[0]+15
    M.save(f'/root/jobs/cjk-gpu-opus-845/prep/cropsheet{g//5}.jpg',quality=75)
