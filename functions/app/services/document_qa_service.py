"""Questions about one document: finding the right text, answering, saving."""
from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from contextlib import aclosing
from dataclasses import dataclass
from time import monotonic

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.middleware.logging import logger
from app.models.document_model import DocumentQuestion
from app.repository.document_repository import DocumentRepository
from app.services.credit_service import CreditOwner
from app.services.document_service import DocumentService
from app.utils.document_text import page_range
from app.utils.transcript_coverage import cover, estimate_tokens

EmbedFn = Callable[[str], Awaitable[list[float]]]
StreamFn = Callable[[str, list[str], str | None], AsyncGenerator[str, None]]

# Room for excerpts in one request; Groq's free plan allows 8,000 tokens a minute.
_EXCERPT_TOKENS = 3000
_STRETCH_TOKENS = 260  # about two chunks
# Short enough to send whole: nothing to search, so nothing to miss.
_WHOLE_DOCUMENT_CHARS = 8000
_SHORT_PAGES, _MEDIUM_PAGES = 10, 50


def _top_k(page_count: int) -> int:
    if page_count <= _SHORT_PAGES:
        return settings.retrieval_short_k
    return settings.retrieval_medium_k if page_count <= _MEDIUM_PAGES else settings.retrieval_long_k


def _lines(chunks: list[tuple[int, str]]) -> list[str]:
    return [f"[p. {page}] {text}" for page, text in chunks]


def _best_that_fit(lines: list[str], budget: int) -> list[str]:
    """Ranked lines, best first, until the budget is used up."""
    kept = []
    for line in lines:
        budget -= estimate_tokens(line)
        if budget < 0 and kept:
            break
        kept.append(line)
    return kept


@dataclass(frozen=True)
class PreparedDocumentQuestion:
    document_id: uuid.UUID
    question: str
    excerpts: list[str]
    summary: str | None
    route: str
    started_at: float

    @property
    def source_id(self) -> uuid.UUID:
        return self.document_id


class DocumentQAService:
    def __init__(self, db: AsyncSession) -> None:
        self._db = db
        self._repo = DocumentRepository(db)

    async def prepare(self, document_id: uuid.UUID, question: str, *, owner: CreditOwner,
                      embed_fn: EmbedFn) -> PreparedDocumentQuestion:
        started = monotonic()
        document = await DocumentService(self._db).get(document_id, owner)
        if document.status != "completed":
            raise HTTPException(409, {"code": "DOCUMENT_NOT_READY", "message": "This document is not ready yet."})

        pages = page_range(question, document.page_count)
        chunks = await self._repo.texts(document_id, pages) if pages else []
        if chunks:
            route, excerpts = "pages", cover(_lines(chunks), _EXCERPT_TOKENS, stretch_tokens=_STRETCH_TOKENS)
        elif document.char_count <= _WHOLE_DOCUMENT_CHARS:
            chunks = await self._repo.texts(document_id)
            route, excerpts = "whole", cover(_lines(chunks), _EXCERPT_TOKENS, stretch_tokens=_STRETCH_TOKENS)
        else:
            chunks = await self._repo.search(document_id, await embed_fn(question), question,
                                             top_k=_top_k(document.page_count))
            route, excerpts = "search", _best_that_fit(_lines(chunks), _EXCERPT_TOKENS)

        prepared = PreparedDocumentQuestion(
            document_id=document_id, question=question, excerpts=excerpts,
            # It would only distract from a question about given pages.
            summary=None if route == "pages" else document.summary, route=route, started_at=started)
        # Ends the read transaction: no connection is held while the model answers.
        await self._db.rollback()
        return prepared

    async def stream_answer(self, prepared: PreparedDocumentQuestion, stream_fn: StreamFn) -> AsyncIterator[str]:
        async with aclosing(stream_fn(prepared.question, prepared.excerpts, prepared.summary)) as pieces:
            async for piece in pieces:
                yield piece

    async def save(self, prepared: PreparedDocumentQuestion, answer: str) -> DocumentQuestion:
        row = await self._repo.add_question(prepared.document_id, prepared.question, answer.strip())
        await self._db.commit()
        # Never the question or the answer.
        logger.info("document_question_answered document_id=%s route=%s excerpts=%s seconds=%.3f",
                    prepared.document_id, prepared.route, len(prepared.excerpts), monotonic() - prepared.started_at)
        return row

    async def history(self, document_id: uuid.UUID, owner: CreditOwner, *, limit: int,
                      offset: int) -> tuple[list[DocumentQuestion], int]:
        await DocumentService(self._db).get(document_id, owner)
        return await self._repo.list_questions(document_id, limit=limit, offset=offset)
