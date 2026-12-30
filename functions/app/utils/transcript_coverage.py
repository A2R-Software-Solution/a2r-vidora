"""Fits a transcript of any length into one bounded prompt, over the whole timeline."""
from __future__ import annotations

from bisect import bisect_left
from collections.abc import Sequence
from itertools import accumulate
from math import ceil
import re

# Stands for a part of the transcript that was left out.
GAP = "[...]"
_GAP_TOKENS = 5  # with its line break


_ENGLISH = re.compile(r"\b(?:the|and|of|you|that|for|it|with|are|was|this|a)\b", re.IGNORECASE)


def estimate_tokens(text: str) -> int:
    """Rough, a little on the high side. The rates were measured with the gpt-oss
    tokenizer, which is too big to ship."""
    # English words are mostly one token each; Hindi in Latin letters is spelled out in pieces.
    english = len(_ENGLISH.findall(text)) * 12 >= text.count(" ") + 1
    latin = 0.215 if english else 0.34
    total = 1.0
    for char in text:
        if char < "\x80":
            total += latin if char.isalpha() or char == " " else 0.5
        elif "\u0900" <= char <= "\u097f":  # Devanagari
            total += 0.3
        elif "\u3000" <= char <= "\u9fff":  # Chinese, Japanese
            total += 0.9
        else:
            total += 0.55
    return ceil(total)


def cover(lines: Sequence[str], max_tokens: int, *, stretch_tokens: int) -> list[str]:
    """All lines when they fit in max_tokens. Otherwise contiguous stretches of
    about stretch_tokens each, evenly spread from the first line to the last,
    with GAP between them."""
    lines = list(lines)
    costs = [estimate_tokens(line) + 1 for line in lines]  # + the line break
    if sum(costs) <= max_tokens:
        return lines

    # Never so many stretches that ordinary lines would not fit in one, or that
    # the gaps take the room.
    stretch_tokens = max(stretch_tokens, sorted(costs)[len(costs) // 2] * 1.5, 8 * _GAP_TOKENS)
    count = max(2, int(max_tokens // stretch_tokens))
    remaining = max_tokens - count * _GAP_TOKENS
    stretch = remaining / count
    for i, cost in enumerate(costs):
        if cost > stretch:  # one line must never use up the room of the others
            lines[i] = lines[i][:int(len(lines[i]) * stretch / cost * 0.9)]
            costs[i] = estimate_tokens(lines[i]) + 1
    begins = [0, *accumulate(costs)]
    total = begins.pop()

    picked: list[int] = []
    for k in range(count):
        # What earlier stretches did not use goes to the later ones.
        allowance = remaining / (count - k)
        first_free = picked[-1] + 1 if picked else 0
        if k < count - 1:
            start = bisect_left(begins, k * (total - stretch) / (count - 1))
            candidates = range(max(first_free, start), len(lines))
        else:
            candidates = range(len(lines) - 1, first_free - 1, -1)
        taken = []
        for i in candidates:
            if costs[i] > allowance:
                break
            allowance -= costs[i]
            remaining -= costs[i]
            taken.append(i)
        picked += sorted(taken)

    result: list[str] = []
    previous = -1
    for i in picked:
        if not lines[i].strip():
            previous = i if i == previous + 1 else previous
            continue
        if i != previous + 1:
            result.append(GAP)
        result.append(lines[i])
        previous = i
    return result
