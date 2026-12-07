# Bandit>Opus items: draft = Bandit's text (one column region per line), prompt = the p-opus Korean correction prompt
# (cjk-gpu-opus-845 prompts/kor-opus.txt, unchanged), same crop and tiles as p-opus. Pages with an empty Bandit text skip.
import json,glob,os
B='/root/jobs/typed-gt-845'; out=[]
items={json.loads(l)['page_id']:json.loads(l) for l in open('/root/jobs/cjk-gpu-opus-845/corr/p-opus.items.jsonl')}
for f in sorted(glob.glob(B+'/bandit/out/*.json')):
    j=json.load(open(f)); pid=j['page_id']
    if not j['text'].strip(): print('empty',pid); continue
    d=f"{B}/bandit/drafts/{pid}.txt"; open(d,'w').write(j['text'])
    it=dict(items[pid]); it['draft_file']=d; out.append(it)
open(B+'/bandit/corr.items.jsonl','w').write(''.join(json.dumps(x)+'\n' for x in out)); print(len(out),'items')
