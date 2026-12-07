import hashlib,os,json,time,urllib.request,urllib.parse
C='/root/jobs/typed-gt-845/cache/http'
UA={'User-Agent':'SourceLibraryEval/1.0 (typed-edition ground truth; research)'}
def get(url,binary=False,ttl=None,retries=3,sleep=0.3):
    h=hashlib.sha1(url.encode()).hexdigest()
    f=os.path.join(C,h)
    if os.path.exists(f):
        b=open(f,'rb').read()
        if b==b'__404__': return None
        return b if binary else b.decode('utf-8','replace')
    for t in range(retries):
        try:
            r=urllib.request.urlopen(urllib.request.Request(url,headers=UA),timeout=60)
            b=r.read(); open(f,'wb').write(b); time.sleep(sleep)
            return b if binary else b.decode('utf-8','replace')
        except urllib.error.HTTPError as e:
            if e.code==404: open(f,'wb').write(b'__404__'); return None
            time.sleep(3*(t+1))
        except Exception as e:
            time.sleep(3*(t+1))
    return None
def getjson(url):
    t=get(url)
    try: return json.loads(t) if t else None
    except Exception: return None
q=urllib.parse.quote
