"""How steadily captions can be read, from results of bench/run.mjs.

Compares every state of the display with the next one, including the replacement of the live text by the final text.
  rewritten   characters removed behind the first changed position per character shown: text that has to be read again
  changed     characters really different (a changed word in the middle counts only once)
  after 1 s   characters changed although they had been displayed for at least one second, per character of the final text
  at the end  share of `rewritten` that is caused by the final text
  moved       characters that move unchanged to the next caption because a sentence end was found; not part of `rewritten`
  settled     time from the first display of a position until its last change
usage: python bench/stability.py [--src] result.json ..."""
import difflib, json, re, sys

READ_MS = 1000

def states(events, side):
    """Displayed text per caption with its time; the last state is the final text."""
    out = {}
    for x in events:
        e = x["e"]
        if e["type"] == "live" and e["caption"]:
            c = e["caption"]; out.setdefault(c["id"], []).append((x["at"], c["src"] if side == "src" else c["tgtStable"] + c["tgtTentative"], False))
        elif e["type"] == "segment":
            s = e["segment"]; seen = out.setdefault(s["id"], [])
            # Speaker labels arrive later and do not change the text.
            if not seen or seen[-1][1] != s[side] or (s["done"] and not seen[-1][2]): seen.append((x["at"], s[side], s["done"]))
    return out

def units(s): return re.findall(r"[\u3400-\u9fff]|[^\s\u3400-\u9fff]+|\s+", s)
def plain(w): return re.sub(r"[^\w]", "", w).lower()

def measure(events, side="tgt"):
    shown = erased = end = changed = late = final = updates = carried = 0; settled = []
    all_states = states(events, side)
    for id, seq in all_states.items():
        following = next((s for _, s, _ in all_states.get(id + 1, []) if s), "")
        before, born = [], []
        text = ""
        touched = []
        for at, s, done in seq:
            if s == text: continue
            updates += 1
            k = 0
            while k < min(len(s), len(text)) and s[k] == text[k]: k += 1
            shown += len(s) - k
            gone = text[k:].strip()
            if k == len(s) and gone and following and (following.startswith(gone) or gone.startswith(following)):
                carried += len(gone); shown -= len(gone); before, born, touched = [x[:len(units(s))] for x in (before, born, touched)]; text = s
                continue
            erased += len(text) - k
            if done: end += len(text) - k
            now = units(s); times = []; moved = []
            # Punctuation and capitals do not have to be read again.
            for op, a, b, c, d in difflib.SequenceMatcher(None, [plain(w) for w in before], [plain(w) for w in now], autojunk=False).get_opcodes():
                if op == "equal": times += born[a:b]; moved += touched[a:b]; continue
                n = sum(len(w) for w in before[a:b]); changed += n
                late += sum(len(w) for w, t in zip(before[a:b], born[a:b]) if at - t >= READ_MS)
                first = min(touched[a:b], default=at)
                times += [at] * (d - c); moved += [first] * (d - c)
            before, born, touched, text = now, times, moved, s
        final += len(text)
        settled += [b - t for b, t, w in zip(born, touched, before) for _ in w]
    settled.sort()
    n = max(1, len(settled))
    return {"rewritten": erased / max(1, shown), "at the end": end / max(1, erased), "changed": changed / max(1, shown), "moved": carried / max(1, shown), "after 1 s": late / max(1, final),
            "settled mean": sum(settled) / n, "settled p95": settled[int(n * 0.95)] if settled else 0, "updates": updates / max(1, len(all_states))}

if __name__ == "__main__":
    side = "src" if "--src" in sys.argv else "tgt"
    for f in [x for x in sys.argv[1:] if x != "--src"]:
        m = measure(json.load(open(f, encoding="utf-8"))["events"], side)
        print(f"{f.split('/')[-1][:34]:34} rewritten {m['rewritten']:.2f} (end {m['at the end']:.0%}, moved {m['moved']:.2f})  changed {m['changed']:.2f}  after 1 s {m['after 1 s']:.2f}  settled {m['settled mean']:.0f} / {m['settled p95']:.0f} ms  updates {m['updates']:.1f}")
