"""Scores a bench/run.mjs result against data/long.json (sentence times + references).
WER for the live and the final transcript, BLEU/chrF for translation, latency, and live-caption flicker.
usage: python bench/score.py result.json reference.json"""
import json, sys
import jiwer, sacrebleu
from whisper_normalizer.english import EnglishTextNormalizer
_n = EnglishTextNormalizer()
norm = lambda t: " ".join(w for w in _n(t).split() if w not in ("ah", "eh"))
d = json.load(open(sys.argv[1], encoding="utf8")); ref = json.load(open(sys.argv[2], encoding="utf8"))
speed = float(d["args"]["speed"])
draft, final, firstsrc, live = {}, {}, {}, {}
erased = shown = 0; prev = (None, "")
for x in d["events"]:
    e, at = x["e"], x["at"]
    if e["type"] == "segment":
        s = e["segment"]; draft.setdefault(s["id"], (at, s))
        # Speaker labels arrive later and do not change when the text was final.
        final[s["id"]] = (final[s["id"]][0] if final.get(s["id"], (0, {}))[1].get("done") else at, s)
    elif e["type"] == "live" and e["caption"]:
        c = e["caption"]; t = c["tgtStable"] + c["tgtTentative"]
        firstsrc.setdefault(c["id"], at)
        if t: live.setdefault(c["id"], at)
        if prev[0] == c["id"]:
            k = 0
            while k < min(len(t), len(prev[1])) and t[k] == prev[1][k]: k += 1
            erased += len(prev[1]) - k; shown += max(0, len(t) - k)
        else: shown += len(t)
        prev = (c["id"], t)
segs = [final[i][1] for i in sorted(final)]
end = max(s["t1"] for s in segs) / 1000
r = [m for m in ref if m["t1"] <= end + 1.0]
R = " ".join(norm(m["en"]) for m in r)
def w(f):
    # The run stops mid-sentence, so words after the last reference sentence are not errors.
    o = jiwer.process_words(R, " ".join(norm(f(i)) for i in sorted(final)))
    a = o.alignments[0]; tail = a[-1].hyp_end_idx - a[-1].hyp_start_idx if a[-1].type == "insert" else 0
    return 100 * (o.substitutions + o.deletions + o.insertions - tail) / len(R.split())
print(f"audio {end:.0f}s  captions {len(segs)}  unfinished {sum(not s['done'] for s in segs)}")
print(f"WER   live {w(lambda i: draft[i][1]['src']):.2f}%   final {w(lambda i: final[i][1]['src']):.2f}%")
H = "".join(s["tgt"] for s in segs); Z = "".join(m["zh"] for m in r)
print(f"MT    BLEU {sacrebleu.corpus_bleu([H], [[Z]], tokenize='zh').score:.1f}  chrF {sacrebleu.corpus_chrf([H], [[Z]]).score:.1f}")
def pct(v):
    v = sorted(v); return f"p50 {v[len(v)//2]:.0f}  p95 {v[int(len(v)*.95)]:.0f}" if v else "-"
if speed == 1:
    # Word latency: true end of each reference sentence -> its last word on screen.
    import difflib
    hist, done_words = [], {}
    for x in d["events"]:
        e = x["e"]
        if e["type"] == "segment" and e["segment"]["id"] not in done_words:
            done_words[e["segment"]["id"]] = norm(e["segment"]["src"]).split()
        elif e["type"] == "live" and e["caption"]:
            ws = [w for i in sorted(done_words) if i < e["caption"]["id"] for w in done_words[i]] + norm(e["caption"]["src"]).split()
            hist.append((x["at"], len(ws)))
    hyp = [w for i in sorted(done_words) for w in done_words[i]]
    rw, ends = [], []
    for m in r:
        rw += norm(m["en"]).split(); ends.append((len(rw) - 1, m["t1"] * 1000))
    where = {b.a + k: b.b + k for b in difflib.SequenceMatcher(None, rw, hyp, autojunk=False).get_matching_blocks() for k in range(b.size)}
    lat = [next((at for at, n in hist if n > where[i]), None) for i, _ in ends if i in where]
    lat = [a - t for a, t in zip(lat, [t for i, t in ends if i in where]) if a]
    print("word spoken -> on screen    ms", pct(lat), f"(n={len(lat)})")
    print("speech -> first live words  ms", pct([firstsrc[i] - final[i][1]["t0"] for i in final if i in firstsrc]))
    print("speech -> first live transl ms", pct([live[i] - final[i][1]["t0"] for i in final if i in live]))
    print("sentence end -> final       ms", pct([final[i][0] - final[i][1]["t1"] for i in final]))
print("cut -> final                ms", pct([final[i][0] - draft[i][0] for i in final]))
print(f"live translation flicker    {erased / max(1, shown):.3f} chars erased per char shown")
print("caption length s", pct([(s["t1"] - s["t0"]) / 1000 for s in segs]))
if "-v" in sys.argv:
    for i in sorted(final):
        print(i, f"{final[i][1]['t0']/1000:.1f}-{final[i][1]['t1']/1000:.1f}", "\n  S", draft[i][1]["src"], "\n  R", final[i][1]["src"], "\n  T", final[i][1]["tgt"])
