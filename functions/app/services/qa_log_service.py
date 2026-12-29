from __future__ import annotations

import re
import uuid
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import aclosing
from dataclasses import dataclass
from time import monotonic
from typing import Awaitable, Callable

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.middleware.logging import logger
from app.models.qa_log_model import QALog
from app.repository.qa_log_repository import QALogRepository
from app.services.transcript_chunk_service import TranscriptChunkService
from app.services.video_service import VideoService

EmbedFn = Callable[[str], Awaitable[list[float]]]
# (question, context excerpts, video summary)
AnswerFn = Callable[[str, list[str], str | None], Awaitable[str]]
StreamFn = Callable[[str, list[str], str | None], AsyncGenerator[str, None]]

_MAX_QUESTION_LEN = settings.max_question_chars
_NO_CONTEXT_ANSWER = "I couldn't find anything relevant to that question in this video."

# Matches timestamps like "0:45", "00:45", "1:47:30" — used to detect
# time-anchored questions ("what happened between 0:45 and 1:47?").
_TIMESTAMP_PATTERN = re.compile(r"\b(\d{1,2}(?::\d{2}){1,2})\b")


def _timestamp_to_seconds(timestamp: str) -> float:
    parts = [int(p) for p in timestamp.split(":")]
    seconds = 0
    for part in parts:
        seconds = seconds * 60 + part
    return float(seconds)


def _format_seconds(seconds: float) -> str:
    total = int(seconds)
    hours, remainder = divmod(total, 3600)
    minutes, secs = divmod(remainder, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def _extract_time_range(question: str) -> tuple[float, float] | None:
    """
    If `question` mentions two timestamps, returns (start, end) in
    seconds (sorted). Returns None if fewer/more than two timestamps
    are found — ambiguous cases fall back to normal semantic search
    rather than guessing.
    """
    matches = _TIMESTAMP_PATTERN.findall(question)
    if len(matches) != 2:
        return None

    seconds = sorted(_timestamp_to_seconds(m) for m in matches)
    return seconds[0], seconds[1]


@dataclass(frozen=True)
class PreparedQuestion:
    """A checked question with everything needed to answer and save it."""
    video_id: uuid.UUID
    user_id: uuid.UUID | None
    question: str
    context: list[str]
    summary: str | None
    route: str
    video_duration: int | None
    retrieval_seconds: float
    retrieved_at: float

    @property
    def source_id(self) -> uuid.UUID:
        return self.video_id


class QALogService:
    """Business logic layer for the Ask Video question/answer flow."""

    def __init__(self, db: AsyncSession) -> None:
        self._db = db
        self._repo = QALogRepository(db)
        self._video_service = VideoService(db)
        self._chunk_service = TranscriptChunkService(db)

    async def ask(
        self,
        video_id: uuid.UUID,
        question: str,
        *,
        user_id: uuid.UUID | None,
        embed_fn: EmbedFn,
        answer_fn: AnswerFn,
    ) -> QALog:
        """
        Full Ask Video flow: prepare, generate the answer, save. The log is
        persisted only after everything before it has succeeded.

        embed_fn / answer_fn are injected rather than imported directly,
        so this method has no hard dependency on MiniLM or Groq clients
        and can be exercised in tests with fakes.
        """
        prepared = await self.prepare(video_id, question, user_id=user_id, embed_fn=embed_fn)
        if prepared.context:
            answer = await answer_fn(prepared.question, prepared.context, prepared.summary)
        else:
            answer = _NO_CONTEXT_ANSWER
        return await self.save(prepared, answer)

    async def prepare(
        self,
        video_id: uuid.UUID,
        question: str,
        *,
        user_id: uuid.UUID | None,
        embed_fn: EmbedFn,
    ) -> PreparedQuestion:
        """
        Everything before the answer:
          1. Load the video and confirm it belongs to this requester
             and is COMPLETED (not processing/failed/expired).
          2. Embed the question.
          3. Retrieve the most relevant chunks for this video only.
        """
        video = await self._video_service.get_for_user(video_id, user_id=user_id)
        self._video_service.ensure_ready_for_qa(video)

        cleaned_question = question.strip()
        if not cleaned_question:
            raise ValueError("question must not be empty or whitespace-only.")
        if len(cleaned_question) > _MAX_QUESTION_LEN:
            raise ValueError(
                f"question must not exceed {_MAX_QUESTION_LEN} characters."
            )

        started = monotonic()
        time_range = _extract_time_range(cleaned_question)
        if time_range is not None:
            start_seconds, end_seconds = time_range
            relevant_chunks = await self._chunk_service.find_in_time_range(
                video_id, start_seconds, end_seconds
            )
        else:
            query_embedding = await embed_fn(cleaned_question)
            relevant_chunks = await self._chunk_service.find_relevant(
                video_id,
                query_embedding,
                cleaned_question,
                video_duration_seconds=video.duration,
            )

        prepared = PreparedQuestion(
            video_id=video_id,
            user_id=user_id,
            question=cleaned_question,
            # Timestamps are always included in the context sent to the
            # LLM (not just for time-range questions) so it can mention
            # "when" in its answer even for ordinary semantic questions.
            context=[
                f"[{_format_seconds(chunk.start_time)}-{_format_seconds(chunk.end_time)}] "
                f"{chunk.chunk_text}"
                for chunk in relevant_chunks
            ],
            # A few chunks cannot answer "what is this video about?", the stored
            # summary can. It would only distract from an explicit time range.
            summary=video.summary if time_range is None else None,
            route="time_range" if time_range is not None else "hybrid",
            video_duration=video.duration,
            retrieval_seconds=monotonic() - started,
            retrieved_at=monotonic(),
        )
        # Only plain values are used from here on. Ending the read transaction
        # gives the connection back, so none is held while the model answers.
        await self._db.rollback()
        return prepared

    async def stream_answer(self, prepared: PreparedQuestion, stream_fn: StreamFn) -> AsyncIterator[str]:
        """The answer in pieces; the caller saves the joined text with save()."""
        if not prepared.context:
            yield _NO_CONTEXT_ANSWER
            return
        async with aclosing(stream_fn(prepared.question, prepared.context, prepared.summary)) as pieces:
            async for piece in pieces:
                yield piece

    async def save(self, prepared: PreparedQuestion, answer: str) -> QALog:
        # Aggregate retrieval telemetry only; the question text is never logged.
        logger.info("qa_answered video_id=%s route=%s duration_seconds=%s chunks=%s no_context=%s "
                    "retrieval_seconds=%.3f answer_seconds=%.3f", prepared.video_id, prepared.route,
                    prepared.video_duration, len(prepared.context), not prepared.context,
                    prepared.retrieval_seconds, monotonic() - prepared.retrieved_at)

        log = await self._repo.create(
            video_id=prepared.video_id,
            user_id=prepared.user_id,
            question=prepared.question,
            answer=answer.strip(),
        )
        await self._db.commit()
        return log

    async def list_for_video(
        self,
        video_id: uuid.UUID,
        *,
        requesting_user_id: uuid.UUID | None,
        search: str | None,
        limit: int,
        offset: int,
    ) -> tuple[list[QALog], int]:
        """
        Backs the single GET endpoint for Q&A history. Results are
        always scoped to the requesting user's own logs — there is no
        route that returns another user's logs (see access control
        table in the test plan, section 10).
        """
        await self._video_service.get_for_user(video_id, user_id=requesting_user_id)
        return await self._repo.list_by_video(
            video_id,
            user_id=requesting_user_id,
            search=search,
            limit=limit,
            offset=offset,
        )
