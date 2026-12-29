from __future__ import annotations

from bisect import bisect_right
from itertools import product
from math import ceil, floor, isfinite
import re
import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.integration.groq_client import MAX_SHORT_SUGGESTIONS, generate_short_suggestions
from app.repository.transcript_chunk_repository import TranscriptChunkRepository
from app.schemas.video_schema import ShortSuggestion
from app.services.video_service import VideoService

MIN_SECONDS, MAX_SECONDS = 20, 60
# A clip this far outside the limits was never meant as one: dropped, not repaired.
_REPAIR_MIN, _REPAIR_MAX = 10, 90
# How far a given time may be moved to where a sentence or chunk begins or ends.
_SNAP_SECONDS = 5
_EXTEND_SECONDS = 15
# Overlap allowed between two clips, as a share of the shorter one.
_MAX_OVERLAP = 0.2
_PAUSE_SECONDS = 0.6
_SENTENCE_END = re.compile(r"[.!?।॥…][\"'”’)\]]*$")
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]+")
_NO_CLIPS = "We couldn't find suitable 20-60 second clips in this video."


def _words(chunk) -> list[tuple[str, float, float]]:
    """(word, start, end) for a chunk stored with word times, else []."""
    timings = getattr(chunk, "word_timings", None)
    words = chunk.chunk_text.split()
    if not timings or len(timings) != 2 * len(words):
        return []
    return [(word, timings[2 * i] / 100, timings[2 * i + 1] / 100) for i, word in enumerate(words)]


def _boundaries(chunks) -> tuple[list[int], list[int]]:
    """Whole seconds where a clip may start and end: sentence ends and pauses where
    word times are known, otherwise the edges of the transcript chunks."""
    starts, ends = set(), set()
    timed = [_words(chunk) for chunk in chunks]
    spoken = [word[0] for words in timed for word in words]
    # In a punctuated transcript a pause is often mid-sentence; without punctuation it is all there is.
    punctuated = sum(bool(_SENTENCE_END.search(word)) for word in spoken) * 40 >= len(spoken)
    previous = None  # last timed word
    for chunk, words in zip(chunks, timed):
        if not words:
            starts.add(floor(chunk.start_time))
            ends.add(ceil(chunk.end_time))
            if previous:
                ends.add(ceil(previous[2]))
            previous = None
            continue
        for word in words:
            if previous is None:
                starts.add(floor(word[1]))
            elif (_SENTENCE_END.search(previous[0]) if punctuated
                  else word[1] - previous[2] >= _PAUSE_SECONDS):
                starts.add(floor(word[1]))
                ends.add(ceil(previous[2]))
            previous = word
    if previous:
        ends.add(ceil(previous[2]))
    return sorted(starts), sorted(ends)


def _seconds(value) -> float | None:
    """A time from the model: a number, "95", or "1:35"."""
    if isinstance(value, str) and re.fullmatch(r"\s*\d{1,3}(:[0-5]?\d){1,2}\s*", value):
        total = 0
        for part in value.split(":"):
            total = total * 60 + int(part)
        return float(total)
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        number = float(value)
    except (ValueError, OverflowError):
        return None
    return number if isfinite(number) else None


def _score(value) -> int | None:
    number = None if isinstance(value, str) and ":" in value else _seconds(value)
    return round(number) if number is not None and 0 <= number <= 100 else None


def _fit(start: float, end: float, starts: list[int], ends: list[int], duration: int) -> tuple[int, int] | None:
    """The clip moved to nearby boundaries and to 20-60 s inside the video, or None."""
    start, end = max(0, round(start)), min(duration, round(end))
    if not _REPAIR_MIN <= end - start <= _REPAIR_MAX:
        return None
    near_starts = [s for s in starts if abs(s - start) <= _SNAP_SECONDS and s < duration]
    near_ends = [min(e, duration) for e in ends if abs(e - end) <= _SNAP_SECONDS]
    # Prefer both on a boundary, then one, then the smallest move.
    options = [((s not in near_starts) + (e not in near_ends), abs(s - start) + abs(e - end), s, e)
               for s, e in product({*near_starts, start}, {*near_ends, end})
               if MIN_SECONDS <= e - s <= MAX_SECONDS]
    if options:
        return min(options)[2:]
    # Too short or too long even so: keep the opening and move the end.
    start = min(near_starts, key=lambda s: abs(s - start), default=start)
    reachable = [min(e, duration) for e in ends if abs(e - end) <= _EXTEND_SECONDS]
    reachable = [e for e in reachable if MIN_SECONDS <= e - start <= MAX_SECONDS]
    if reachable:
        return start, min(reachable, key=lambda e: abs(e - end))
    end = min(max(end, start + MIN_SECONDS), start + MAX_SECONDS, duration)
    start = min(start, end - MIN_SECONDS)
    return (start, end) if start >= 0 else None


def _text(value, limit: int) -> str:
    """One clean line of at most `limit` characters, cut at a word."""
    text = " ".join(_CONTROL.sub(" ", value).split()) if isinstance(value, str) else ""
    if len(text) <= limit:
        return text
    cut = text[:limit - 1]
    return (cut[:cut.rfind(" ")] if " " in cut[limit // 2:] else cut).rstrip(" ,;:-") + "…"


def _overlaps(a: ShortSuggestion, b: ShortSuggestion) -> bool:
    shared = min(a.end_time, b.end_time) - max(a.start_time, b.start_time)
    return shared > _MAX_OVERLAP * min(a.end_time - a.start_time, b.end_time - b.start_time)


def select_suggestions(items: list[dict], chunks, duration: int) -> list[ShortSuggestion]:
    """Turns the model's raw items into usable clips, best first."""
    starts, ends = _boundaries(chunks)
    spans = [(float(chunk.start_time), float(chunk.end_time)) for chunk in chunks]
    found: list[ShortSuggestion] = []
    for item in items:
        start, end = _seconds(item.get("start_time")), _seconds(item.get("end_time"))
        clip = _fit(start, end, starts, ends, duration) if start is not None and end is not None else None
        if clip is None:
            continue
        # A time the model made up can fall where nobody speaks.
        i = bisect_right(spans, (clip[1], 0.0))
        if not any(span[1] > clip[0] for span in spans[:i]):
            continue
        try:
            found.append(ShortSuggestion(
                title=_text(item.get("title"), 100), hook=_text(item.get("hook"), 180),
                start_time=clip[0], end_time=clip[1], reason=_text(item.get("reason"), 300),
                score=_score(item.get("score")),
            ))
        except ValueError:
            continue
    # Stable: clips without a score keep the model's order, after the scored ones.
    found.sort(key=lambda clip: -1 if clip.score is None else clip.score, reverse=True)
    kept: list[ShortSuggestion] = []
    for clip in found:
        if not any(_overlaps(clip, other) for other in kept):
            kept.append(clip)
    return kept[:MAX_SHORT_SUGGESTIONS]


class ShortSuggestionService:
    """Phase 1: transcript-based ideas only. No source video is downloaded or rendered."""

    def __init__(self, db: AsyncSession) -> None:
        self._video_service = VideoService(db)
        self._chunk_repo = TranscriptChunkRepository(db)

    async def suggest(self, video_id: uuid.UUID, *, user_id: uuid.UUID | None) -> list[ShortSuggestion]:
        video = await self._video_service.get_for_user(video_id, user_id=user_id)
        self._video_service.ensure_ready_for_qa(video)
        duration = int(video.duration or 0)
        if duration < MIN_SECONDS:
            raise ValueError(_NO_CLIPS)
        chunks = await self._chunk_repo.list_by_video(video_id, with_word_timings=True)
        items = await generate_short_suggestions(
            [(float(chunk.start_time), float(chunk.end_time), chunk.chunk_text) for chunk in chunks])
        suggestions = select_suggestions(items, chunks, duration)
        if not suggestions:
            raise ValueError(_NO_CLIPS)
        return suggestions
