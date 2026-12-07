#!/usr/bin/env python3
"""Build the data for the Book Map (/explore/book-map): every live book as one point, placed near the
books that are about similar things, grouped into named regions and sub-regions.

PRIOR ART: v1-v3 of this script (git log -- scripts/maps/build-book-map.py) placed books by the mean
of their page-translation vectors from a laptop snapshot and named k-means patches of the picture by
subject collection. v4 (#559, 2026-11-20) reads live sources so a box can rebuild it weekly, finds
clusters in the full vector space instead of on the picture, and names them by the words their
books use. scripts/analysis/cluster-books.py (/research/atlas) is the older metadata-summary map.

What goes in (read only):
  Supabase book_embeddings  one 768-d gemini-embedding-2 vector per book (title, author, summary and
                            index entities; scripts/lib/book-embedding-text.mjs). The mean of a book's
                            page vectors was measured as a second source (#559): +0.5 pt same-subject
                            for a ~1.7 h, ~400 GB-of-buffers pass over page_translations on the shared
                            database every run, so it is not used.
  Mongo books               the live set (visible, pages_count > 0): title, author, year, language,
                            collections, cover
  Mongo book_indexes        people / concepts / keywords terms (`term`, never `name`), first 100 of each
  Gemini embeddings         one RETRIEVAL_QUERY call per ready-made search word, cached in --cache

Method:
  1. unit vectors; drop vectors shared identically by 5 or more books (placeholder text)
  2. 50-d PCA, exact 15-nearest-neighbour graph (cosine)
  3. Leiden on that graph: sub-regions (about 100-200), then Leiden on the graph of sub-regions for
     regions (about 15-25), so every sub-region sits inside exactly one region
  4. UMAP on the full vectors (n_neighbors 40, min_dist 0.3, spread 2.0: chosen by measurement, #585)
  5. names: c-TF-IDF over the index terms of each cluster's books (a term scores by how many of the
     cluster's books use it, times how rare it is across clusters); subject collection as fallback
  6. measures on 2,500 sampled books: recall@15 (a book's 15 nearest by meaning, how many are among
     its 15 nearest on the map) and same-subject@15 (map neighbours sharing a subject collection)

What comes out, in --out:
  map.bin            per book: x, y (float32) and r, g, b, a (uint8), 12 bytes
  labels/N.json      3,000 books per file: [title, year, link, thumb, author, language, region, sub-region]
  regions.json       [x, y, name, books, level (1 region, 2 sub-region), cluster id] per named cluster
  clusters.json      every cluster: id, level, parent, name, terms, x, y, size, members (map indices)
  suggestions.json   ready-made searches: word -> the 200 books closest to it
  legend.json        colour per language group
  meta.json          counts, measures, settings, build time

Run (any box; needs numpy, scikit-learn-free: numpy umap-learn igraph leidenalg psycopg pymongo):
  /data/scratch/sl/venvs/book-map/bin/python scripts/maps/build-book-map.py --out DIR --version N
The weekly job (scripts/maps/book-map-weekly.sh) builds, checks, uploads and points latest.json at it.
"""
import argparse, json, math, os, sys, time, urllib.request
from collections import Counter, defaultdict
from pathlib import Path
import numpy as np

ENV_FILES = [Path("/root/sourcelibrary/.env.production.local"), Path("/data/scratch/sl/sourcelibrary/.env.production.local"),
             Path.home() / "sourcelibrary" / ".env.production.local"]
SHARD = 3000
K = 15

WORDS = """alchemy, transmutation, philosopher's stone, the soul's ascent, the soul after death, angels, demons, magic,
astrology, horoscope, planets, the zodiac, comets, the moon, the sun, eclipse, cosmology, creation of the world, the flood,
the end of the world, prophecy, dreams, visions, kabbalah, the divine names, the sefirot, gematria, hermes trismegistus,
the one, the intellect, emanation, contemplation, meditation, prayer, mystical union, ecstasy, silence, the void, emptiness,
nirvana, karma, rebirth, yoga, breath, the body, anatomy, the heart, blood, the brain, plague, fever, medicine, herbs,
poison, surgery, pregnancy, childbirth, death, burial, ghosts, witches, the devil, sin, grace, salvation, the trinity,
the eucharist, baptism, monks, the church, heresy, the inquisition, the pope, jesuits, missionaries, rosicrucians,
freemasons, secret societies, the temple, sacrifice, ritual, festivals, music, harmony, number, geometry, the circle,
arithmetic, algebra, mechanics, motion, the vacuum, magnetism, light, colour, optics, the eye, the telescope,
the microscope, minerals, metals, gold, mercury, salt, sulphur, fire, water, air, earth, the elements, the seasons,
weather, earthquakes, volcanoes, the sea, navigation, maps, travel, china, india, persia, egypt, the new world,
the turks, war, weapons, kings, law, justice, taxes, money, trade, agriculture, gardens, wine, food, cooking,
love, marriage, women, friendship, virtue, the passions, anger, happiness, fate, free will, time, memory, language,
grammar, rhetoric, poetry, history, chronology, genealogy, education, children, animals, birds, insects, monsters,
plants, trees, flowers""".replace("\n", " ")
WORDS = [w.strip() for w in WORDS.split(",") if w.strip()]

# Language groups and their colours: warm for the classical and Western, cool for Asia.
GROUPS = [
    ("Latin", ["latin"], (240, 188, 90)),
    ("Greek", ["greek", "ancient greek", "byzantine greek"], (255, 118, 88)),
    ("German, Dutch & Nordic", ["german", "dutch", "middle high german", "low german", "flemish", "middle dutch", "danish",
                                "swedish", "norwegian", "icelandic", "old norse"], (150, 215, 110)),
    ("Russian & Slavic", ["russian", "church slavonic", "old church slavonic", "polish", "czech", "serbian", "bulgarian"], (140, 160, 255)),
    ("Ancient Near East", ["sumerian", "akkadian", "babylonian", "egyptian", "egyptian hieroglyphs", "coptic", "hittite", "ugaritic"], (232, 140, 40)),
    ("French", ["french", "middle french", "old french"], (90, 165, 255)),
    ("Italian", ["italian"], (60, 215, 185)),
    ("English", ["english", "middle english", "early modern english", "old english"], (236, 234, 224)),
    ("Spanish & Portuguese", ["spanish", "portuguese", "catalan"], (255, 226, 70)),
    ("Hebrew, Aramaic & Syriac", ["hebrew", "aramaic", "judeo-arabic", "yiddish", "ladino", "syriac"], (178, 132, 255)),
    ("Arabic, Persian & Turkish", ["arabic", "persian", "ottoman turkish", "turkish", "urdu"], (60, 210, 240)),
    ("Sanskrit & Indic", ["sanskrit", "pali", "hindi", "bengali", "tamil", "marathi", "prakrit"], (255, 110, 190)),
    ("Tibetan & Mongolian", ["tibetan", "classical tibetan", "mongolian"], (210, 120, 255)),
    ("Chinese, Japanese & Korean", ["chinese", "classical chinese", "japanese", "korean"], (255, 82, 82)),
]
OTHER = ("Other", (150, 140, 130))
# Collections that are not a subject (a provenance, a press, a reading room, a picture): never a name,
# never counted as "same subject".
NOT_A_SUBJECT = ("reading room", "press", "miscellany", "school of athens", "leonardo", "shwep", "featured", "bhutan")


def env():
    for f in ENV_FILES:
        if f.exists():
            for l in f.read_text().splitlines():
                if "=" in l and not l.lstrip().startswith("#"):
                    k, v = l.split("=", 1)
                    os.environ.setdefault(k.strip().removeprefix("export "), v.strip().strip('"'))
            return


def log(*a):
    print(f"[{time.strftime('%H:%M:%S')}]", *a, flush=True)


def group_of(lang):
    l = (lang or "").strip().lower()
    for i, (_, names, _) in enumerate(GROUPS):
        if l in names or any(l.startswith(n) for n in names):
            return i
    return len(GROUPS)


# ---------------------------------------------------------------- reading
def fetch_vectors():
    import psycopg
    ids, vecs = [], []
    with psycopg.connect(os.environ["SUPABASE_DB_URL"], connect_timeout=30) as c, c.cursor(name="book_map") as cur:
        cur.itersize = 5000
        cur.execute("select book_id, embedding::text from book_embeddings where embedding is not null")
        for bid, e in cur:
            ids.append(bid); vecs.append(np.array(e[1:-1].split(","), dtype=np.float32))
    return ids, np.stack(vecs)


def fetch_mongo(want_ids):
    import pymongo
    db = pymongo.MongoClient(os.environ["MONGODB_URI"], serverSelectionTimeoutMS=30000)[os.environ.get("MONGODB_DB", "bookstore")]
    proj = {"id": 1, "slug": 1, "title": 1, "display_title": 1, "author": 1, "year": 1, "language": 1,
            "original_language": 1, "collections": 1, "image_thumb": 1, "thumbnail_blob": 1, "thumbnail": 1}
    books = []
    for d in db.books.find({"visible": True, "pages_count": {"$gt": 0}}, proj):
        d["_id"] = str(d["_id"]); books.append(d)
    colls = list(db.collections.find({}, {"slug": 1, "name": 1, "_id": 0}))
    # A book is looked up by `id` OR `_id` (16K books carry a re-minted _id: book-deletion-and-identity.md).
    by = {}
    for b in books:
        by[b["_id"]] = b
        if b.get("id"): by[b["id"]] = b
    hit = [i for i in want_ids if i in by]
    keys = sorted({k for i in hit for k in (by[i].get("id"), by[i]["_id"]) if k})
    terms = {}
    for s in range(0, len(keys), 2000):
        for d in db.book_indexes.aggregate([
                {"$match": {"book_id": {"$in": keys[s:s + 2000]}}},
                {"$project": {"_id": 0, "book_id": 1, **{f: {"$slice": [{"$ifNull": [f"${f}.term", []]}, 100]}
                                                          for f in ("people", "concepts", "keywords")}}}]):
            terms[d["book_id"]] = [t for f in ("people", "concepts", "keywords") for t in (d.get(f) or []) if isinstance(t, str)]
    return by, colls, terms


def embed_queries(words, cache_path):
    cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
    todo = [w for w in words if w not in cache]
    if todo:
        key = os.environ["GEMINI_API_KEY"]
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents?key={key}"
        for k in range(0, len(todo), 100):
            part = todo[k:k + 100]
            body = {"requests": [{"model": "models/gemini-embedding-2", "content": {"parts": [{"text": w}]},
                                  "taskType": "RETRIEVAL_QUERY", "outputDimensionality": 768} for w in part]}
            req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
            res = json.loads(urllib.request.urlopen(req, timeout=60).read())
            for w, e in zip(part, res["embeddings"]):
                cache[w] = e["values"]
        cache_path.write_text(json.dumps(cache))
    log(f"query embeddings: {len(todo)} new, {len(words)} total")
    q = np.array([cache[w] for w in words], dtype=np.float32)
    return q / np.linalg.norm(q, axis=1, keepdims=True)


# ---------------------------------------------------------------- geometry
def knn(A, k, B=None, chunk=1000):
    """Exact k nearest by dot product (A unit rows). B: rows to query (default A, self excluded)."""
    self_q = B is None
    B = A if self_q else B
    nn = np.zeros((len(B), k), np.int32); sim = np.zeros((len(B), k), np.float32)
    for s in range(0, len(B), chunk):
        S = B[s:s + chunk] @ A.T
        if self_q:
            S[np.arange(S.shape[0]), np.arange(s, s + S.shape[0])] = -9
        p = np.argpartition(-S, k, axis=1)[:, :k]; sv = np.take_along_axis(S, p, 1); o = np.argsort(-sv, 1)
        nn[s:s + chunk] = np.take_along_axis(p, o, 1); sim[s:s + chunk] = np.take_along_axis(sv, o, 1)
    return nn, sim


def knn2d(xy, k, rows):
    out = np.zeros((len(rows), k), np.int32)
    for s in range(0, len(rows), 500):
        r = rows[s:s + 500]
        d = ((xy[r, None, :] - xy[None, :, :]) ** 2).sum(-1)
        d[np.arange(len(r)), r] = np.inf
        p = np.argpartition(d, k, axis=1)[:, :k]
        out[s:s + 500] = np.take_along_axis(p, np.argsort(np.take_along_axis(d, p, 1), 1), 1)
    return out


def leiden_levels(nn, sim, Pn, l2_range=(100, 200), l1_range=(15, 25), min_sub=20, min_region_share=0.01):
    """Two Leiden partitions of the book graph. Sub-regions: clusters of 20+ books, 100-200 of them.
    Regions: clusters holding 1%+ of the books, 15-25 of them; the many small islands the graph also has
    (one multi-volume work whose volumes only cite each other) join the region whose centre is nearest.
    Each sub-region then belongs to the region most of its books are in, so the levels nest."""
    import igraph as ig, leidenalg as la
    n, k = nn.shape
    g = ig.Graph(n=n, edges=np.c_[np.repeat(np.arange(n), k), nn.ravel()].tolist(), directed=False)
    g.es["weight"] = np.clip(sim.ravel(), 0.01, None).tolist()
    g = g.simplify(combine_edges="max")

    def search(lo, hi, rng, floor):
        best = None
        for _ in range(14):
            r = math.sqrt(lo * hi)
            m = np.array(la.find_partition(g, la.RBConfigurationVertexPartition, weights="weight", resolution_parameter=r,
                                           seed=7, n_iterations=-1).membership)
            c = int((np.bincount(m) >= floor).sum())
            if best is None or abs(c - sum(rng) / 2) < abs(best[2] - sum(rng) / 2): best = (r, m, c)
            if c < rng[0]: lo = r
            elif c > rng[1]: hi = r
            else: break
        return best

    def fold(m, floor):
        """Books of clusters under `floor` join the big cluster whose centre is nearest to their own cluster's."""
        sz = np.bincount(m); big = np.flatnonzero(sz >= floor)
        cen = np.stack([Pn[m == c].mean(0) for c in big]); cen /= np.linalg.norm(cen, axis=1, keepdims=True)
        out = m.copy()
        for c in np.flatnonzero((sz > 0) & (sz < floor)):
            v = Pn[m == c].mean(0)
            out[m == c] = big[int(np.argmax(cen @ v))]
        return np.unique(out, return_inverse=True)[1]

    r2, m2, _ = search(0.5, 20, l2_range, min_sub)
    sub = fold(m2, min_sub)
    r1, m1, _ = search(0.01, 3, l1_range, int(min_region_share * n))
    reg = fold(m1, int(min_region_share * n))
    sub_parent = np.array([Counter(reg[sub == s]).most_common(1)[0][0] for s in range(sub.max() + 1)])
    used = np.unique(sub_parent); remap = {r: i for i, r in enumerate(used)}
    sub_parent = np.array([remap[r] for r in sub_parent])
    log(f"leiden: {sub.max() + 1} sub-regions (resolution {r2:.2f}), {len(used)} regions (resolution {r1:.3f})")
    return sub, sub_parent, {"sub_resolution": round(r2, 3), "region_resolution": round(r1, 4)}


def label_point(xy):
    """Where a cluster's name goes: the middle of its densest part, snapped to a member."""
    med = np.median(xy, 0)
    d = np.hypot(*(xy - med).T)
    core = xy[d <= np.percentile(d, 60)] if len(xy) > 10 else xy
    c = np.median(core, 0)
    return xy[np.argmin(np.hypot(*(xy - c).T))]


# ---------------------------------------------------------------- names
def norm_term(t):
    t = " ".join(str(t).split()).strip(" .,;:()[]'\"")
    return t


TITLE_STOP = set("""the and for with from into upon that this which their his her its our your are was were not all also
other others some such than then there these those when where what who whom whose about after before under over between
through against without within book books part parts volume volumes vol vols juan chapter chapters edition editions
collected collection complete works work treatise treatises selected selections notes note record records supplement
explanation explanations commentary commentaries imperially commissioned compiled compilation new old first second third
great small short brief true various concerning containing being made very most more much many one two three
de et in ad cum per pro sive seu vel atque ex ab qui quae quod sub super inter liber libri libro tomus tomi pars partes
opera omnia editio nova several detailed inauguralis inaug oratio orationes conclusiones positiones meaning disputatio disputationes dissertatio disp diss pub inaug theses thesis eius suis sua suo
des der die das und von zu mit dem den ein eine le la les du et en au aux sur pour par une il lo gli della delle
del di da""".split())


# Index terms about the book as an object, not about what it says: never a name.
INDEX_STOP = {"dedication", "preface", "index", "title page", "textual criticism", "printing", "printer", "errata",
              "author", "reader", "the reader", "introduction", "table of contents", "colophon", "frontispiece", "appendix",
              "glossary", "bibliography", "footnotes", "commentary", "translation", "editor", "privilege", "censorship",
              "approbation", "imprimatur", "book", "chapter", "dedicatee", "patronage", "the author", "god", "lord"}


def _tokens(title):
    import re
    seen = set()
    for w in re.findall(r"[^\W\d_]{4,}", title or ""):
        low = w.lower()
        if low in TITLE_STOP or low in seen: continue
        seen.add(low); yield low, w


def short_title(t, most=44):
    """A work's title as map lettering: without "Imperially Commissioned", and cut at a word, not mid-word."""
    import re
    t = re.sub(r"^Imperially (Commissioned|Inspected|Compiled) ", "", t).strip()
    if len(t) <= most: return t
    t = t[:most].rsplit(" ", 1)[0]
    return re.sub(r"(\s+(of|and|the|on|in|for|with|to))+$|[\s,;:]+$", "", t) + "…"


def name_clusters(memb, book_terms, titles, authors, nclusters, fallback, top=3):
    """c-TF-IDF: score(t, c) = tf(t, c) / n(c) * log(1 + A / tf(t)), where tf(t, c) counts the cluster's books
    that use t and tf(t) the books anywhere that do, A = mean books per cluster. Each book counts
    1 / (books in its cluster by the same author), so a 100-volume series or one prolific author weighs
    like one book: otherwise the characters of one multi-volume novel name a whole region.
    Terms come from the book's index (people, concepts, keywords); a cluster whose books mostly have no
    index (the Siku Quanshu, Latin disputations) is named from the words of its English titles instead."""
    def run(per_book, min_share, min_authors):
        """Names at the strictest share floor that yields two terms (10%, then 5%, then 3% of the books)."""
        res = None
        for share in (min_share, min_share / 2, min_share * 0.3):
            r, n_with = run1(per_book, share, min_authors)
            res = r if res is None else [a if len(a) >= 2 else b for a, b in zip(res, r)]
        return res, n_with

    def run1(per_book, min_share, min_authors):
        tf_c = [Counter() for _ in range(nclusters)]; authors_c = [defaultdict(set) for _ in range(nclusters)]
        tf = Counter(); shown = defaultdict(Counter); n_with = np.zeros(nclusters)
        for i, toks in enumerate(per_book):
            if not toks: continue
            c, w = memb[i], weight[i]
            n_with[c] += w
            for low, disp in toks:
                tf_c[c][low] += w; tf[low] += w; shown[low][disp] += 1; authors_c[c][low].add(akey[i])
        A = max(1.0, n_with.mean())
        res = []
        for c in range(nclusters):
            if n_with[c] < 3: res.append([]); continue
            sc = sorted(((f / n_with[c] * math.log(1 + A / tf[t]), t) for t, f in tf_c[c].items()
                         if f >= min_share * n_with[c] and len(authors_c[c][t]) >= min_authors), reverse=True)
            picked = []
            for _, t in sc:
                if any(t in p or p in t for p in picked): continue   # "paracelsus" and "theophrastus paracelsus": one is enough
                picked.append(t)
                if len(picked) == top: break
            res.append([shown[t].most_common(1)[0][0] for t in picked])
        return res, n_with

    akey = [(a or "").strip().lower() or (t or "")[:25].lower() for a, t in zip(authors, titles)]
    per = Counter(zip(memb.tolist(), akey))
    weight = np.array([1.0 / per[(m, a)] for m, a in zip(memb.tolist(), akey)])
    total = np.bincount(memb, weights=weight, minlength=nclusters)
    index_toks = []
    for terms in book_terms:
        seen, toks = set(), []
        for t in terms or []:
            disp = norm_term(t); low = disp.lower()
            if len(low) < 3 or low.isdigit() or low in seen or low in INDEX_STOP: continue
            seen.add(low); toks.append((low, disp))
        index_toks.append(toks)
    by_index, n_index = run(index_toks, 0.10, 3)
    # Disputation titles lead with the respondent's name ("Wachmann, Dithmar: Disp. inaug."): a word that is
    # part of anyone's author name is not a subject.
    name_words = {w for a in authors for w, _ in _tokens(a)}
    by_title, _ = run([[x for x in _tokens(t) if x[0] not in name_words] for t in titles], 0.10, 2)
    # A cluster that is mostly one multi-volume work ("Ocean of Jade, juan 204 (vol 115)") is named by that work.
    import re
    stems = [re.split(r",\s*(?:juan|vol)\b|\s*\((?:vol|juan)\b|\s+juan\s", t or "", flags=re.I)[0].strip(" ,.:;") for t in titles]
    names = []
    for c in range(nclusters):
        mem = np.flatnonzero(memb == c)
        stem, f = Counter(stems[i] for i in mem).most_common(1)[0]
        if stem and f >= 0.6 * len(mem):
            names.append([short_title(stem)]); continue
        use_index = n_index[c] >= 0.3 * total[c] and len(by_index[c]) >= 2
        nm = by_index[c] if use_index else (by_title[c] if len(by_title[c]) >= 2 else by_index[c] or by_title[c])
        if not nm and stem and f >= 0.3 * len(mem):
            nm = [short_title(stem)]
        if len(nm) < 2 and fallback[c]:
            nm = nm + [fallback[c]]
        names.append(nm)
    return names


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--version", type=int, required=True, help="the vN this build will be published as")
    ap.add_argument("--cache", default="/data/scratch/sl/book-map-cache", help="query-embedding cache (persists between runs)")
    ap.add_argument("--inputs", help="dev only: reuse fetched inputs from this .npz/.json pair prefix")
    ap.add_argument("--xy", help="dev only: reuse a saved layout (.npy) instead of running UMAP")
    ap.add_argument("--previous", help="the published version's latest.json: this build fails (exit 3) if it has under 90%% of "
                    "its books, or a measure more than 3 points below it")
    args = ap.parse_args()
    out = Path(args.out); (out / "labels").mkdir(parents=True, exist_ok=True)
    cache = Path(args.cache); cache.mkdir(parents=True, exist_ok=True)
    env()
    t0 = time.time()

    # 1. Inputs.
    if args.inputs and Path(args.inputs + ".npz").exists():
        z = np.load(args.inputs + ".npz"); ids, V = list(z["ids"]), z["V"]
        j = json.loads(Path(args.inputs + ".json").read_text()); by, colls, terms = j["by"], j["colls"], j["terms"]
    else:
        ids, V = fetch_vectors(); log(f"book_embeddings: {len(ids):,} vectors")
        by, colls, terms = fetch_mongo(ids)
        if args.inputs:
            np.savez(args.inputs + ".npz", ids=np.array(ids), V=V)
            Path(args.inputs + ".json").write_text(json.dumps({"by": by, "colls": colls, "terms": terms}, default=str))
    live_total = len({b["_id"] for b in by.values()})
    keep = [i for i, b in enumerate(ids) if b in by]
    seen_books, uniq = set(), []
    for i in keep:                                  # one point per book even if both its ids have a row
        bk = by[ids[i]]["_id"]
        if bk not in seen_books: seen_books.add(bk); uniq.append(i)
    keep = uniq
    V = V[keep]; ids = [ids[i] for i in keep]
    V /= np.linalg.norm(V, axis=1, keepdims=True) + 1e-9
    key = [tuple(np.round(v[:12], 4)) for v in V]
    dup = Counter(key); placeholder = {k for k, n in dup.items() if n >= 5}
    if placeholder:
        m = np.array([k not in placeholder for k in key]); V = V[m]; ids = [b for b, x in zip(ids, m) if x]
    n_placeholder = sum(dup[k] for k in placeholder)
    books = [by[b] for b in ids]
    N = len(books)
    log(f"live books {live_total:,}; with a vector {N:,}; dropped {n_placeholder} placeholder vectors")

    # 2. 50 main directions and the neighbour graph.
    mu = V.mean(0)
    _, _, vt = np.linalg.svd(V - mu, full_matrices=False)
    P = (V - mu) @ vt[:50].T
    Pn = P / np.linalg.norm(P, axis=1, keepdims=True)
    nn, sim = knn(Pn, K)
    log("neighbour graph built")

    # 3. Clusters, two levels.
    sub, sub_parent, lres = leiden_levels(nn, sim, Pn)
    region = sub_parent[sub]
    n_sub, n_reg = sub.max() + 1, region.max() + 1

    # 4. Layout.
    if args.xy:
        xy = np.load(args.xy)
    else:
        import umap
        # On the full vectors, not the 50-d PCA the clusters use: measured 2026-11-20 on the 15,230 books
        # v3 also placed, recall@15 30% against 23% and same-subject@15 64% against 57%.
        xy = umap.UMAP(n_neighbors=40, min_dist=0.3, spread=2.0, metric="cosine", random_state=7).fit_transform(V)
    xy = xy - np.median(xy, 0)
    # Pull the outer ring in. UMAP sets apart islands it cannot join (one multi-volume work whose volumes
    # cite only each other: most of the Siku Quanshu), and they framed the whole map, leaving the books
    # most readers come for in a small, over-bright core (2026-11-20 render). Distances between islands
    # carry no meaning in UMAP; each island's own shape and everything inside the 70th-percentile radius
    # are unchanged, so the neighbourhood measures below are taken after this step.
    r = np.hypot(*xy.T); r0 = np.percentile(r, 70)
    far = r > r0
    xy[far] *= ((r0 + (r[far] - r0) * 0.4) / r[far])[:, None]
    xy = xy / np.abs(xy).max()
    log("laid out")

    # 5. Names.
    coll_names = {c["slug"]: c.get("name") or c["slug"] for c in colls if c.get("slug")}
    coll_names = {s: n for s, n in coll_names.items() if not any(x in f"{s} {n}".lower() for x in NOT_A_SUBJECT)}
    subjects = [set(c for c in (b.get("collections") or []) if c in coll_names) for b in books]
    book_terms = [terms.get(b.get("id") or "") or terms.get(b["_id"]) or [] for b in books]

    def top_subject(memb, n):
        out = []
        for c in range(n):
            cnt = Counter(s for i in np.flatnonzero(memb == c) for s in subjects[i])
            size = (memb == c).sum()
            s, f = cnt.most_common(1)[0] if cnt else (None, 0)
            out.append(coll_names[s] if s and f >= 0.25 * size else None)
        return out
    titles = [(b.get("display_title") or b.get("title") or "") for b in books]
    authors = [(b.get("author") or "") for b in books]
    sub_names = name_clusters(sub, book_terms, titles, authors, n_sub, top_subject(sub, n_sub))
    reg_names = name_clusters(region, book_terms, titles, authors, n_reg, top_subject(region, n_reg))
    clusters, regions = [], []
    for level, memb, names, n in ((1, region, reg_names, n_reg), (2, sub, sub_names, n_sub)):
        for c in range(n):
            mem = np.flatnonzero(memb == c)
            x, y = label_point(xy[mem])
            name = " · ".join(names[c][:3]) if names[c] else ""
            cid = f"{'r' if level == 1 else 's'}{c}"
            clusters.append({"id": cid, "level": level, "parent": f"r{sub_parent[c]}" if level == 2 else None, "name": name,
                             "terms": names[c], "x": round(float(x), 4), "y": round(float(y), 4), "size": int(len(mem)),
                             "members": mem.tolist()})
            if name:
                regions.append([round(float(x), 4), round(float(y), 4), name, int(len(mem)), level, cid])
    regions.sort(key=lambda r: (r[4], -r[3]))
    (out / "regions.json").write_text(json.dumps(regions, ensure_ascii=False, separators=(",", ":")))
    (out / "clusters.json").write_text(json.dumps(clusters, ensure_ascii=False, separators=(",", ":")))
    log(f"named {sum(1 for r in regions if r[4] == 1)} regions, {sum(1 for r in regions if r[4] == 2)} sub-regions")

    # 6. Points, labels, legend.
    meta_rows, grp = [], []
    for i, d in enumerate(books):
        lang = d.get("original_language") or d.get("language") or ""
        g = group_of(lang); grp.append(g)
        thumb = d.get("image_thumb") or d.get("thumbnail_blob") or d.get("thumbnail") or ""
        year = d.get("year") if isinstance(d.get("year"), int) else None
        meta_rows.append([(d.get("display_title") or d.get("title") or "").strip()[:140], year, f"/book/{d.get('slug') or d.get('id') or d['_id']}",
                          thumb, (d.get("author") or "").strip()[:80], lang, int(region[i]), int(sub[i])])
    cols = [GROUPS[g][2] if g < len(GROUPS) else OTHER[1] for g in grp]
    buf = np.zeros(N, dtype=[("x", "<f4"), ("y", "<f4"), ("r", "u1"), ("g", "u1"), ("b", "u1"), ("a", "u1")])
    buf["x"], buf["y"] = xy[:, 0], xy[:, 1]
    buf["r"], buf["g"], buf["b"] = zip(*cols); buf["a"] = 255
    buf.tofile(out / "map.bin")
    for k in range(0, N, SHARD):
        (out / "labels" / f"{k // SHARD}.json").write_text(json.dumps(meta_rows[k:k + SHARD], ensure_ascii=False, separators=(",", ":")))
    gc = Counter(grp)
    legend = [[n, list(c), gc.get(i, 0)] for i, (n, _, c) in enumerate(GROUPS)] + [[OTHER[0], list(OTHER[1]), gc.get(len(GROUPS), 0)]]
    (out / "legend.json").write_text(json.dumps([l for l in legend if l[2]], separators=(",", ":")))

    # 7. Ready-made searches: the 200 books whose vectors are closest to the words.
    q = embed_queries(WORDS, cache / "query-embeddings.json")
    S = V @ q.T
    sugg = {w: [int(i) for i in np.argsort(-S[:, j])[:200]] for j, w in enumerate(WORDS)}
    (out / "suggestions.json").write_text(json.dumps(sugg, separators=(",", ":")))

    # 8. Measures (seeded sample, so two runs on the same data agree).
    rng = np.random.default_rng(7)
    samp = rng.choice(N, size=min(2500, N), replace=False)
    t16, _ = knn(V, K + 1, B=V[samp])
    true_nn = np.array([[j for j in row if j != s][:K] for row, s in zip(t16, samp)])   # self never counted
    map_nn = knn2d(xy, K, samp)
    recall = float(np.mean([len(set(a) & set(b)) / K for a, b in zip(true_nn, map_nn)]))
    has = [i for i, s in enumerate(samp) if subjects[s]]

    def same_subject(nbrs):
        return float(np.mean([np.mean([bool(subjects[samp[i]] & subjects[j]) for j in nbrs[i]]) for i in has]))
    rand = rng.integers(0, N, size=(len(samp), K))
    measures = {"sample": int(len(samp)), "sample_with_subject": len(has), "recall_at_15": round(recall, 4),
                "same_subject_at_15_map": round(same_subject(map_nn), 4), "same_subject_at_15_true": round(same_subject(true_nn), 4),
                "same_subject_at_15_random": round(same_subject(rand), 4)}
    log("measures", measures)

    (out / "meta.json").write_text(json.dumps({
        "version": args.version, "books": N, "live_books": live_total, "placeholder_dropped": n_placeholder,
        "source": "book_embeddings (gemini-embedding-2, 768-d)", "regions": int(n_reg), "sub_regions": int(n_sub), **lres,
        "layout": {"input": "full 768-d vectors", "clusters_on": "50-d PCA", "umap": {"n_neighbors": 40, "min_dist": 0.3, "spread": 2.0, "metric": "cosine"}},
        "measures": measures, "colour": "language of the original",
        "names": "c-TF-IDF over book_indexes people, concepts and keywords; subject collection as fallback",
        "built": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "seconds": round(time.time() - t0),
    }, indent=1))
    # 9. Gates: a build that lost books or got worse is not published (the weekly job pages instead).
    prev = json.loads(Path(args.previous).read_text()) if args.previous and Path(args.previous).exists() else {}
    fails = []
    if prev.get("books") and N < 0.9 * prev["books"]:
        fails.append(f"{N:,} books, under 90% of the {prev['books']:,} in {prev.get('version')}")
    pm = prev.get("measures") or {"recall_at_15": 0.28, "same_subject_at_15_map": 0.58}   # v4's first build, 2026-11-20
    for k in ("recall_at_15", "same_subject_at_15_map"):
        if pm.get(k) and measures[k] < pm[k] - 0.03:
            fails.append(f"{k} {measures[k]:.3f}, more than 3 points under {pm[k]:.3f}")
    if n_reg < 8 or n_sub < 40:
        fails.append(f"only {n_reg} regions and {n_sub} sub-regions")
    if fails:
        (out / "FAILED").write_text("\n".join(fails) + "\n")
        log("NOT PUBLISHABLE: " + "; ".join(fails))
        sys.exit(3)
    log(f"done -> {out} ({time.time() - t0:.0f} s)")


if __name__ == "__main__":
    main()
