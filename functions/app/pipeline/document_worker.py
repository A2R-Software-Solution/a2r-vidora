"""Prepares a submitted document: embeddings in saved batches, then a summary.

Safe to run again at any point: finished batches and a finished summary are
kept, so a retry only does what is left."""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timezone

from app.core.config import settings
from app.db.session import AsyncSessionLocal
from app.integration.document_client import summarize_document
from app.integration.embedding_client import embed_texts
from app.integration.groq_client import GroqRequestError
from app.middleware.logging import logger
from app.models.document_model import Document
from app.repository.document_repository import ACTIVE, DocumentRepository
from app.services.document_service import finish_document

# A sign of life and a saved step after each batch.
_BATCH = 64


class _Gone(Exception):
    """The document was deleted, replaced or finished; there is nothing left to do."""


async def _claim(repo: DocumentRepository, document_id: uuid.UUID, attempt_id: uuid.UUID) -> Document:
    """The locked document, marked as alive."""
    document = await repo.get(document_id, lock=True)
    if document is None or document.attempt_id != attempt_id or document.status not in ACTIVE:
        raise _Gone
    document.status, document.updated_at = "processing", datetime.now(timezone.utc)
    return document


async def _embed(document_id: uuid.UUID, attempt_id: uuid.UUID) -> None:
    vectors: list[tuple[uuid.UUID, list[float]]] = []
    while True:
        async with AsyncSessionLocal() as db:
            repo = DocumentRepository(db)
            document = await _claim(repo, document_id, attempt_id)
            if vectors:
                await repo.save_embeddings(vectors)
            document.embedded_chunk_count = await repo.count_embedded(document_id)
            batch = await repo.next_without_embedding(document_id, _BATCH)
            await db.commit()
        if not batch:
            return
        embeddings = await embed_texts([text for _, text in batch])
        vectors = [(chunk_id, vector) for (chunk_id, _), vector in zip(batch, embeddings, strict=True)]


async def _summarize(document_id: uuid.UUID, attempt_id: uuid.UUID) -> None:
    async with AsyncSessionLocal() as db:
        texts = [text for _, text in await DocumentRepository(db).texts(document_id)]
    if not texts:
        raise _Gone
    summary = await summarize_document(texts)
    async with AsyncSessionLocal() as db:
        document = await _claim(DocumentRepository(db), document_id, attempt_id)
        document.summary = summary
        await finish_document(db, document)
        await db.commit()


async def _fail(document_id: uuid.UUID, attempt_id: uuid.UUID, error_code: str) -> None:
    async with AsyncSessionLocal() as db:
        document = await _claim(DocumentRepository(db), document_id, attempt_id)
        await finish_document(db, document, error_code=error_code)
        await db.commit()


async def process_document(document_id: str, attempt_id: str, *, last_attempt: bool) -> None:
    """Raises on a failure so that Cloud Tasks tries again; the last attempt
    fails the document and refunds it instead."""
    ids = uuid.UUID(document_id), uuid.UUID(attempt_id)
    try:
        try:
            async with asyncio.timeout(settings.document_timeout_seconds):
                await _embed(*ids)
                await _summarize(*ids)
            logger.info("document_ready document_id=%s", document_id)
        except _Gone:
            raise
        except Exception as exc:
            # Type only: a message could contain text of the document.
            logger.error("document_failed document_id=%s last_attempt=%s error_type=%s",
                         document_id, last_attempt, type(exc).__name__)
            if not last_attempt:
                raise
            await _fail(*ids, "AI_UNAVAILABLE" if isinstance(exc, GroqRequestError) else "PROCESSING_FAILED")
    except _Gone:
        logger.info("document_skipped document_id=%s", document_id)
