"""Which captions need the second recognition pass? Uses the output of bench/recognizers.mjs.
usage: python bench/gate.py stream.json refined.json reference.json [tune_seconds]
Thresholds are chosen on the first part of the recording and only checked on the rest."""
import json, math, random, sys
from whisper_normalizer.english import EnglishTextNormalizer
_n = EnglishTextNormalizer()
norm = lambda t: [w for w in _n(t).split() if w not in ("ah", "eh")]
def lev(a, b):
    p = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        c = [i]
        for j, y in enumerate(b, 1): c.append(min(p[j] + 1, c[-1] + 1, p[j - 1] + (x != y)))
        p = c
    return p[-1]
S, Q, R = (json.load(open(f, encoding="utf8")) for f in sys.argv[1:4])
split = float(sys.argv[4]) if len(sys.argv) > 4 else 900
rows = []
for s, q, r in zip(S, Q, R):
    ref = norm(r["en"]); tok = [(t, p) for t, p, *_ in s["tok"]]
    # Words: a token that starts with a space opens a new one. Punctuation carries its own doubt and is left out.
    words = []
    for t, p in tok:
        if not any(c.isalnum() for c in t): continue
        if t.startswith(" ") or not words: words.append(p)
        else: words[-1] = min(words[-1], p)
    words = words or [0]
    rows.append(dict(t=r["t0"], dur=r["t1"] - r["t0"], n=len(ref), es=lev(ref, norm(s["text"])), eq=lev(ref, norm(q["text"])),
        lo=min(words), mean=sum(math.log(max(p, 1e-3)) for p in words) / len(words), frac=sum(p < .6 for p in words) / len(words),
        cnt=sum(p < .6 for p in words), sumd=sum(1 - p for p in words)))
wer = lambda rs, k: 100 * sum(r[k] for r in rs) / sum(r["n"] for r in rs)
tune = [r for r in rows if r["t"] < split]; test = [r for r in rows if r["t"] >= split]
if not tune: tune = test
for name, part in (("tune", tune), ("test", test)):
    print(f"{name}: {len(part)} captions, stream {wer(part,'es'):.2f} %, refined {wer(part,'eq'):.2f} %, best of both {100*sum(min(r['es'],r['eq']) for r in part)/sum(r['n'] for r in part):.2f} %, refinement helps {sum(r['eq']<r['es'] for r in part)}, hurts {sum(r['eq']>r['es'] for r in part)}")
def at(part, key, thr):
    g = [key(r) >= thr for r in part]
    audio = sum(r["dur"] for r, x in zip(part, g) if x) / sum(r["dur"] for r in part)
    return audio, 100 * sum(r["eq"] if x else r["es"] for r, x in zip(part, g)) / sum(r["n"] for r in part)
keys = {"doubtful words": lambda r: r["sumd"], "worst word": lambda r: -r["lo"], "mean": lambda r: -r["mean"], "share <0.6": lambda r: r["frac"], "count <0.6": lambda r: r["cnt"], "length": lambda r: r["dur"]}
for name, key in keys.items():
    vals = sorted({key(r) for r in tune}, reverse=True); line = []
    for share in (.3, .5, .7, .85):
        thr = min(vals, key=lambda v: abs(at(tune, key, v)[0] - share)); a, b = at(tune, key, thr), at(test, key, thr)
        line.append(f"{a[0]*100:3.0f}%:{a[1]:.2f} | {b[0]*100:3.0f}%:{b[1]:.2f} (>= {thr:.2f})")
    print(f"{name:15}", "   ".join(line))
