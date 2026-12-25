"""Captions of a Chinese meeting against its annotation: meeting.py run.json annotation.TextGrid

Prints the character error rate and how many spoken characters are shown under the right speaker (AISHELL-4).
Characters are spread evenly over their utterance, because the annotation times whole utterances only.
"""
import json, re, sys
import jiwer
import numpy as np
from scipy.optimize import linear_sum_assignment

text = open(sys.argv[2], encoding="utf8").read()
d = json.load(open(sys.argv[1], encoding="utf8"))
end = max(e["e"]["endMs"] for e in d["events"] if e["e"]["type"] == "progress") / 1000
chars = lambda t: re.findall(r"[\u3400-\u9fff]|[a-z]+|\d", re.sub(r"<[^>]*>", "", t).lower())
filler = set("嗯呃啊哦唉哎噢呀")

ref = []
for tier in re.split(r"item \[\d+\]:", text)[1:]:
    who = re.search(r'name = "(.*?)"', tier)[1]
    for a, b, t in re.findall(r'xmin = ([\d.]+)\s+xmax = ([\d.]+)\s+text = "(.*?)"\s', tier, re.S):
        c = chars(t)
        if c and float(b) <= end:
            ref.append((float(a), float(b), who, c))
ref.sort()
segs = {}
for e in d["events"]:
    if e["e"]["type"] == "segment":
        segs[e["e"]["segment"]["id"]] = e["e"]["segment"]
segs = sorted(segs.values(), key=lambda s: s["t0"])
clean = lambda c: " ".join(x for x in c if x not in filler)
cer = jiwer.process_words(clean([x for r in ref for x in r[3]]), clean([x for s in segs for x in chars(s["src"])]))
total = sum(len(r[3]) for r in ref)
n = int(end * 100)
busy = np.zeros(n, int)
for a, b, _, _ in ref:
    busy[int(a * 100):int(b * 100)] += 1
print(f"{end:.0f} s, {total} characters, {len({r[2] for r in ref})} people, {100 * (busy > 1).sum() / max(1, (busy > 0).sum()):.0f} % of speech overlaps")
print(f"character error rate {100 * cer.wer:.1f} % (left out {100 * cer.deletions / total:.1f}, added {100 * cer.insertions / total:.1f}, wrong {100 * cer.substitutions / total:.1f})")

names = sorted({r[2] for r in ref})
ids = sorted({s.get("spk") or 0 for s in segs} | {0})
at = np.zeros(n + 1, int)  # caption speaker for every 10 ms, 0 = none
for s in segs:
    at[int(s["t0"] / 10):int(s["t1"] / 10)] = s.get("spk") or 0
votes = np.zeros((len(names), len(ids)), int)
for a, b, who, c in ref:
    for i in range(len(c)):
        votes[names.index(who), ids.index(at[min(n, int((a + (b - a) * (i + .5) / len(c)) * 100))])] += 1
real = votes[:, 1:]
i, j = linear_sum_assignment(-real)
right = real[i, j].sum()
print(f"characters with the right speaker {100 * right / total:.1f} %  wrong {100 * (real.sum() - right) / total:.1f} %  unattributed {100 * votes[:, 0].sum() / total:.1f} %  voices {len(ids) - 1}")

# Text-based variant of the metric that does not depend on character timing: characters are matched by the text
# itself. Characters that occur in no caption count as unattributed, so this value can also be the lower one.
said = [(x, r[2]) for r in ref for x in r[3] if x not in filler]
shown = [(x, s.get("spk") or 0) for s in segs for x in chars(s["src"]) if x not in filler]
match = np.zeros((len(names), len(ids)), int)
found = 0
for k in jiwer.process_words(" ".join(x for x, _ in said), " ".join(x for x, _ in shown)).alignments[0]:
    if k.type in ("equal", "substitute"):
        for a, b in zip(range(k.ref_start_idx, k.ref_end_idx), range(k.hyp_start_idx, k.hyp_end_idx)):
            match[names.index(said[a][1]), ids.index(shown[b][1])] += 1
            found += 1
real = match[:, 1:]
i, j = linear_sum_assignment(-real)
right = real[i, j].sum()
print(f"matched by text: right speaker {100 * right / len(said):.1f} %  wrong {100 * (real.sum() - right) / len(said):.1f} %  caption without speaker {100 * match[:, 0].sum() / len(said):.1f} %  not in any caption {100 * (len(said) - found) / len(said):.1f} %")
if "--who" in sys.argv:
    for n_, row in zip(names, match):
        print("  ", n_, dict(zip(ids, map(int, row))))
