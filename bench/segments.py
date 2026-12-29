"""Scores the caption ends found by bench/segments.ts against a punctuated reference with times.
usage: python bench/segments.py cuts.json reference.json"""
import json, sys, difflib
from boundaries import compare, show, words
d = json.load(open(sys.argv[1], encoding="utf8")); lo = d["from"] / 1000; cuts = d["cuts"]
hi = max(c["at"] for c in cuts) / 1000
ref = [r for r in json.load(open(sys.argv[2], encoding="utf8")) if r["t0"] >= lo and r["t1"] <= hi]
key = "src" if "src" in ref[0] else "en"
print("boundaries  ", show(compare([c["text"] for c in cuts], [r[key] for r in ref])))
pct = lambda v: (lambda s: f"p50 {s[len(s)//2]:.0f}  p90 {s[int(len(s)*.9)]:.0f}  p95 {s[int(len(s)*.95)]:.0f}")(sorted(v)) if v else "-"
# Delay from the end of a sentence to the decision, for reference sentences that are followed by a caption end.
rw, ends = [], []
for r in ref: rw += [w for w, _ in words(r[key])]; ends.append((len(rw) - 1, r["t1"] * 1000, r[key].rstrip()[-1:] in ".?!。？！"))
hw, owner = [], []
for i, c in enumerate(cuts):
    w = [x for x, _ in words(c["text"])]; hw += w; owner += [i] * len(w)
at = {b.a + k: b.b + k for b in difflib.SequenceMatcher(None, rw, hw, autojunk=False).get_matching_blocks() for k in range(b.size)}
direct, every, by = [], [], {}
for i, t, full in ends:
    if not full or i not in at: continue
    k = at[i]; c = cuts[owner[k]]; every.append(c["at"] - t)
    if k + 1 == len(hw) or owner[k + 1] != owner[k]: direct.append(c["at"] - t); by.setdefault(c["reason"], []).append(c["at"] - t)
print("sentence end -> decision, ms, sentences cut there", pct(direct), "| all sentences", pct(every), f"(n={len(every)})")
print("  by reason ", "; ".join(f"{k} {len(v)}: {pct(v)}" for k, v in sorted(by.items())))
L = sorted((c["end"] - p) / 1000 for p, c in zip([d["from"]] + [c["end"] for c in cuts], cuts))
print(f"caption length s p50 {L[len(L)//2]:.1f}  p95 {L[int(len(L)*.95)]:.1f}   reasons", {k: sum(c['reason'] == k for c in cuts) for k in sorted({c['reason'] for c in cuts})})
if "-v" in sys.argv:
    for c in cuts: print(f"{c['end']/1000:8.2f} +{c['at']-c['end']:5.0f} {c['reason']:8} {c['text']}")
