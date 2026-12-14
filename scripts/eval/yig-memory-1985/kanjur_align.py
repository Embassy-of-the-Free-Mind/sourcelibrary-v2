#!/usr/bin/env python3
# PRIOR ART: ~/sourcelibrary-ops/eval-tibetan/kanjur_align.py — this IS that file, copied unchanged below this header so the
# Derge scorer of the 2026-09-30 / 2026-10-01 Kangyur evals is in the repo beside the test that reuses it (v3 #1985).
"""Align OCR'd Tibetan page text against the Derge Kangyur etext (OpenPecha P000001).

Retrieval: syllable-shingle inverted index over etext pages (Pagination layer spans).
Scoring: Needleman-Wunsch on syllables within the best-retrieved window.

Outputs per page: retrieval score, alignment identity, matched volume/imgnum.
Controls built in: --control-noise (positive control: etext page + synthetic noise),
--control-shuffle (chance floor: score against deliberately wrong pages).

Usage:
  kanjur_align.py index --opf /root/derge-kangyur/P000001.opf --out /root/tibetan-eval/etext-index.pkl
  kanjur_align.py score --index etext-index.pkl --pages pages.jsonl --out scores.jsonl [--control-shuffle]
  kanjur_align.py control --index etext-index.pkl --noise 0.05 --n 50 --out control.jsonl

pages.jsonl rows: {"id": "...", "text": "<tibetan unicode>", "arm": "gemini|bdrc-woodblock|..."}
"""
import argparse, json, pickle, random, re, sys, unicodedata
from collections import defaultdict
from hashlib import blake2b
from pathlib import Path

import yaml


def shingle_key(sh: str) -> int:
    return int.from_bytes(blake2b(sh.encode("utf-8"), digest_size=8).digest(), "big")

TSHEG = "་"
# Tibetan punctuation / marks to strip when tokenizing to syllables
PUNCT_RE = re.compile(r"[༁-༊།-༗༚-༟༺-༽྾-࿏\s]+")

SHINGLE = 6          # syllables per shingle for retrieval
TOP_WINDOWS = 3      # candidate etext pages to align against
NW_MATCH, NW_MISMATCH, NW_GAP = 2, -1, -1


def syllables(text: str):
    """Normalize and split Tibetan text into syllables (tsheg-delimited)."""
    text = unicodedata.normalize("NFC", text)
    text = PUNCT_RE.sub(TSHEG, text)
    return [s for s in text.split(TSHEG) if s]


INDEX_STRIDE = 3  # index every 3rd shingle position (memory); query uses all positions


def build_index(opf_dir: Path, vols=None):
    """vols: optional set of volume names ('v001', ...) to restrict the index to."""
    base_dir = opf_dir / "base"
    layers_dir = opf_dir / "layers"
    pages = []  # (vol, imgnum, tsheg-joined normalized text)
    for base_file in sorted(base_dir.glob("v*.txt")):
        vol = base_file.stem
        if vols and vol not in vols:
            continue
        pag_file = layers_dir / vol / "Pagination.yml"
        if not pag_file.exists():
            continue
        text = base_file.read_text(encoding="utf-8")
        pag = yaml.safe_load(pag_file.read_text(encoding="utf-8"))
        anns = pag.get("annotations", {})
        for ann in anns.values():
            span = ann.get("span") or {}
            s, e = span.get("start"), span.get("end")
            if s is None or e is None or e <= s:
                continue
            syls = syllables(text[s:e])
            if len(syls) < SHINGLE:
                continue
            pages.append((vol, ann.get("imgnum"), TSHEG.join(syls)))
    print(f"indexed {len(pages)} etext pages", file=sys.stderr)
    inv = defaultdict(list)  # shingle hash -> [page_idx]
    for i, (_, _, joined) in enumerate(pages):
        syls = joined.split(TSHEG)
        seen = set()
        for j in range(0, len(syls) - SHINGLE + 1, INDEX_STRIDE):
            k = shingle_key(TSHEG.join(syls[j:j + SHINGLE]))
            if k not in seen:
                inv[k].append(i)
                seen.add(k)
    return {"pages": pages, "inv": dict(inv)}


def retrieve(index, syls, top=TOP_WINDOWS):
    votes = defaultdict(int)
    seen = set()
    for j in range(len(syls) - SHINGLE + 1):
        k = shingle_key(TSHEG.join(syls[j:j + SHINGLE]))
        if k in seen:
            continue
        seen.add(k)
        for pid in index["inv"].get(k, ()):
            votes[pid] += 1
    if not votes:
        return []
    n_shingles = max(1, len(seen))
    ranked = sorted(votes.items(), key=lambda kv: -kv[1])[:top]
    return [(pid, v / n_shingles) for pid, v in ranked]


def nw_identity(a, b):
    """Needleman-Wunsch on syllable lists; returns identity = matches / len(a)."""
    # banded would be faster; page-sized inputs (~200-600 syllables) are fine dense.
    n, m = len(a), len(b)
    if n == 0 or m == 0:
        return 0.0
    prev = [j * NW_GAP for j in range(m + 1)]
    back = [[0] * (m + 1) for _ in range(n + 1)]  # 0 diag, 1 up, 2 left
    for j in range(1, m + 1):
        back[0][j] = 2
    for i in range(1, n + 1):
        cur = [i * NW_GAP] + [0] * m
        back[i][0] = 1
        for j in range(1, m + 1):
            d = prev[j - 1] + (NW_MATCH if a[i - 1] == b[j - 1] else NW_MISMATCH)
            u = prev[j] + NW_GAP
            l = cur[j - 1] + NW_GAP
            best = max(d, u, l)
            cur[j] = best
            back[i][j] = 0 if best == d else (1 if best == u else 2)
        prev = cur
    matches = 0
    i, j = n, m
    while i > 0 and j > 0:
        if back[i][j] == 0:
            if a[i - 1] == b[j - 1]:
                matches += 1
            i, j = i - 1, j - 1
        elif back[i][j] == 1:
            i -= 1
        else:
            j -= 1
    return matches / n


def score_page(index, text, wrong_page=False, rng=None):
    syls = syllables(text)
    if len(syls) < SHINGLE:
        return {"n_syllables": len(syls), "error": "too short"}
    cands = retrieve(index, syls)
    if wrong_page:
        # chance floor: align against random unrelated pages instead of retrieved ones
        rng = rng or random.Random(42)
        cands = [(rng.randrange(len(index["pages"])), 0.0) for _ in range(TOP_WINDOWS)]
    best = {"identity": 0.0, "vol": None, "imgnum": None, "retrieval": 0.0}
    for pid, rscore in cands:
        vol, imgnum, joined = index["pages"][pid]
        esyls = joined.split(TSHEG)
        ident = nw_identity(syls, esyls)
        if ident > best["identity"]:
            best = {"identity": round(ident, 4), "vol": vol, "imgnum": imgnum,
                    "retrieval": round(rscore, 4)}
    best["n_syllables"] = len(syls)
    return best


def noisy_copy(syls, noise, rng):
    """Synthetic OCR noise: substitute/delete/insert `noise` fraction of syllables."""
    out = []
    for s in syls:
        r = rng.random()
        if r < noise / 3:
            continue                      # deletion
        elif r < 2 * noise / 3:
            out.append(s[::-1] or s)      # substitution (mangled syllable)
        else:
            out.append(s)
            if rng.random() < noise / 3:
                out.append(s)             # insertion (dupe)
    return out


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_idx = sub.add_parser("index")
    p_idx.add_argument("--opf", required=True)
    p_idx.add_argument("--out", required=True)
    p_idx.add_argument("--vols", help="comma-separated volume names, e.g. v001,v006")
    p_sc = sub.add_parser("score")
    p_sc.add_argument("--index", required=True)
    p_sc.add_argument("--pages", required=True)
    p_sc.add_argument("--out", required=True)
    p_sc.add_argument("--control-shuffle", action="store_true",
                      help="chance floor: score against wrong pages")
    p_ct = sub.add_parser("control")
    p_ct.add_argument("--index", required=True)
    p_ct.add_argument("--noise", type=float, default=0.05)
    p_ct.add_argument("--n", type=int, default=50)
    p_ct.add_argument("--out", required=True)
    args = ap.parse_args()

    if args.cmd == "index":
        vols = set(args.vols.split(",")) if args.vols else None
        idx = build_index(Path(args.opf), vols=vols)
        with open(args.out, "wb") as f:
            pickle.dump(idx, f)
        return

    with open(args.index, "rb") as f:
        index = pickle.load(f)

    if args.cmd == "score":
        rng = random.Random(1)
        with open(args.pages) as fin, open(args.out, "w") as fout:
            for line in fin:
                row = json.loads(line)
                res = score_page(index, row.get("text", ""),
                                 wrong_page=args.control_shuffle, rng=rng)
                res.update({k: row[k] for k in ("id", "arm") if k in row})
                fout.write(json.dumps(res, ensure_ascii=False) + "\n")
        return

    if args.cmd == "control":
        # positive control: take real etext pages, add synthetic noise, run the full
        # retrieval+alignment path — proves the instrument CAN score high.
        rng = random.Random(7)
        picks = rng.sample(range(len(index["pages"])), min(args.n, len(index["pages"])))
        with open(args.out, "w") as fout:
            for pid in picks:
                vol, imgnum, joined = index["pages"][pid]
                noisy = noisy_copy(joined.split(TSHEG), args.noise, rng)
                res = score_page(index, TSHEG.join(noisy))
                res.update({"id": f"control:{vol}:{imgnum}", "arm": f"noise{args.noise}",
                            "true_vol": vol, "true_imgnum": imgnum,
                            "hit": res.get("vol") == vol and res.get("imgnum") == imgnum})
                fout.write(json.dumps(res, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
