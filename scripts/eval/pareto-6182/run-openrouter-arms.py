#!/usr/bin/env python3
# PRIOR ART: scripts/eval/pareto-6182/run-arms.mjs (the Gemini arms of #6182: Batch API, the unit's prebuilt prompt) and
# scripts/eval/agentic-qa-6182/build-arms.py (an OpenRouter caller). Neither fits: run-arms.mjs speaks the Gemini
# API only; this sends the SAME unit prompt (units.jsonl) one page a call through OpenRouter with the endpoint pinned
# and no fallback, and writes rows in the arm-file shape score/build-xl-packet read ({uid, arm, model, text, ...}).
"""
run-openrouter-arms.py — #1951. Eval only: rows go to $OUT (a jsonl under $JOB_SCRATCH), never to a page.

  python3 run-openrouter-arms.py --arm Q35 --model qwen/qwen4-35b-a3b --tag alibaba --out arms/Q35.jsonl \
      [--langs Latin,Greek] [--uids-file f] [--limit N] [--probe-langs Latin,Hebrew,Chinese] [--cap-usd 4.5] [-j 6]

Request: the unit's prompt verbatim as the one user message (sha256 recorded), max_tokens = clamp(2 x unit max_out),
reasoning disabled, the maker's published sampling default (OpenRouter's default_parameters for the model),
provider.order = [tag], allow_fallbacks = false. A call fails if the reply is empty, cut at the limit or ends with a finish_reason other than stop, or the
response's `provider` is not the pinned one; it is retried once, then written as a failed row (never scored).
Rows already OK in --out are skipped, so a probe's rows count toward the run.
"""
import argparse, hashlib, json, os, re, sys, threading, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

W = "/root/pareto-6182"
SAMPLING = {"Q": {"temperature": 1.0, "top_p": 0.95, "top_k": 20}, "G": {"temperature": 1.0, "top_p": 0.95, "top_k": 64}}
ap = argparse.ArgumentParser()
ap.add_argument("--arm", required=True); ap.add_argument("--model", required=True); ap.add_argument("--tag", required=True)
ap.add_argument("--out", required=True); ap.add_argument("--langs"); ap.add_argument("--uids-file"); ap.add_argument("--limit", type=int)
ap.add_argument("--probe-langs"); ap.add_argument("--cap-usd", type=float, default=4.5); ap.add_argument("-j", type=int, default=6)
ap.add_argument("--ledger", required=True); ap.add_argument("--max-cap", type=int, default=16000)
a = ap.parse_args()
KEY = os.environ["OPENROUTER_API_KEY"]
samp = SAMPLING["Q" if a.arm.startswith("Q") else "G"]
read = lambda p: [json.loads(l) for l in open(p) if l.strip()]
units = {u["uid"]: u for u in read(f"{W}/units.jsonl") if u["set"] == "xl"}
recs = {r["id"]: r for r in read(f"{W}/xl/records.jsonl") if r.get("reference_text")}
uids = [u for u in units if u in recs]  # the pages with a reference (365)
if a.langs: uids = [u for u in uids if recs[u]["lang"] in a.langs.split(",")]
if a.uids_file: s = set(json.load(open(a.uids_file))); uids = [u for u in uids if u in s]
if a.probe_langs:  # one page per named language, the shortest source, in the order given
    uids = [min((u for u in uids if recs[u]["lang"] == L), key=lambda u: units[u]["src_chars"]) for L in a.probe_langs.split(",")]
if a.limit: uids = uids[: a.limit]
done = {r["uid"] for r in (read(a.out) if os.path.exists(a.out) else []) if r.get("ok")}
todo = [u for u in uids if u not in done]
lock = threading.Lock(); spent = [sum(json.loads(l)["usd"] for l in open(a.ledger) if l.strip()) if os.path.exists(a.ledger) else 0.0]


def call(prompt, max_tokens):
    body = {"model": a.model, "messages": [{"role": "user", "content": prompt}], "max_tokens": max_tokens, **samp,
            "reasoning": {"enabled": False}, "usage": {"include": True},
            "provider": {"order": [a.tag], "allow_fallbacks": False, "require_parameters": False}}
    req = urllib.request.Request("https://openrouter.ai/api/v1/chat/completions", json.dumps(body).encode(),
                                 {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=300) as r: return json.load(r)
    except urllib.error.HTTPError as e: return {"error": {"code": e.code, "message": e.read().decode()[:400]}}
    except Exception as e: return {"error": {"code": 0, "message": repr(e)[:300]}}


def one(uid):
    u = units[uid]; assert recs[uid]["ocr_text"] in u["prompt"]
    mt = min(max(2 * u["max_out"], 8192), a.max_cap)
    row = {"uid": uid, "arm": a.arm, "model": a.model, "tag": a.tag, "lang": recs[uid]["lang"], "prompt_sha256": hashlib.sha256(u["prompt"].encode()).hexdigest()[:16],
           "max_tokens": mt, "sampling": samp, "date": time.strftime("%Y-%m-%d", time.gmtime()), "attempts": []}
    for attempt in (1, 2):
        with lock:
            if spent[0] >= a.cap_usd: row.update(ok=False, why="cap"); return row
        t0 = time.time(); d = call(u["prompt"], mt); secs = round(time.time() - t0, 1)
        us = d.get("usage") or {}; cost = us.get("cost") or 0.0
        with lock:
            spent[0] += cost
            open(a.ledger, "a").write(json.dumps({"arm": a.arm, "uid": uid, "usd": cost, "at": time.strftime("%FT%TZ", time.gmtime())}) + "\n")
        ch = (d.get("choices") or [{}])[0]; msg = ch.get("message") or {}
        text = re.sub(r"^\s*<think>.*?</think>\s*", "", msg.get("content") or "", flags=re.S).strip()
        fin = ch.get("finish_reason"); prov = d.get("provider")
        rt = (us.get("completion_tokens_details") or {}).get("reasoning_tokens", 0) or 0
        why = None
        if d.get("error"): why = f"error {d['error'].get('code')}: {str(d['error'].get('message'))[:200]}"
        elif not text: why = "empty"
        elif fin == "length": why = "cut at token limit"
        elif fin not in ("stop", "end_turn"): why = f"finish_reason {fin} (reply cut by the provider)"
        elif prov and a.tag.split("/")[0].lower() not in prov.lower().replace(" ", ""): why = f"served by {prov}, not {a.tag}"
        row["attempts"].append({"why": why, "finish": fin, "provider": prov, "in": us.get("prompt_tokens"), "out": us.get("completion_tokens"), "reasoning": rt,
                                "usd": cost, "secs": secs, "id": d.get("id")})
        if not why:
            row.update(ok=True, text=text, provider=prov, finish=fin, **{"in": us.get("prompt_tokens"), "out": us.get("completion_tokens"), "reasoning": rt, "usd": cost, "secs": secs})
            return row
    row.update(ok=False, why=why); return row


print(f"{a.arm}: {len(todo)} to do of {len(uids)}; spent so far on ledger ${spent[0]:.4f}", flush=True)
with ThreadPoolExecutor(a.j) as ex:
    for i, row in enumerate(ex.map(one, todo)):
        with lock: open(a.out, "a").write(json.dumps(row, ensure_ascii=False) + "\n")
        if i % 20 == 0 or not row.get("ok"): print(i, row["uid"], row.get("ok"), row.get("why", ""), f"${spent[0]:.4f}", flush=True)
print("DONE", a.arm, f"ledger ${spent[0]:.4f}", flush=True)
