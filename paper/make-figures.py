#!/usr/bin/env python3
"""Draws the figures of paper/testing-an-ocr-judge.md from the committed per-item results.

Usage: python3 paper/make-figures.py

Reads (nothing else, no network, no database):
  scripts/eval/judge-calibration-7263/results/rows.jsonl      human-transcription study (Test 3)
  scripts/eval/judge-cal-7866bar-7263/results/truth.jsonl     typed-reference study (Test 4)
  scripts/eval/judge-cal-7866bar-7263/results/verdicts.jsonl
  scripts/eval/judge-nearglyph-624/results/rows.jsonl          far and look-alike plants (Section 8)
  scripts/eval/judge-ladder-670/results/score.json             a real misread alone (Section 8)
  scripts/eval/judge-misses-by-kind-623/results/score.json     the model's own page, re-scored
Writes paper/figures/fig1-bad-pages-caught.{svg,png}, fig2-accepted-by-error.{svg,png},
fig3-ladder.{svg,png} and paper/figures/fig-data.json (every count the figures show).

A results file missing from the checkout is read from git, from origin/main and then from
$PAPER_RESULTS_REF if set (a paper branch need not carry every experiment's results).

The counts are checked against the figures the experiment records state, so the script
stops if the committed results and the records ever disagree.
"""
import json
import math
import os
import subprocess

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
OUT = os.path.join(HERE, "figures")
EVAL = os.path.join(REPO, "scripts", "eval")

PLANTED = "#2f6fb5"  # blue: errors we planted
REAL = "#c2571a"  # orange: errors models made
INK = "#1f1f1f"
MUTED = "#6b6b6b"
GRID = "#e4e4e0"

plt.rcParams.update({
    "font.family": "DejaVu Sans",
    "font.size": 9,
    "svg.fonttype": "path",
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.edgecolor": MUTED,
    "axes.labelcolor": INK,
    "xtick.color": INK,
    "ytick.color": MUTED,
})


def jsonl(path):
    with open(path, encoding="utf8") as f:
        return [json.loads(line) for line in f if line.strip()]


def committed(*parts):
    """Text of a committed results file: the checkout first, then origin/main, then $PAPER_RESULTS_REF."""
    path = os.path.join(EVAL, *parts)
    if os.path.exists(path):
        with open(path, encoding="utf8") as f:
            return f.read()
    rel = os.path.relpath(path, REPO)
    for ref in ("origin/main", os.environ.get("PAPER_RESULTS_REF")):
        if not ref:
            continue
        try:
            return subprocess.run(["git", "-C", REPO, "show", f"{ref}:{rel}"], check=True, capture_output=True, text=True).stdout
        except subprocess.CalledProcessError:
            pass
    raise SystemExit(f"{rel} is not in the checkout, origin/main or $PAPER_RESULTS_REF")


def wilson(k, n, z=1.96):
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))


def must(cond, what):
    if not cond:
        raise SystemExit(f"committed results no longer match the record: {what}")


# ---- Test 3: human transcriptions (order-free character error, as the record uses) ----
rows = jsonl(os.path.join(EVAL, "judge-calibration-7263", "results", "rows.jsonl"))
BANDS = [("under 1%", 0, 0.01), ("1 to 3%", 0.01, 0.03), ("3 to 10%", 0.03, 0.10), ("10% or more", 0.10, 9)]


def band(cer):
    for i, (_, lo, hi) in enumerate(BANDS):
        if (cer <= hi) if i == 0 else (lo < cer <= hi):
            return i
    raise ValueError(cer)


def by_band(kinds):
    out = [[0, 0] for _ in BANDS]
    for r in rows:
        if r["kind"] in kinds and not r.get("repeat_of"):
            b = band(r["cer_lines"])
            out[b][1] += 1
            out[b][0] += 1 if r["j"] else 0
    return out


planted = by_band(("plant", "gold"))  # the human transcription, untouched or with planted errors
reads = by_band(("read",))  # a model's own read of the page image

reads_bad = [sum(x[0] for x in reads[1:]), sum(x[1] for x in reads[1:])]
planted_bad = [sum(x[0] for x in planted[1:]), sum(x[1] for x in planted[1:])]
must(reads_bad == [43, 73], f"reads over 1% accepted {reads_bad}, record says 43 of 73")
must(reads[1] == [16, 18] and reads[2] == [18, 28] and reads[3] == [9, 27], f"reads by band {reads}")
must(planted_bad[0] == 0, f"planted over 1% accepted {planted_bad}")
must(planted[0] == [77, 119], f"planted under 1% {planted[0]}")

# ---- Test 4: typed references of our own pages ----
truth = {t["uid"]: t for t in jsonl(os.path.join(EVAL, "judge-cal-7866bar-7263", "results", "truth.jsonl"))}
items = {v["uid"]: v for v in jsonl(os.path.join(EVAL, "judge-cal-7866bar-7263", "results", "verdicts.jsonl")) if v["set"] == "item"}
own = {}
for stratum in ("print", "manuscript"):
    bad = [u for u, t in truth.items() if t["stratum"] == stratum and t["bad@0.01"]]
    own[stratum] = [sum(1 for u in bad if items[u]["judge_bad"]), len(bad)]
must(own["print"] == [8, 19] and own["manuscript"] == [14, 31], f"typed-reference study {own}")

caught = [
    # label, caught, n, colour
    ("Planted: one error in an accepted page\n(Test 1)", 143, 144, PLANTED),
    ("Planted: human transcription with\nmore than 1% error added (Test 3)", planted_bad[1] - planted_bad[0], planted_bad[1], PLANTED),
    ("Real: model reads more than 1% off\nthe human transcription (Test 3)", reads_bad[1] - reads_bad[0], reads_bad[1], REAL),
    ("Real: our print pages more than 1% off\na typed reference (Test 4)", own["print"][0], own["print"][1], REAL),
    ("Real: our Chinese manuscript pages\nmore than 1% off (Test 4)", own["manuscript"][0], own["manuscript"][1], REAL),
]

os.makedirs(OUT, exist_ok=True)

# ---- Figure 1: share of bad pages the judge catches ----
fig, ax = plt.subplots(figsize=(6.6, 3.1))
ys = list(range(len(caught)))[::-1]
for y, (label, k, n, colour) in zip(ys, caught):
    p = k / n
    lo, hi = wilson(k, n)
    ax.barh(y, p, height=0.56, color=colour, edgecolor="white", linewidth=1.2, hatch=None if colour == PLANTED else "///")
    ax.plot([lo, hi], [y, y], color=INK, linewidth=1.1, solid_capstyle="butt")
    ax.text(min(hi, 1.0) + 0.02, y, f"{round(p * 100)}%  ({k} of {n})", va="center", ha="left", color=INK, fontsize=9)
ax.set_yticks(ys)
ax.set_yticklabels([c[0] for c in caught], fontsize=8.2, color=INK)
ax.set_xlim(0, 1.42)
ax.spines["bottom"].set_bounds(0, 1)
ax.set_xticks([0, 0.25, 0.5, 0.75, 1.0])
ax.set_xticklabels(["0", "25%", "50%", "75%", "100%"])
ax.set_xlabel("Share of bad pages the judge caught (line: 95% interval)", fontsize=8.5)
ax.xaxis.grid(True, color=GRID, linewidth=0.8)
ax.set_axisbelow(True)
ax.spines["left"].set_visible(False)
ax.tick_params(axis="y", length=0)
fig.tight_layout()
for ext in ("svg", "png"):
    fig.savefig(os.path.join(OUT, f"fig1-bad-pages-caught.{ext}"), dpi=300)
plt.close(fig)

# ---- Figure 2: accepted, by how wrong the text is ----
fig, ax = plt.subplots(figsize=(6.6, 3.2))
w = 0.38
for i, (name, _, _) in enumerate(BANDS):
    for series, off, colour, hatch in ((planted, -w / 2, PLANTED, None), (reads, w / 2, REAL, "///")):
        k, n = series[i]
        x = i + off
        if n == 0:
            ax.text(x, 0.02, "none\ntested", ha="center", va="bottom", color=MUTED, fontsize=7.5)
            continue
        p = k / n
        ax.bar(x, p, width=w - 0.03, color=colour, edgecolor="white", linewidth=1.2, hatch=hatch)
        ax.text(x, p + 0.025, f"{k}/{n}", ha="center", va="bottom", color=INK, fontsize=8.5)
ax.set_xticks(range(len(BANDS)))
ax.set_xticklabels([b[0] for b in BANDS])
ax.set_xlabel("Character error of the text against the human transcription", fontsize=8.5)
ax.set_ylim(0, 1.16)
ax.set_yticks([0, 0.25, 0.5, 0.75, 1.0])
ax.set_yticklabels(["0", "25%", "50%", "75%", "100%"])
ax.set_ylabel("Share the judge accepted", fontsize=8.5)
ax.yaxis.grid(True, color=GRID, linewidth=0.8)
ax.set_axisbelow(True)
handles = [
    plt.Rectangle((0, 0), 1, 1, facecolor=PLANTED, edgecolor="white"),
    plt.Rectangle((0, 0), 1, 1, facecolor=REAL, edgecolor="white", hatch="///"),
]
ax.legend(handles, ["Planted errors (human transcription, altered)", "Real errors (a model's own read of the page)"],
          loc="upper right", frameon=False, fontsize=8.2, bbox_to_anchor=(1.0, 1.02))
fig.tight_layout()
for ext in ("svg", "png"):
    fig.savefig(os.path.join(OUT, f"fig2-accepted-by-error.{ext}"), dpi=300)
plt.close(fig)

# ---- Figure 3: the ladder, Opus judge, print ----
# Rungs 1-2: #624, pages whose untouched human transcription Opus re-accepted.
ng = [json.loads(line) for line in committed("judge-nearglyph-624", "results", "rows.jsonl").splitlines() if line.strip()]
ng_clean = {r["page"] for r in ng if r["judge"] == "opus" and r["kind"] == "clean" and r["accepted"]}
ng_rate = {}
for kind in ("far", "near"):
    s = [r for r in ng if r["judge"] == "opus" and r["kind"] == kind and r["page"] in ng_clean]
    ng_rate[kind] = [sum(1 for r in s if r["caught"]), len(s)]
must(ng_rate["far"] == [62, 62] and ng_rate["near"] == [61, 61], f"near-glyph test {ng_rate}")
# Rung 3: #670 primary, print strata, clean-accepted frame.
lad = json.loads(committed("judge-ladder-670", "results", "score.json"))["primary"]
alone = [lad["T"]["k"], lad["T"]["n"]]
must(alone == [16, 21] and lad["reading"] == "undecided", f"real misread alone {alone} {lad['reading']}")
must([lad["F"]["k"], lad["F"]["n"], lad["N"]["k"], lad["N"]["n"]] == ng_rate["far"] + ng_rate["near"], "670 and 624 disagree on F and N")
# Rung 4: #623 re-scored catch on the model's own pages, CHURRO print plus typed print.
rs = json.loads(committed("judge-misses-by-kind-623", "results", "score.json"))["catch_rescored"]["opus"]
own_page = [0, 0]
for stratum in ("churro-print", "typed-print"):
    k, n = (int(x) for x in rs[stratum]["rescored"].split("/"))
    own_page[0] += k
    own_page[1] += n
must(own_page == [10, 18], f"own page re-scored {own_page}")

ladder = [
    ("Planted word, far from\nthe printed word", ng_rate["far"][0], ng_rate["far"][1], PLANTED),
    ("Planted word, one or two letters\nfrom the printed word", ng_rate["near"][0], ng_rate["near"][1], PLANTED),
    ("Real misread, put back alone\ninto clean text, items caught", alone[0], alone[1], REAL),
    ("The model's own bad print page,\npages caught (references cleaned)", own_page[0], own_page[1], REAL),
]
fig, ax = plt.subplots(figsize=(6.6, 2.6))
ys = list(range(len(ladder)))[::-1]
for y, (label, k, n, colour) in zip(ys, ladder):
    p = k / n
    lo, hi = wilson(k, n)
    ax.barh(y, p, height=0.56, color=colour, edgecolor="white", linewidth=1.2, hatch=None if colour == PLANTED else "///")
    ax.plot([lo, hi], [y, y], color=INK, linewidth=1.1, solid_capstyle="butt")
    ax.text(0.02, y, f"{k} of {n}", va="center", ha="left", color="white", fontsize=9, fontweight="bold",
            bbox=dict(boxstyle="square,pad=0.2", facecolor=colour, edgecolor="none"))
    ax.text(min(hi, 1.0) + 0.02, y, f"{round(p * 100)}%", va="center", ha="left", color=INK, fontsize=9)
ax.set_yticks(ys)
ax.set_yticklabels([c[0] for c in ladder], fontsize=8.2, color=INK)
ax.set_xlim(0, 1.2)
ax.spines["bottom"].set_bounds(0, 1)
ax.set_xticks([0, 0.25, 0.5, 0.75, 1.0])
ax.set_xticklabels(["0", "25%", "50%", "75%", "100%"])
ax.set_xlabel("Share caught by the Opus judge, print pages (line: 95% interval)", fontsize=8.5)
ax.xaxis.grid(True, color=GRID, linewidth=0.8)
ax.set_axisbelow(True)
ax.spines["left"].set_visible(False)
ax.tick_params(axis="y", length=0)
fig.tight_layout()
for ext in ("svg", "png"):
    fig.savefig(os.path.join(OUT, f"fig3-ladder.{ext}"), dpi=300)
plt.close(fig)

data = {
    "note": "Counts drawn in the figures. Written by paper/make-figures.py from the committed per-item results.",
    "fig1_bad_pages_caught": [
        {"label": c[0].replace("\n", " "), "caught": c[1], "n": c[2], "share": round(c[1] / c[2], 3),
         "interval95": [round(v, 2) for v in wilson(c[1], c[2])]} for c in caught
    ],
    "fig2_accepted_by_error": [
        {"band": BANDS[i][0], "planted_accepted": planted[i][0], "planted_n": planted[i][1],
         "real_accepted": reads[i][0], "real_n": reads[i][1]} for i in range(len(BANDS))
    ],
    "fig3_ladder": [
        {"rung": c[0].replace("\n", " "), "caught": c[1], "n": c[2], "share": round(c[1] / c[2], 3),
         "interval95": [round(v, 2) for v in wilson(c[1], c[2])]} for c in ladder
    ],
}
with open(os.path.join(OUT, "fig-data.json"), "w", encoding="utf8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
print(json.dumps(data["fig1_bad_pages_caught"], indent=1))
print(json.dumps(data["fig2_accepted_by_error"], indent=1))
print(json.dumps(data["fig3_ladder"], indent=1))
