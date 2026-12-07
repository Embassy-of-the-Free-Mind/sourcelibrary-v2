# PRIOR ART: scripts/gpu/gex45-bench-6871 fetches one page per book for a speed card (no resize policy shared here),
# /root/jobs/image-search-6871/fetch.py (thumbnails for CLIP, 224 px). This keeps 1,280 px so the VLM arm and the
# image-statistics arm read the same file. Read only. Usage: python fetch.py MANIFEST OUTDIR
# fetch_one() is also imported by scripts/maintenance/page-class-5122/ (train-probe.py, classify-chunk.py), so the
# production classifier reads images resized exactly as the pilot's were (#5122). Change the resize policy here only.
import sys, json, hashlib, io, urllib.request, concurrent.futures as cf
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
def key(u): return hashlib.sha1(u.encode()).hexdigest()[:16]
UA = 'SourceLibrary-eval/5122 (+https://sourcelibrary.org)'

def fetch_one(u, dst, timeout=90):
    """-> (status 'cached'|'ok'|'err', info [W, H] | error text, sha256 of the fetched bytes or None)"""
    try:
        open(dst, 'rb').close(); return 'cached', None, None
    except FileNotFoundError: pass
    try:
        req = urllib.request.Request(u, headers={'User-Agent': UA})
        b = urllib.request.urlopen(req, timeout=timeout).read()
        sha = hashlib.sha256(b).hexdigest()
        im = Image.open(io.BytesIO(b)); W, H = im.size
        im = im.convert('RGB'); im.thumbnail((1280, 1280))
        im.save(dst, quality=88)
        return 'ok', [W, H], sha
    except Exception as e:
        return 'err', str(e)[:200], None

if __name__ == '__main__':
    man, outdir = sys.argv[1], sys.argv[2]
    rows = [json.loads(l) for l in open(man)]
    def get(r):
        st, info, _ = fetch_one(r['image_url'], f"{outdir}/{key(r['image_url'])}.jpg")
        return r['uid'], st, info
    res = {}
    with cf.ThreadPoolExecutor(16) as ex:
        for uid, st, info in ex.map(get, rows): res[uid] = [st, info]
    json.dump(res, open(f"{outdir}/../fetch-status.json", 'w'))
    from collections import Counter; print(Counter(v[0] for v in res.values()))
