"""Compares the ends of captions with the punctuation of a reference text."""
import difflib, re

WORD = re.compile(r"[\u3400-\u9fff]|[a-z0-9]+(?:['’][a-z]+)?")
ABBREVIATION = re.compile(r"(?:^|\s)(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|eq|fig|no|al|[a-z])\.$", re.I)

def words(text):
    """Words with the strength of the boundary after each: 2 = sentence, 1 = clause, 0 = none."""
    out, low = [], text.lower()
    found = list(WORD.finditer(low))
    for i, m in enumerate(found):
        gap = low[m.end():found[i + 1].start() if i + 1 < len(found) else len(low)]
        end = re.search(r"[.?!。？！]", gap) and not ABBREVIATION.search(low[max(0, m.start() - 6):m.end() + 1])
        # A point inside a number or name is no boundary.
        if end and gap.strip() == "." and i + 1 < len(found) and " " not in gap: end = False
        out.append([m.group(), 2 if end else 1 if re.search(r"[,;:，；：、]", gap) else 0])
    return out

def compare(captions, reference):
    """captions, reference: lists of texts. A reference item always ends with a sentence end."""
    hyp, cuts, ref = [], set(), []
    for c in captions:
        w = words(c)
        if w: hyp += [x[0] for x in w]; cuts.add(len(hyp) - 1)
    for r in reference:
        w = words(r)
        if w: w[-1][1] = 2; ref += w
    pairs = {b.b + k: b.a + k for b in difflib.SequenceMatcher(None, [x[0] for x in ref], hyp, autojunk=False).get_matching_blocks() for k in range(b.size)}
    last = max(pairs.values(), default=0)
    kinds = {2: 0, 1: 0, 0: 0}; unknown = 0; hit = set()
    for c in cuts:
        if c not in pairs: unknown += 1; continue
        kinds[ref[pairs[c]][1]] += 1; hit.add(pairs[c])
    ends = [i for i, x in enumerate(ref) if x[1] == 2 and i <= last]
    n = max(1, sum(kinds.values()))
    return {"captions": len(cuts), "sentence": kinds[2] / n, "clause": kinds[1] / n, "wrong": kinds[0] / n, "found": sum(i in hit for i in ends) / max(1, len(ends)), "unknown": unknown}

def show(r):
    return f"{r['captions']} captions end at a sentence {100*r['sentence']:.0f}%, clause {100*r['clause']:.0f}%, elsewhere {100*r['wrong']:.0f}%; {100*r['found']:.0f}% of the sentence ends are caption ends"
