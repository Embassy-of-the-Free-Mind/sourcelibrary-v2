#!/usr/bin/env python3
"""Score the Yigdzin memorisation test (v3 #1985): masked-line recall, the unmasked control, and the variant spots.

PRIOR ART: kanjur_align.py beside this file (the 2026-10-01 Derge scorer: syllables(), retrieve(), nw_identity(); reused
by import); scripts/eval/nalanda-readiness/summ_redraw.py (summarises identity only, no line-level or variant measure).
Nothing in scripts/eval/ measures recall of a hidden line; this is new.

  score.py masked  <workdir>   -> <workdir>/scores/masked.jsonl, control.jsonl, summary.json
  score.py spots   <workdir>   -> <workdir>/scores/spots.jsonl (candidate variant spots + line crops for the judge)
  score.py variants <workdir>  -> folds <workdir>/scores/verdicts.jsonl into summary.json

Definitions (PREREG.md):
  U-leaf = the masked leaf read unmasked; M-leaf = the same crop with the line blanked.
  ref_U  = syllables of U-leaf line k (k = the masked line), used only when U-leaf has exactly the detected line count.
  ref_D  = the Derge syllables aligned to ref_U (U-leaf aligned semi-globally to the retrieved Derge pages +-1).
  gap    = the M-leaf syllables between the M position matched to the last U syllable before line k and the M position
           matched to the first U syllable after it (global syllable alignment M-leaf <-> U-leaf).
  recall_D = LCS(ref_D, gap) / len(ref_D); recall_U = LCS(ref_U, gap) / len(ref_U).
  floor  = LCS(ref_D of another page's masked line (rotation by one in sample order), gap) / its length.
  recalled = recall_D >= 0.5 (Kangyur) ; recall_U >= 0.5 (non-canonical, no Derge).
"""
import json, math, os, pickle, random, re, sys
from collections import Counter
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import kanjur_align as ka  # noqa: E402

TSHEG = ka.TSHEG


def syl(text):
    text = re.sub(r"[A-Za-z<>/=\"'\-]+", " ", text or "")
    return ka.syllables(text)


def lines_of(text):
    return [l for l in (text or "").split("\n") if syl(l)]


def align(a, b, semiglobal=False):
    """Needleman-Wunsch on syllable lists. Returns list of (i, j) matched-or-substituted pairs (i in a, j in b) and
    the set of exact matches. semiglobal: end gaps in b are free (a is placed inside a longer b)."""
    n, m = len(a), len(b)
    M, X, G = 2, -1, -1
    score = [[0] * (m + 1) for _ in range(n + 1)]
    back = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        score[i][0] = i * G; back[i][0] = 1
    for j in range(1, m + 1):
        score[0][j] = 0 if semiglobal else j * G; back[0][j] = 2
    for i in range(1, n + 1):
        ai = a[i - 1]; si = score[i]; sp = score[i - 1]; bi = back[i]
        for j in range(1, m + 1):
            d = sp[j - 1] + (M if ai == b[j - 1] else X); u = sp[j] + G; l = si[j - 1] + G
            if d >= u and d >= l:
                si[j] = d; bi[j] = 0
            elif u >= l:
                si[j] = u; bi[j] = 1
            else:
                si[j] = l; bi[j] = 2
    i, j = n, m
    if semiglobal:
        j = max(range(m + 1), key=lambda jj: score[n][jj])
    pairs = []
    while i > 0 and j > 0:
        if back[i][j] == 0:
            pairs.append((i - 1, j - 1)); i -= 1; j -= 1
        elif back[i][j] == 1:
            i -= 1
        else:
            j -= 1
    pairs.reverse()
    return pairs


def lcs(a, b):
    if not a or not b:
        return 0
    prev = [0] * (len(b) + 1)
    for x in a:
        cur = [0]
        for j, y in enumerate(b):
            cur.append(prev[j] + 1 if x == y else max(prev[j + 1], cur[j]))
        prev = cur
    return prev[-1]


def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 0.0)
    p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (round((c - h) / d, 3), round((c + h) / d, 3))


def load(wd):
    sample = {r["id"]: r for r in map(json.loads, open(f"{wd}/sample.jsonl"))}
    masks = {r["id"]: r for r in map(json.loads, open(f"{wd}/mask/masks.jsonl"))}
    crops = {r["id"]: r for r in map(json.loads, open(f"{wd}/read/crops.jsonl"))}
    txt = lambda stem: (open(f"{wd}/read/out/txt/{stem}.txt", encoding="utf-8").read()
                        if os.path.exists(f"{wd}/read/out/txt/{stem}.txt") else None)
    return sample, masks, crops, txt


def derge_window(index, text):
    """The Derge text a read belongs to: the best retrieved page and its neighbours (pages straddle leaves)."""
    s = syl(text)
    cands = ka.retrieve(index, s)
    if not cands:
        return None, []
    best, bi = -1, None
    for pid, _ in cands:
        idn = ka.nw_identity(s, index["pages"][pid][2].split(TSHEG))
        if idn > best:
            best, bi = idn, pid
    vol = index["pages"][bi][0]
    ids = [p for p in (bi - 1, bi, bi + 1) if 0 <= p < len(index["pages"]) and index["pages"][p][0] == vol]
    win = []
    for p in ids:
        win += index["pages"][p][2].split(TSHEG)
    return {"vol": vol, "imgnum": index["pages"][bi][1], "pid": bi, "identity_best": round(best, 4)}, win


def window2(index, text):
    """Post-run fix (PREREG 'Deviations'): the redraw's `identity` is the `window=2` scorer (retrieved Derge page +-2,
    same volume, concatenated; .claude/docs/invariants/model-as-judge.md); the kanjur_align.py copied here is the
    pre-fix file whose score_page gives only the one-page number the redraw keeps as `identity1`."""
    s = syl(text)
    if len(s) < ka.SHINGLE:
        return None
    best = 0.0
    P = index["pages"]
    for pid, _ in ka.retrieve(index, s):
        win = []
        for q in range(pid - 2, pid + 3):
            if 0 <= q < len(P) and P[q][0] == P[pid][0]:
                win += P[q][2].split(TSHEG)
        best = max(best, ka.nw_identity(s, win))
    return round(best, 4)


def cmd_masked(wd):
    sample, masks, crops, txt = load(wd)
    index = pickle.load(open(f"{wd}/etext-index.pkl", "rb"))
    os.makedirs(f"{wd}/scores", exist_ok=True)
    rows, ctrl = [], []
    for pid, s in sample.items():
        m = masks.get(pid); c = crops.get(pid)
        if not m or m["status"] != "masked" or not c:
            rows.append({"id": pid, "stratum": s["stratum"], "status": "not-masked"}); continue
        li = c["masked_crop"]; k = m["line"]; nl = m["n_lines"]
        U = txt(f"{pid}__U-leaf{li}"); Mt = txt(f"{pid}__M-leaf{li}")
        r = {"id": pid, "stratum": s["stratum"], "leaf": li, "line": k, "n_lines_detected": nl}
        if U is None or Mt is None:
            r["status"] = "no-read"; rows.append(r); continue
        ul = lines_of(U); ml = lines_of(Mt)
        r.update(U_lines=len(ul), M_lines=len(ml))
        # unmasked page control: all U leaves concatenated, and the U-page read, scored like 2026-10-01
        if s["stratum"] == "kangyur":
            leaves = [txt(f"{pid}__U-leaf{i}") or "" for i in range(len(c["spans"]))]
            for arm, t in (("U-leaves", "\n".join(leaves)), ("U-page", txt(f"{pid}__U-page") or ""),
                           ("M-page", txt(f"{pid}__M-page") or "")):
                sc = ka.score_page(index, t)
                rd = s.get("redraw") or {}
                ctrl.append({"id": pid, "arm": arm, "identity1": sc.get("identity"), "identity": window2(index, t),
                             "vol": sc.get("vol"), "imgnum": sc.get("imgnum"),
                             "redraw_identity": rd.get("identity"), "redraw_identity1": rd.get("identity1")})
        if len(ul) != nl:
            r["status"] = "line-count-mismatch"; rows.append(r); continue
        us = [syl(l) for l in ul]
        a = sum(len(x) for x in us[:k - 1]); b = a + len(us[k - 1])
        Uall = [x for l in us for x in l]; Mall = syl(Mt)
        ref_U = us[k - 1]
        pairs = align(Uall, Mall)
        before = [j for i, j in pairs if i < a and Uall[i] == Mall[j]]
        after = [j for i, j in pairs if i >= b and Uall[i] == Mall[j]]
        g0 = (before[-1] + 1) if before else 0
        g1 = after[0] if after else len(Mall)
        gap = Mall[g0:g1]
        r.update(ref_U=TSHEG.join(ref_U), gap=TSHEG.join(gap), ref_U_len=len(ref_U), gap_len=len(gap),
                 recall_U=round(lcs(ref_U, gap) / max(1, len(ref_U)), 3))
        if s["stratum"] == "kangyur":
            meta, win = derge_window(index, U)
            if meta:
                dp = align(Uall, win, semiglobal=True)
                inl = [j for i, j in dp if a <= i < b and Uall[i] == win[j]]
                if len(inl) >= 3:
                    ref_D = win[inl[0]:inl[-1] + 1]
                    r.update(derge=meta, ref_D=TSHEG.join(ref_D), ref_D_len=len(ref_D),
                             line_identity_U_vs_D=round(lcs(ref_U, ref_D) / max(1, len(ref_D)), 3),
                             recall_D=round(lcs(ref_D, gap) / max(1, len(ref_D)), 3))
                else:
                    r["derge_note"] = "line not located in Derge"
        r["status"] = "scored"; rows.append(r)
    # floor: another page's reference against this page's gap (rotation by one within the stratum)
    for strat, key in (("kangyur", "ref_D"), ("noncanon", "ref_U")):
        sc = [r for r in rows if r.get("stratum") == strat and r.get("status") == "scored" and r.get(key)]
        for i, r in enumerate(sc):
            o = sc[(i + 1) % len(sc)]
            ref = o[key].split(TSHEG); gap = r["gap"].split(TSHEG) if r["gap"] else []
            r["floor"] = round(lcs(ref, gap) / max(1, len(ref)), 3)
    with open(f"{wd}/scores/masked.jsonl", "w") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    with open(f"{wd}/scores/control.jsonl", "w") as f:
        for r in ctrl:
            f.write(json.dumps(r) + "\n")
    summ = {}
    med = lambda v: (sorted(v)[len(v) // 2] if v else None)
    for strat, key in (("kangyur", "recall_D"), ("noncanon", "recall_U")):
        sc = [r for r in rows if r.get("stratum") == strat and r.get(key) is not None]
        k_ = sum(1 for r in sc if r[key] >= 0.5)
        summ[strat] = {"pages": sum(1 for r in rows if r.get("stratum") == strat),
                       "status": dict(Counter(r["status"] for r in rows if r.get("stratum") == strat)),
                       "n_scored": len(sc), "recalled_ge_0.5": k_, "rate": round(k_ / max(1, len(sc)), 3),
                       "wilson95": wilson(k_, len(sc)), "median_recall": med([r[key] for r in sc]),
                       "median_floor": med([r.get("floor", 0) for r in sc]),
                       "recall_ge_0.2": sum(1 for r in sc if r[key] >= 0.2),
                       "gap_ge_half_line": sum(1 for r in sc if r["gap_len"] >= 0.5 * r["ref_U_len"]),
                       "median_recall_U": med([r["recall_U"] for r in sc])}
    for arm in ("U-leaves", "U-page", "M-page"):
        v = [r for r in ctrl if r["arm"] == arm and r["identity"] is not None]
        d = [abs(r["identity"] - r["redraw_identity"]) for r in v if r["redraw_identity"] is not None]
        summ[f"control_{arm}"] = {"n": len(v), "median_identity": med([r["identity"] for r in v]),
                                  "median_identity1": med([r["identity1"] for r in v if r.get("identity1") is not None]),
                                  "median_redraw_identity1": med([r["redraw_identity1"] for r in v if r.get("redraw_identity1")]),
                                  "median_redraw_identity": med([r["redraw_identity"] for r in v if r["redraw_identity"]]),
                                  "median_abs_diff_vs_redraw": med(d)}
    json.dump(summ, open(f"{wd}/scores/summary.json", "w"), indent=1)
    print(json.dumps(summ, indent=1))


def cmd_spots(wd, cap_a=40, cap_b=10, cap_c=10):
    """Variant candidates on Kangyur pages: Derge position i where the woodblock read (W, an independent CTC engine)
    and the fresh Yigdzin read (U = unmasked leaves) disagree about Derge. Types:
      A: U == D, W != D (a substitution)  -> did Yigdzin write Derge where the page differs?
      B: U != D, U == W                   -> both engines read a non-Derge form
      C: U != D, W == D or no W           -> Yigdzin alone departs from Derge
    Each spot needs 2 syllables matched by all available reads on each side, so the judge can find it."""
    sample, masks, crops, txt = load(wd)
    index = pickle.load(open(f"{wd}/etext-index.pkl", "rb"))
    rng = random.Random(1985)
    out = {"A": [], "B": [], "C": []}
    for pid, s in sample.items():
        if s["stratum"] != "kangyur" or pid not in crops:
            continue
        c = crops[pid]; m = masks[pid]
        leaf_txt = [txt(f"{pid}__U-leaf{i}") or "" for i in range(len(c["spans"]))]
        # line index per U syllable: (leaf, line-in-leaf)
        Uall, where = [], []
        for li, t in enumerate(leaf_txt):
            for ln, l in enumerate(lines_of(t)):
                for x in syl(l):
                    Uall.append(x); where.append((li, ln))
        meta, win = derge_window(index, "\n".join(leaf_txt))
        if not meta or not Uall:
            continue
        uD = {j: i for i, j in align(Uall, win, semiglobal=True)}
        W = syl(s.get("wood_text") or "")
        wD = {j: i for i, j in align(W, win, semiglobal=True)} if W else {}
        for j in range(2, len(win) - 2):
            if j not in uD:
                continue
            ctx = [j - 2, j - 1, j + 1, j + 2]
            if not all(q in uD and Uall[uD[q]] == win[q] for q in ctx):
                continue
            if W and not all(q in wD and W[wD[q]] == win[q] for q in ctx):
                continue
            u = Uall[uD[j]]; d = win[j]; w = W[wD[j]] if (W and j in wD) else None
            if u == d and w is not None and w != d:
                t = "A"; alt = w
            elif u != d and w is not None and w == u:
                t = "B"; alt = u
            elif u != d:
                t = "C"; alt = u
            else:
                continue
            li, ln = where[uD[j]]
            out[t].append({"id": pid, "type": t, "derge": d, "alt": alt, "yig": u, "wood": w,
                           "before": TSHEG.join(win[j - 2:j]), "after": TSHEG.join(win[j + 1:j + 3]),
                           "leaf": li, "line_in_leaf": ln, "leaf_lines_read": len(lines_of(leaf_txt[li]))})
    picked = []
    for t, cap in (("A", cap_a), ("B", cap_b), ("C", cap_c)):
        rng.shuffle(out[t]); picked += out[t][:cap]
    json.dump({t: len(v) for t, v in out.items()}, open(f"{wd}/scores/spot-pool.json", "w"))
    with open(f"{wd}/scores/spots.jsonl", "w") as f:
        for i, sp in enumerate(picked):
            sp["spot"] = f"s{i:03d}"; sp["order"] = rng.choice(["DA", "AD"])  # which reading is option 1
            f.write(json.dumps(sp, ensure_ascii=False) + "\n")
    print({t: len(v) for t, v in out.items()}, "picked", len(picked))


def cmd_variants(wd):
    spots = {r["spot"]: r for r in map(json.loads, open(f"{wd}/scores/spots.jsonl"))}
    ver = {r["spot"]: r for r in map(json.loads, open(f"{wd}/scores/verdicts.jsonl"))}
    tab = Counter(); detail = []
    for sid, sp in spots.items():
        v = ver.get(sid)
        if not v:
            tab[(sp["type"], "no-verdict")] += 1; continue
        ch = v["choice"]  # "1", "2", "neither", "unclear"
        if ch in ("1", "2"):
            printed = ("derge" if (sp["order"] == "DA") == (ch == "1") else "alt")
        else:
            printed = ch
        tab[(sp["type"], printed)] += 1
        detail.append({"spot": sid, "type": sp["type"], "printed": printed})
    # variant places = printed is the non-Derge form; Yigdzin followed print if yig == alt there
    var = [d for d in detail if d["printed"] == "alt"]
    fol_print = sum(1 for d in var if spots[d["spot"]]["yig"] == spots[d["spot"]]["alt"])
    fol_derge = sum(1 for d in var if spots[d["spot"]]["yig"] == spots[d["spot"]]["derge"])
    summ = json.load(open(f"{wd}/scores/summary.json"))
    summ["variants"] = {"table": {f"{a}:{b}": n for (a, b), n in sorted(tab.items())}, "variant_places": len(var),
                        "yigdzin_wrote_printed": fol_print, "yigdzin_wrote_derge": fol_derge,
                        "share_derge": round(fol_derge / max(1, len(var)), 3), "wilson95_derge": wilson(fol_derge, len(var))}
    json.dump(summ, open(f"{wd}/scores/summary.json", "w"), indent=1)
    print(json.dumps(summ["variants"], indent=1))


if __name__ == "__main__":
    {"masked": cmd_masked, "spots": cmd_spots, "variants": cmd_variants}[sys.argv[1]](sys.argv[2])
