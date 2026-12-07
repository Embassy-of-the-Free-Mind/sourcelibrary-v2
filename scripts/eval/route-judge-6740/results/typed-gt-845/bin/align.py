# Fitting (semi-global) alignment: every character of the query is charged, the reference's edges are free.
# Same recurrence as scripts/eval/ground-truth-5935/lib.mjs fitAlign; vectorised per row (the insertion chain is a
# running minimum), and the span start is found by aligning the reversed strings.
import numpy as np
def _enc(s,table):
    return np.array([table.setdefault(c,len(table)) for c in s],dtype=np.int64)
def fit_end(q,w):
    T={}; Q=_enc(q,T); Wn=_enc(w,T); m=len(Wn)
    prev=np.zeros(m+1,dtype=np.int64); idx=np.arange(m+1)
    for i in range(1,len(Q)+1):
        base=np.empty(m+1,dtype=np.int64); base[0]=i
        base[1:]=np.minimum(prev[:-1]+(Wn!=Q[i-1]),prev[1:]+1)
        cur=np.minimum.accumulate(base-idx)+idx
        prev=cur
    end=int(np.argmin(prev)); return int(prev[end]),end
def fit_align(q,w):
    if not q: return dict(d=0,start=0,end=0)
    if not w: return dict(d=len(q),start=0,end=0)
    d,end=fit_end(q,w)
    d2,e2=fit_end(q[::-1],w[:end][::-1])
    return dict(d=d,start=end-e2,end=end)
def lev(a,b):
    from rapidfuzz.distance import Levenshtein
    return Levenshtein.distance(a,b)
