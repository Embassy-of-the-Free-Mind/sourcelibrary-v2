for f,o in [('find_cjk.py','find_cjk'),('find_fa.py','find_fa')]:
    s=open(f).read()
    if 'SHARD' in s: continue
    s=s.replace("only=sys.argv[1:]","SH=os.environ.get('SHARD','0/1'); SI,SN=map(int,SH.split('/'))\nonly=sys.argv[1:]")
    a=f"res={{}}\nif os.path.exists(W+'/{o}.json'): res=json.load(open(W+'/{o}.json'))"
    assert a in s
    s=s.replace(a,f"OUTF=W+f'/{o}.{{SI}}.json' if SN>1 else W+'/{o}.json'\nres={{}}\nfor fn in [W+'/{o}.json',OUTF]:\n    if os.path.exists(fn): res.update(json.load(open(fn)))")
    s=s.replace("for p in pages:\n","for pi,p in enumerate(pages):\n    if pi%SN!=SI: continue\n",1)
    b=f"json.dump(res,open(W+'/{o}.json','w'),ensure_ascii=False,indent=1)"
    assert b in s
    s=s.replace(b,"json.dump(res,open(OUTF,'w'),ensure_ascii=False,indent=1)")
    open(f,'w').write(s)
