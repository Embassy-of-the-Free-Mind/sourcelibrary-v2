#!/usr/bin/env python3
"""WorldCat step A for the Japanese census (#1326): the blind sample, name variants and planned queries.

PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-zh-sample.mjs (#1304 step A for the Siku frame: the
same three stages, the same file shapes, the same query grammar). It reads the Siku verdicts and builds pinyin and
Wade-Giles forms; this reads the Japanese census verdicts and builds Hepburn (with and without macrons), kanji and
kana forms, so it is a sibling rather than a flag on that script. The fetch is unchanged: worldcat-check.mjs --frame ja.

  sample    seeded (1326) draw from the census's final verdicts (estimate.py's rule): 300 negatives (final negative,
            no excerpt found, not unsure, not a container) allocated to the census strata in proportion to the
            estimated in-frame size of each stratum (largest remainder); controls are every census work with an
            English translation (complete or substantial, origin N or V), then the N works found only as excerpts, up
            to 40, each with its known English citation.
  variants  Sonnet (claude -p, subscription, no tools), 15 works a call, blind to role: title in kanji and kana,
            Hepburn (ALA-LC word division, with macrons and without), author in kanji and Hepburn with art names, a
            literal English title, the English titles a translator would use, and one subject word.
  queries   deterministic: 4-8 WorldCat query strings per work in the form worldcat-check.mjs sends.

Usage: worldcat-ja-sample.py --stage sample|variants|queries --census /root/jobs/japanese-census-1326 [--concurrency 3]
Writes scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-ja/{probe-sample,control-sample,sample,
variants,planned-queries}.jsonl, controls.json and draw.json. works.json and answer-key.json are then written by
worldcat-check.mjs --frame ja --build-only --out <that dir>.
"""
import argparse, collections, concurrent.futures as cf, json, os, random, re, subprocess, sys, unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
OUT = os.path.join(REPO, "scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-ja")
SEED, N_NEG, MAX_CTRL = 1326, 300, 40
sys.path.insert(0, HERE)
import importlib.util  # noqa: E402
_spec = importlib.util.spec_from_file_location("est", os.path.join(HERE, "estimate.py"))
est = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(est)


def rj(fn):
    return [json.loads(l) for l in open(fn) if l.strip()] if os.path.exists(fn) else []


def wj(fn, rows):
    with open(fn, "w") as g:
        for r in rows:
            g.write(json.dumps(r, ensure_ascii=False) + "\n")


def sample(S):
    cards = {w["key"]: w for w in json.load(open(f"{S}/frame/blind.json"))["works"]}
    smp = {c["key"]: c for c in rj(f"{S}/frame/sample.jsonl")}
    A = {r["key"]: r for r in rj(f"{S}/verdicts-A.jsonl") if r.get("translation_verdict") != "FAIL"}
    B = {r["key"]: r for r in rj(f"{S}/verdicts-B.jsonl") if r.get("translation_verdict") != "FAIL"}
    O = {r["key"]: r for r in rj(f"{S}/verdicts-opus.jsonl") if r.get("translation_verdict") != "FAIL"}
    fe = json.load(open(f"{S}/frame/frame-estimate.json"))
    fin = {}
    for k in smp:
        f = est.final(A.get(k), B.get(k), O.get(k))
        if f is not None:
            fin[k] = f

    def row(k):
        c, w = smp[k], cards[k]
        return {"key": k, "lang": "japanese", "pool": c["stratum"], "wave": "ja", "author": w.get("author_ja") or "",
                "author_hepburn": w.get("author_hepburn"), "title": w["title_ja"], "title_hepburn": w.get("title_hepburn"),
                "titles": [w["title_ja"], *w.get("other_titles", [])], "print_year": w.get("print_year"),
                "genre_ja": w.get("genre_ja"), "genre_en": w.get("genre_en"), "weight": None}

    neg_pool = sorted(k for k, f in fin.items() if f["via"] == "both_negative" or
                      (not f["any"] and not f["unsure"] and not f["container"]))
    # negatives by stratum, in proportion to the estimated in-frame size
    Nh = {h: (s["N_list"] if h == "L" else s["N_list"] * (s["share_in"] or 0)) for h, s in fe["strata"].items()}
    Nh = {h: v for h, v in Nh.items() if v > 0 and any(smp[k]["stratum"] == h for k in neg_pool)}
    tot = sum(Nh.values())
    quota = {h: int(N_NEG * v / tot) for h, v in Nh.items()}
    for h, _ in sorted(((h, N_NEG * v / tot - quota[h]) for h, v in Nh.items()), key=lambda x: -x[1])[:N_NEG - sum(quota.values())]:
        quota[h] += 1
    rng = random.Random(SEED)
    neg, pool_by = [], {}
    for h in sorted(quota):
        p = [k for k in neg_pool if smp[k]["stratum"] == h]
        pool_by[h] = len(p)
        if len(p) < quota[h]:
            sys.exit(f"stratum {h}: pool {len(p)} < quota {quota[h]}")
        rng.shuffle(p)
        neg += sorted(p[:quota[h]])
    # controls: translated (complete/substantial, N then V), then N excerpts
    tier = lambda f: ("complete_N" if f["complete"] and f["origin"] == "N" else "complete_V" if f["complete"] else
                      "excerpt_N" if f["any"] and f["origin"] == "N" else None)
    order = {"complete_N": 0, "complete_V": 1, "excerpt_N": 2}
    ctrl = sorted((k for k, f in fin.items() if tier(f)), key=lambda k: (order[tier(fin[k])], k))[:MAX_CTRL]
    controls = []
    for k in ctrl:
        o = O.get(k, {})
        controls.append({"key": k, "title_ja": cards[k]["title_ja"], "author_ja": cards[k].get("author_ja"), "tier": tier(fin[k]),
                         "origin": o.get("origin"), "relationship": o.get("relationship"), "first_english_year": o.get("first_english_year"),
                         "citation": o.get("first_english") or o.get("prior"), "source": o.get("first_english_source") or o.get("evidence_url")})
    os.makedirs(OUT, exist_ok=True)
    negr, ctrr = [row(k) for k in neg], [row(k) for k in ctrl]
    wj(f"{OUT}/probe-sample.jsonl", negr)
    wj(f"{OUT}/control-sample.jsonl", ctrr)
    allr = negr + ctrr
    random.Random(SEED + 1).shuffle(allr)
    wj(f"{OUT}/sample.jsonl", allr)
    json.dump(controls, open(f"{OUT}/controls.json", "w"), ensure_ascii=False, indent=1)
    draw = {"issue": "#1326", "parent": ["#954"], "seed": SEED, "census": "japanese-census-1326 (NIJL Kokusho frame, stratified; estimate.py final verdicts)",
            "negatives": {"rule": "final negative: no English at any extent, not unsure, not a container", "n": len(neg), "quota_by_stratum": quota,
                          "pool_by_stratum": pool_by, "pool": len(neg_pool), "allocation": "in proportion to each stratum's estimated in-frame size"},
            "controls": {"rule": "complete or substantial English (origin N, then V), then origin-N works found only as excerpts; max 40",
                         "n": len(controls), "by_tier": dict(collections.Counter(c["tier"] for c in controls))}}
    json.dump(draw, open(f"{OUT}/draw.json", "w"), ensure_ascii=False, indent=1)
    print(json.dumps(draw, ensure_ascii=False))


PROMPT = """For each work below, from the NIJL Kokusho Database (Japanese books printed before 1700), give the NAME and TITLE forms under which an English translation or an English-language study of it would be catalogued in a library. Do not say whether a translation exists; give forms only.

Notes:
- title_hepburn: modified Hepburn with macrons, word-divided as US library catalogues (ALA-LC) file it, e.g. "Kōshoku ichidai otoko", "Tsurezuregusa", "Nihon eitaigura". title_hepburn_plain: the same with the macrons dropped ("Koshoku ichidai otoko"). title_hepburn_joined: the same with no spaces and no macrons, e.g. "Koshokuichidaiotoko".
- title_kana: the reading in hiragana, as the card gives it (or your reading). title_ja: the title in kanji as written.
- author_ja: the person's usual name in kanji; author_hepburn: family name first, macrons (e.g. "Ihara Saikaku"); author_hepburn_plain: no macrons. author_variants: up to 4 other forms an English book may use (art name or 号 alone, e.g. "Saikaku", "Basho"; a Buddhist name; given name first). Anonymous: empty strings and [].
- title_literal: a literal English rendering of the title. english_titles: up to 3 titles a translator would plausibly use (not the literal one).

WORKS:
%s

Reply with ONE JSON array, one object per work, and nothing else:
[{"key": "<key>", "surname": "<family name in Hepburn without macrons, or the art name if that is how the person is known; empty if anonymous>", "author_ja": "", "author_hepburn": "", "author_hepburn_plain": "", "author_variants": [], "title_ja": "", "title_kana": "", "title_hepburn": "", "title_hepburn_plain": "", "title_hepburn_joined": "", "title_literal": "", "short_title": "<the title in kanji>", "latin_title": "", "english_titles": [], "keywords": ["<2-3 distinctive content words, in English>"], "subject": "<one English subject word: poetry, haikai, drama, fiction, Buddhism, Zen, Confucianism, Shinto, medicine, mathematics, geography, history, law, calendar, cookery, music, ...>"}]"""


def card(w):
    return (f"{w['key']} | {w['title']}" + (f" (also: {', '.join(w['titles'][1:])})" if len(w["titles"]) > 1 else "") +
            f" | card Hepburn \"{w.get('title_hepburn') or ''}\" | author {w['author'] or 'anonymous'}" +
            (f" (card Hepburn \"{w['author_hepburn']}\")" if w.get("author_hepburn") else "") +
            f" | printed {w.get('print_year')} | genre {w.get('genre_ja') or ''} ({w.get('genre_en') or ''})")


def claude(prompt):
    p = subprocess.run(["claude", "-p", prompt, "--model", "sonnet", "--strict-mcp-config", "--setting-sources", "local",
                        "--disable-slash-commands", "--no-session-persistence", "--tools", "",
                        "--system-prompt", "You are a careful japanologist and bibliographer. Answer exactly in the requested JSON.",
                        "--output-format", "json"], capture_output=True, text=True, timeout=900)
    try:
        t = json.loads(p.stdout).get("result") or ""
        a, b = t.find("["), t.rfind("]")
        return json.loads(t[a:b + 1])
    except Exception as e:  # noqa: BLE001
        print(f"variants FAIL: {e} {p.stderr[:200]}", flush=True)
        return None


def variants(conc):
    smp = rj(f"{OUT}/sample.jsonl")
    fn = f"{OUT}/variants.jsonl"
    done = {r["key"] for r in rj(fn)}
    todo = [w for w in smp if w["key"] not in done]
    batches = [todo[i:i + 15] for i in range(0, len(todo), 15)]
    print(f"variants: {len(todo)} works in {len(batches)} calls", flush=True)
    with cf.ThreadPoolExecutor(conc) as ex:
        for b, arr in zip(batches, ex.map(lambda b: claude(PROMPT % "\n".join(map(card, b))), batches)):
            if not isinstance(arr, list):
                continue
            keys = {w["key"] for w in b}
            with open(fn, "a") as g:
                for v in arr:
                    if v.get("key") in keys and v["key"] not in done:
                        g.write(json.dumps({**v, "model": "claude-sonnet"}, ensure_ascii=False) + "\n")
                        done.add(v["key"])
    left = sum(1 for w in smp if w["key"] not in done)
    print(f"{left} works still without variants; run again" if left else "all works have variants")


# ---- queries: the grammar of worldcat-zh-sample.mjs (kw:/au: terms ANDed; the fetcher adds inLanguage=eng)
STOP = {"the", "of", "and", "on", "a", "an", "in", "to", "for", "from", "with", "by", "at", "records", "record",
        "collected", "works", "book", "notes", "collection"}


def strip(s):
    return re.sub(r"\s+", " ", re.sub(r"[\"():;,.?!\[\]·・「」『』（）、。]", " ", str(s or ""))).strip()


def ascii_fold(s):
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()


def toks(s, mn=1):
    return [t for t in strip(s).split(" ") if len(t) >= mn]


def eng_words(s):
    return [t for t in toks(s, 4) if t.lower() not in STOP]


def common_word(titles):
    n, first = collections.Counter(), []
    for t in titles:
        for w in dict.fromkeys(x.lower() for x in eng_words(t)):
            if w not in n:
                first.append(w)
            n[w] += 1
    if not first:
        return None
    best = sorted(first, key=lambda w: -n[w])[0]
    return best[0].upper() + best[1:]


def queries_for(w, v):
    out = []

    def add(t, q):
        if q and not any(x["q"] == q for x in out):
            out.append({"key": w["key"], "type": t, "q": q})
    hp = toks(ascii_fold(v.get("title_hepburn_plain") or v.get("title_hepburn") or ""))
    hj = strip(ascii_fold(v.get("title_hepburn_joined") or "")).replace(" ", "")
    tj = strip(v.get("title_ja") or w["title"]).replace(" ", "")
    tj = re.sub(r"（.*$", "", tj)
    tk = strip(v.get("title_kana") or "").replace(" ", "")
    au = toks(ascii_fold(v.get("author_hepburn_plain") or v.get("author_hepburn") or ""))
    lit = eng_words(v.get("title_literal"))
    subj = (strip(v.get("subject")).split(" ") or [""])[0]
    # 1 Hepburn title, word-divided, macrons dropped (WorldCat folds diacritics), every word ANDed
    if hp:
        add("hepburn_title", " AND ".join(f"kw:{t}" for t in hp))
    # 2 joined, when short enough to be how English writers cite it (Tsurezuregusa, Hōjōki)
    if hj and len(hp) > 1 and len(hj) <= 16:
        add("hepburn_joined", f"kw:{hj}")
    # 3 the title in kanji, and 4 in kana (an English book with a parallel Japanese title carries one of them)
    if tj:
        add("kanji_title", f'kw:"{tj}"')
    if tk and tk != tj:
        add("kana_title", f'kw:"{tk}"')
    if au:
        c = common_word([*(v.get("english_titles") or []), v.get("title_literal") or ""])
        # 5 author + one English-title word, 6 author + subject
        if c:
            add("author_english_title", " AND ".join([*(f"kw:{t}" for t in au), f"kw:{c}"]))
        if subj:
            add("author_subject", " AND ".join(f"au:{t}" for t in au) + f" AND kw:{subj}")
        # 7 the art name alone with the subject (Saikaku, Bashō: how English titles name them)
        alt = [ascii_fold(x) for x in (v.get("author_variants") or []) if x and " " not in x.strip() and re.match(r"^[A-Za-zāīūēōĀĪŪĒŌ'-]+$", x.strip())]
        if alt and subj and alt[0].lower() not in (t.lower() for t in au):
            add("artname_subject", f"kw:{alt[0]} AND kw:{subj}")
    else:
        e0 = eng_words((v.get("english_titles") or [""])[0])
        if len(e0) >= 2:
            add("english_title", " AND ".join(f"kw:{t}" for t in e0[:3]))
        if len(lit) >= 2:
            add("literal_title", " AND ".join(f"kw:{t}" for t in lit[:3]))
        head = sorted(hp, key=len, reverse=True)[0] if hp else None
        if head and len(head) >= 4 and subj:
            add("hepburn_subject", f"kw:{head} AND kw:{subj}")
    return out[:8]


def queries():
    smp = rj(f"{OUT}/sample.jsonl")
    V = {v["key"]: v for v in rj(f"{OUT}/variants.jsonl")}
    miss = [w["key"] for w in smp if w["key"] not in V]
    if miss:
        sys.exit(f"{len(miss)} works have no variants ({miss[:5]})")
    rows = [q for w in smp for q in queries_for(w, V[w["key"]])]
    wj(f"{OUT}/planned-queries.jsonl", rows)
    per = collections.Counter(r["key"] for r in rows)
    print(f"{len(rows)} queries for {len(per)} works (min {min(per.values())}, max {max(per.values())})",
          json.dumps(collections.Counter(r["type"] for r in rows)))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", required=True, choices=["sample", "variants", "queries"])
    ap.add_argument("--census", default=os.environ.get("JOB_SCRATCH", "/root/jobs/japanese-census-1326"))
    ap.add_argument("--concurrency", type=int, default=3)
    a = ap.parse_args()
    {"sample": lambda: sample(a.census), "variants": lambda: variants(a.concurrency), "queries": queries}[a.stage]()
