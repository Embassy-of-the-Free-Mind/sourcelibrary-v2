# Collect the new arms into work/new-arms.json as body text (dossier.body, the house bodyText rule):
#   opus-alone          opus-alone/out/<pid>.txt
#   bandit, bandit>opus bandit/out/<pid>.json (columns), bandit/corr/<pid>.txt   (when present)
import json,glob,os,sys
sys.path.insert(0,'/root/jobs/typed-gt-845/bin')
from dossier import body
B='/root/jobs/typed-gt-845'; out={}
for f in glob.glob(B+'/opus-alone/out/*.meta.json'):
    m=json.load(open(f)); t=open(f.replace('.meta.json','.txt')).read()
    out.setdefault(m['page_id'],{})['opus-alone']=body(t) if m['kind']=='corrected' else ''
for f in glob.glob(B+'/bandit/out/*.json'):
    pid=os.path.basename(f)[:-5]; j=json.load(open(f)); out.setdefault(pid,{})['bandit']=j['text'] if isinstance(j,dict) else '\n'.join(j)
for f in glob.glob(B+'/bandit/corr/*.meta.json'):
    m=json.load(open(f)); t=open(f.replace('.meta.json','.txt')).read()
    out.setdefault(m['page_id'],{})['bandit>opus']=body(t) if m['kind'] in('corrected','unchanged') else ''
json.dump(out,open(B+'/work/new-arms.json','w'),ensure_ascii=False,indent=0)
print({k:list(v) for k,v in list(out.items())[:2]},len(out))
