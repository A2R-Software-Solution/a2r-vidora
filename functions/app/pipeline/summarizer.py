"""
app/pipeline/summarizer.py

Produces a short summary of a video from its (already embedded)
transcript chunks. Kept separate from embedder.py so pipeline.py
depends on a pipeline-stage interface rather than the Groq client
directly — mirrors the embedder.py / embedding_client split.
"""

from __future__ import annotations

from app.middleware.logging import logger
from app.integration.groq_client import generate_summary


async def summarize(chunks: list[dict]) -> str:
    """
    Takes chunks shaped {"chunk_text", "start_time", "end_time", ...}
    (as produced by chunker.py / embedder.py) and returns a short
    prose summary of the full video, generated via Groq.

    generate_summary() picks stretches from the whole timeline when the
    transcript is too long for one request.
    """
    if not chunks:
        raise ValueError("chunks must not be empty.")

    logger.info(f"Summarizing transcript ({len(chunks)} chunks)")
    summary = await generate_summary([chunk.get("chunk_text") or "" for chunk in chunks])
    logger.info("Summary generated")
    return summary
