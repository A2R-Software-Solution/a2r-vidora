"""
app/pipeline/chunker.py

Groups timestamped transcript words/segments into retrieval text chunks
sized for retrieval — NOT fixed 30-second windows. Whisper already
provides timestamps; after VAD chunk STT/assembly we merge adjacent
words up to a target character budget so chunks are neither too
granular (poor semantic content per chunk) nor too coarse (poor
retrieval precision).
"""

from __future__ import annotations

from math import isfinite

from app.core.config import settings
from app.middleware.logging import logger

# Target chunk size in characters — MiniLM handles short passages well;
# this keeps each chunk close to one coherent thought without being
# so small that retrieval loses context.
_TARGET_CHUNK_CHARS = settings.target_chunk_chars
_MAX_CHUNK_CHARS = settings.max_chunk_chars


class EmptySegmentsError(Exception):
    """Raised when there are no Whisper segments to chunk."""


def _word_timings(segments: list[tuple[str, float, float]], chunk_text: str) -> list[int] | None:
    """[start, end, start, end, ...] in centiseconds of video time, one pair per
    word of chunk_text.split(). None when anything does not line up: captions
    then fall back to spreading the words evenly.

    A segment is normally one word (or a lone punctuation mark, which counts as
    a word too). If the provider returns several words in one, they share its
    time in proportion to their length.
    """
    timings: list[int] = []
    count = 0
    segment_start = 0.0
    for text, start, end in segments:
        start, end = float(start), float(end)
        if not (isfinite(start) and isfinite(end) and segment_start <= start <= end):
            return None
        segment_start = start
        words = text.split()
        total = sum(map(len, words))
        done = 0
        for word in words:
            left = start + (end - start) * done / total
            done += len(word)
            right = start + (end - start) * done / total
            # A shared segment may run into the next one; starts must not go back.
            left_cs = max(round(left * 100), timings[-2] if timings else 0)
            timings += [left_cs, max(round(right * 100), left_cs)]
            count += 1
    return timings if count and count == len(chunk_text.split()) else None


def chunk_segments(segments: list[dict]) -> list[dict]:
    """
    Merges Whisper segments into chunks of roughly _TARGET_CHUNK_CHARS,
    never exceeding _MAX_CHUNK_CHARS, without splitting a segment.

    Input: [{"text": str, "start": float, "end": float}, ...] in order.
    Output: [{"chunk_text": str, "start_time": float, "end_time": float,
              "word_timings": list[int] | None}, ...]
    (embedding key is added later by embedder.py — kept separate so
    this stage has no dependency on the embedding model.)
    """
    if not segments:
        raise EmptySegmentsError("No segments provided to chunk.")

    chunks: list[dict] = []
    current_texts: list[str] = []
    current_segments: list[tuple[str, float, float]] = []
    current_start: float | None = None
    current_end: float | None = None
    current_len = 0

    def flush() -> None:
        if current_texts:
            chunk_text = " ".join(current_texts).strip()
            chunks.append(
                {
                    "chunk_text": chunk_text,
                    "start_time": current_start,
                    "end_time": current_end,
                    "word_timings": _word_timings(current_segments, chunk_text),
                }
            )

    for segment in segments:
        text = segment["text"].strip()
        if not text:
            continue

        projected_len = current_len + len(text) + 1  # +1 for the joining space

        if current_texts and projected_len > _MAX_CHUNK_CHARS:
            flush()
            current_texts = []
            current_segments = []
            current_len = 0
            current_start = None

        if current_start is None:
            current_start = segment["start"]

        current_texts.append(text)
        current_segments.append((text, segment["start"], segment["end"]))
        current_end = segment["end"]
        current_len += len(text) + 1

        if current_len >= _TARGET_CHUNK_CHARS:
            flush()
            current_texts = []
            current_segments = []
            current_len = 0
            current_start = None

    flush()

    logger.info(f"Chunked {len(segments)} segments into {len(chunks)} chunks")
    return chunks
