"""Separates the errors of a lecture by kind, so that a better average cannot hide a new kind of error.

usage: python bench/quality.py result.json reference.json [--terms terms.json] [--show]
       python bench/quality.py replay.json [--show]

First form: a result of bench/run.mjs and its reference [{src|en|zh, tgt?, t0?, t1?}], the complete pipeline (D).
Second form: a result of `bench/run.mjs replay --out`. `tgt` is the incremental translation of the final text (C) and `alone`
the independent translation of the same text (B). With a reference file as the input of the replay, `alone` translates error-free
text (A). Comparing A with B gives the loss caused by recognition, B with C the loss caused by incremental translation.

bench/sets.json lists the recordings and which of them must not be used for tuning."""
import argparse, collections, json, re, sys
import jiwer, sacrebleu
from whisper_normalizer.english import EnglishTextNormalizer

sys.stdout.reconfigure(encoding="utf-8")
a = argparse.ArgumentParser(); a.add_argument("result"); a.add_argument("reference", nargs="?"); a.add_argument("--terms"); a.add_argument("--show", action="store_true")
a = a.parse_args()
RUN = 4  # consecutive missing or additional words that count as omitted or invented speech
FILLERS = {"呃", "嗯", "啊", "哦", "诶", "额", "ah", "eh", "uh", "um", "hmm", "mm", "oh", "unk"}
CJK = r"[\u3400-\u9fff]"
english = EnglishTextNormalizer()
load = lambda f: json.load(open(f, encoding="utf8"))


def words(text, zh):
    """Characters of Chinese, words of English. In mixed speech both occur next to each other."""
    if not zh: return [w for w in english(text).split() if w not in FILLERS]
    return [w for w in re.findall(CJK + r"|[a-z0-9]+|[^\W\d_]", re.sub(r"['’]", "", text.lower())) if w not in FILLERS]


def numbers(text):
    """Digits as written; number words are normalized for English only."""
    if not re.search(CJK, text): text = english(text)
    return collections.Counter(n.replace(",", "") for n in re.findall(r"\d[\d,]*(?:\.\d+)?", text))


def odd(text):
    """Letters of other scripts. Greek is common in formulas."""
    return re.findall(r"[^\W\d_a-zA-Z\u00c0-\u024f\u0370-\u03ff\u3400-\u9fff\u2100-\u214f\u00aa\u00b5\u00ba\U0001d400-\U0001d7ff]", text)


def overlap(want, got):
    hit = sum((want & got).values())
    return f"{hit}/{sum(want.values())} right, {sum((got - want).values())} additional"


def translation(name, got, want):
    zh = bool(re.search(CJK, " ".join(want)))
    n = [overlap(sum(map(numbers, want), collections.Counter()), sum(map(numbers, got), collections.Counter()))]
    print(f"{name:<12} BLEU {sacrebleu.corpus_bleu(got, [want], tokenize='zh' if zh else '13a').score:.1f}  chrF {sacrebleu.corpus_chrf(got, [want]).score:.1f}"
          f"  numbers {n[0]}  other scripts {sum(len(odd(t)) for t in got)}")


if not a.reference:
    d = load(a.result)
    pairs = [x for x in d if x.get("ref")]
    for key, name in (("alone", "independent"), ("tgt", "incremental")):
        if pairs and pairs[0].get(key): translation(name, [x[key] for x in pairs], [x["ref"] for x in pairs])
    both = [x for x in d if x.get("alone")]
    print(f"{'agreement':<12} {sum(x['tgt'] == x['alone'] for x in both)} of {len(both)} identical, chrF {sacrebleu.corpus_chrf([x['tgt'] for x in both], [[x['alone'] for x in both]]).score:.1f}" if both else "")
    if a.show:
        for x in both:
            if x["tgt"] != x["alone"]: print(f"\n  {x['src']}\n    incremental {x['tgt']}\n    independent {x['alone']}")
    sys.exit()

d, ref = load(a.result), load(a.reference)
zh = d["args"].get("src") == "zh"
SRC, TGT = ("src", "tgt") if "src" in ref[0] else (("zh", "en") if zh else ("en", "zh"))
captions = {}
for x in d["events"]:
    if x["e"]["type"] == "segment": captions[x["e"]["segment"]["id"]] = x["e"]["segment"]
captions = [captions[i] for i in sorted(captions)]
end = max((s["t1"] for s in captions), default=0) / 1000
ref = [r for r in ref if r.get("t0", 0) < end]
R, owner = [], []
for i, r in enumerate(ref):
    w = words(r[SRC], zh); R += w; owner += [i] * len(w)
said = (" " if not zh else "").join(s["src"] for s in captions)
H = words(" ".join(s["src"] for s in captions), zh)
o = jiwer.process_words(" ".join(R), " ".join(H))
lost, invented, omitted = set(), [], []
for c in o.alignments[0]:
    if c.type == "delete":
        lost.update(range(c.ref_start_idx, c.ref_end_idx))
        if c.ref_end_idx - c.ref_start_idx >= RUN: omitted.append(" ".join(R[c.ref_start_idx:c.ref_end_idx]))
    if c.type == "insert" and c.hyp_end_idx - c.hyp_start_idx >= RUN: invented.append(" ".join(H[c.hyp_start_idx:c.hyp_end_idx]))
first = {}; last = {}
for k, i in enumerate(owner): first.setdefault(i, k); last[i] = k
print(f"{'errors':<12} {100 * (o.substitutions + o.deletions + o.insertions) / max(1, len(R)):.1f} % of {len(R)}: {o.substitutions} substituted, {o.deletions} missing, {o.insertions} additional")
print(f"{'speech':<12} {len(omitted)} passages omitted, {len(invented)} invented (from {RUN} words)")
print(f"{'sentences':<12} {sum(k in lost for k in first.values())} beginnings and {sum(k in lost for k in last.values())} ends missing of {len(first)};  {len(captions)} captions")
print(f"{'numbers':<12} {overlap(sum((numbers(r[SRC]) for r in ref), collections.Counter()), sum((numbers(s['src']) for s in captions), collections.Counter()))}")
print(f"{'scripts':<12} {len(odd(said))} letters of other scripts {''.join(odd(said))}")
if a.terms:
    flat = lambda t: " " + " ".join(re.findall(CJK + r"|[^\W_]+", t.lower())) + " "
    count = lambda t, k: flat(t).count(flat(k))
    want = {k: sum(count(r[SRC], k) for r in ref) for k in load(a.terms)}; got = {k: sum(count(s["src"], k) for s in captions) for k in want}
    print(f"{'terms':<12} {overlap(collections.Counter(want), collections.Counter(got))}")
if ref and len(ref[0].get(TGT) or "") > 1:
    glue = " " if zh else ""
    translation("translation", [glue.join(s["tgt"] for s in captions)], [glue.join(r[TGT] for r in ref)])
if a.show:
    for name, list_ in (("omitted", omitted), ("invented", invented)):
        for t in list_: print(f"  {name}: {t}")
