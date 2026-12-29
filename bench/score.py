"""Scores a bench/run.mjs result against data/long.json (sentence times + references).
WER for the live and the final transcript, BLEU/chrF for translation, latency, and live-caption flicker.
usage: python bench/score.py result.json reference.json"""
import json, sys
import jiwer, sacrebleu
from whisper_normalizer.english import EnglishTextNormalizer
_n = EnglishTextNormalizer()
d = json.load(open(sys.argv[1], encoding="utf8")); ref = json.load(open(sys.argv[2], encoding="utf8"))
ZH = d["args"].get("src") == "zh"
import re
# Chinese is compared character by character, so its error rate is a character error rate.
norm = (lambda t: " ".join(re.findall(r"[\u3400-\u9fff]|[a-z]+|\d", t.lower()))) if ZH else (lambda t: " ".join(w for w in _n(t).split() if w not in ("ah", "eh")))
# References name their columns by language (en, zh) or by role (src, tgt).
SRC, TGT = ("src", "tgt") if "src" in ref[0] else ("en", "zh")
speed = float(d["args"]["speed"])
draft, final, firstsrc, live = {}, {}, {}, {}
erased = shown = 0; prev = (None, "")
for x in d["events"]:
    e, at = x["e"], x["at"]
    if e["type"] == "segment":
        s = e["segment"]; draft.setdefault(s["id"], (at, s))
        # Speaker labels arrive later and do not affect the time at which the text became final.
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
R = " ".join(norm(m[SRC]) for m in r)
def w(f):
    # The run stops mid-sentence, so words after the last reference sentence are not errors.
    o = jiwer.process_words(R, " ".join(norm(f(i)) for i in sorted(final)))
    a = o.alignments[0]; tail = a[-1].hyp_end_idx - a[-1].hyp_start_idx if a[-1].type == "insert" else 0
    return 100 * (o.substitutions + o.deletions + o.insertions - tail) / len(R.split())
print(f"audio {end:.0f}s  captions {len(segs)}  unfinished {sum(not s['done'] for s in segs)}")
print(f"{"CER" if ZH else "WER"}   live {w(lambda i: draft[i][1]['src']):.2f}%   final {w(lambda i: final[i][1]['src']):.2f}%")
gap = " " if ZH else ""
H = gap.join(s["tgt"] for s in segs); Z = gap.join(m[TGT] for m in r)
print(f"MT    BLEU {sacrebleu.corpus_bleu([H], [[Z]], tokenize='13a' if ZH else 'zh').score:.1f}  chrF {sacrebleu.corpus_chrf([H], [[Z]]).score:.1f}")
def pct(v):
    v = sorted(v); return f"p50 {v[len(v)//2]:.0f}  p95 {v[int(len(v)*.95)]:.0f}" if v else "-"
if speed == 1:
    # Word latency: true end of each reference sentence to the display of its last word.
    import difflib
    hist, done_words = [], {}
    for x in d["events"]:
        e = x["e"]
        if e["type"] == "segment" and e["segment"]["id"] not in done_words:
            done_words[e["segment"]["id"]] = norm(e["segment"]["src"]).split()
            # The last words of a caption may be displayed only with the completed caption.
            hist.append((x["at"], sum(len(w) for i, w in done_words.items() if i <= e["segment"]["id"])))
        elif e["type"] == "live" and e["caption"]:
            ws = [w for i in sorted(done_words) if i < e["caption"]["id"] for w in done_words[i]] + norm(e["caption"]["src"]).split()
            hist.append((x["at"], len(ws)))
    hyp = [w for i in sorted(done_words) for w in done_words[i]]
    rw, ends = [], []
    for m in r:
        rw += norm(m[SRC]).split(); ends.append((len(rw) - 1, m["t1"] * 1000))
    where = {b.a + k: b.b + k for b in difflib.SequenceMatcher(None, rw, hyp, autojunk=False).get_matching_blocks() for k in range(b.size)}
    lat = [next((at for at, n in hist if n > where[i]), None) for i, _ in ends if i in where]
    lat = [a - t for a, t in zip(lat, [t for i, t in ends if i in where]) if a]
    print("word spoken -> on screen    ms", pct(lat), f"(n={len(lat)})")
    print("speech -> first live words  ms", pct([firstsrc[i] - final[i][1]["t0"] for i in final if i in firstsrc]))
    print("speech -> first live transl ms", pct([live[i] - final[i][1]["t0"] for i in final if i in live]))
    print("caption end -> final        ms", pct([final[i][0] - final[i][1]["t1"] for i in final]))
    # The delay that matters to the reader: true end of a spoken sentence until its final translation is displayed.
    owner = [i for i in sorted(done_words) for _ in norm(final[i][1]["src"]).split()]
    fin = [w for i in sorted(done_words) for w in norm(final[i][1]["src"]).split()]
    where = {b.a + k: b.b + k for b in difflib.SequenceMatcher(None, rw, fin, autojunk=False).get_matching_blocks() for k in range(b.size)}
    whole = [final[owner[where[i]]][0] - t for i, t in ends if i in where]
    print("sentence end -> final       ms", pct(whole), f"(n={len(whole)})")
    course = [c for c in d.get("courses", []) if "doneMs" in c]
    if course:
        for name, f in (("  end -> cut", lambda c: c["cutMs"] - c["endMs"]), ("  cut -> refined", lambda c: c["refinedMs"] - c["cutMs"]), ("  refined -> translated", lambda c: c["doneMs"] - c["refinedMs"])):
            print(f"{name:27} ms", pct([f(c) for c in course]))
print("cut -> final                ms", pct([final[i][0] - draft[i][0] for i in final]))
# Average delay of the displayed translation behind the displayed source text: the area between both growth curves.
area, passes = [], 0
for i in final:
    n, m = len(final[i][1]["src"]), len(final[i][1]["tgt"])
    if not n or not m: continue
    total, last, fs, ft, seen = 0, None, 0, 0, ""
    for x in d["events"]:
        e = x["e"]
        if e["type"] == "live" and e["caption"] and e["caption"]["id"] == i:
            c = e["caption"]; s, t = min(1, len(c["src"]) / n), c["tgtStable"] + c["tgtTentative"]
        elif e["type"] == "segment" and e["segment"]["id"] == i and x["at"] <= final[i][0]:
            s, t = 1, e["segment"]["tgt"]
        else: continue
        if last is not None: total += max(0, fs - ft) * (x["at"] - last)
        passes += t != seen; seen = t
        last, fs, ft = x["at"], s, 1 if x["at"] >= final[i][0] else min(1, len(t) / m)
    area.append((total, n))
if area: print(f"translation behind words    ms mean {sum(a * n for a, n in area) / sum(n for _, n in area):.0f}   screen updates {passes / len(area):.1f} per caption")
print(f"live translation flicker    {erased / max(1, shown):.3f} chars erased per char shown")
from boundaries import compare, show
print("boundaries ", show(compare([s["src"] for s in segs], [m[SRC] for m in r])))
print("caption length s", pct([(s["t1"] - s["t0"]) / 1000 for s in segs]))
if "-v" in sys.argv:
    for i in sorted(final):
        print(i, f"{final[i][1]['t0']/1000:.1f}-{final[i][1]['t1']/1000:.1f}", "\n  S", draft[i][1]["src"], "\n  R", final[i][1]["src"], "\n  T", final[i][1]["tgt"])
