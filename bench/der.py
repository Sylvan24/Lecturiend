"""Diarization error rate, no collar, overlap scored. der.py ref.rttm hyp.json [seconds] [ami words folder]

With AMI word annotations it also reports how many spoken words get the right
speaker, which is what a caption reader sees.

hyp.json: [{t0Ms, t1Ms, speakerId}]. Frames of 10 ms, optimal one-to-one speaker mapping.
"""
import json, sys
import numpy as np
from scipy.optimize import linear_sum_assignment


def load_rttm(path):
    out = []
    for line in open(path, encoding="utf8"):
        f = line.split()
        if f and f[0] == "SPEAKER":
            out.append((float(f[3]), float(f[3]) + float(f[4]), f[7]))
    return out


def grid(segs, n):
    names = sorted({s[2] for s in segs}, key=str)
    g = np.zeros((len(names), n), bool)
    for a, b, s in segs:
        g[names.index(s), round(a * 100):min(n, round(b * 100))] = True
    return names, g


def der(ref, hyp, seconds):
    n = int(seconds * 100)
    rn, r = grid([s for s in ref if s[0] < seconds], n)
    hn, h = grid(hyp, n)
    both = (r[:, None] & h[None]).sum(2) if len(hn) else np.zeros((len(rn), 0))
    i, j = linear_sum_assignment(-both)
    correct = both[i, j].sum()
    nr, nh = r.sum(0), h.sum(0) if len(hn) else np.zeros(n)
    total = nr.sum()
    miss = np.maximum(nr - nh, 0).sum()
    fa = np.maximum(nh - nr, 0).sum()
    conf = np.minimum(nr, nh).sum() - correct
    return dict(der=(miss + fa + conf) / total, miss=miss / total, fa=fa / total, conf=conf / total,
                ref=len(rn), hyp=len(hn), map={hn[b]: rn[a] for a, b in zip(i, j)})


def words(folder, meeting, seconds):
    import glob, re
    out = []
    for f in glob.glob(f"{folder}/{meeting}.*.words.xml"):
        who = f.split(".")[-3]
        for m in re.finditer(r'<w [^>]*?starttime="([\d.]+)" endtime="([\d.]+)"([^>]*)>', open(f, encoding="latin1").read()):
            if "punc" not in m[3] and float(m[2]) < seconds:
                out.append((float(m[1]), float(m[2]), who))
    return out


def word_accuracy(ref, hyp, seconds):
    n = int(seconds * 100) + 200
    hn, h = grid(hyp, n)
    who = sorted({w[2] for w in ref})
    seen = np.array([h[:, round(a * 100):max(round(a * 100) + 1, round(b * 100))].mean(1) if len(hn) else [] for a, b, _ in ref])
    spk = np.array([who.index(w[2]) for w in ref])
    top = np.where(seen.max(1) > 0, seen.argmax(1), -1)
    votes = np.array([[((spk == r) & (top == k) & (hn[k] != 0)).sum() for k in range(len(hn))] for r in range(len(who))])
    i, j = linear_sum_assignment(-votes)
    right = votes[i, j].sum()
    unknown = (top < 0).sum() + sum((top == k).sum() for k in range(len(hn)) if hn[k] == 0)
    return right / len(ref), unknown / len(ref)


if __name__ == "__main__":
    ref = load_rttm(sys.argv[1])
    hyp = [(s["t0Ms"] / 1e3, s["t1Ms"] / 1e3, s["speakerId"]) for s in json.load(open(sys.argv[2], encoding="utf8"))]
    sec = float(sys.argv[3]) if len(sys.argv) > 3 else max(max(s[1] for s in ref), max((s[1] for s in hyp), default=0))
    d = der(ref, hyp, sec)
    print("DER {der:.1%}  miss {miss:.1%}  false alarm {fa:.1%}  confusion {conf:.1%}  speakers {ref} -> {hyp}".format(**d))
    if len(sys.argv) > 4:
        import os
        w = words(sys.argv[4], os.path.basename(sys.argv[1]).split(".")[0], sec)
        right, unknown = word_accuracy(w, hyp, sec)
        print(f"words with the right speaker {right:.1%}  wrong {1 - right - unknown:.1%}  unattributed {unknown:.1%}  ({len(w)} words)")
