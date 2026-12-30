"""PDF chat documents: submitting, reading, deleting and expiring them.

Every status change that ends a job is committed together with its credits, so
a crash can never leave a finished document unpaid or a failed one charged."""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.middleware.logging import logger
from app.models.document_model import Document
from app.repository.document_repository import ACTIVE, DocumentRepository
from app.schemas.document_schema import DocumentCreate, DocumentResponse
from app.services.credit_service import (
    CreditOwner, CreditService, document_credit_cost, document_reservation_key)
from app.services.video_upload_service import clean_filename, title_for
from app.utils.document_text import chunk_page, clean_text


def dead_before(now: datetime) -> datetime:
    """A document in preparation without a sign of life since then is dead."""
    return now - timedelta(seconds=settings.stale_processing_seconds)


def is_dead(document: Document, now: datetime) -> bool:
    return document.status in ACTIVE and document.updated_at < dead_before(now)


async def finish_document(db: AsyncSession, document: Document, *, error_code: str | None = None) -> None:
    """Completes a locked document and settles its credits or, with an
    error_code, fails it and refunds them. The caller commits."""
    document.status = "failed" if error_code else "completed"
    document.error_code = error_code
    document.updated_at = datetime.now(timezone.utc)
    await db.flush()
    credits = CreditService(db, commit=False)
    hold = await credits.reservation_id(document_reservation_key(document.id, document.attempt_id))
    if hold is None:
        logger.error("document_reservation_missing document_id=%s", document.id)
    elif error_code:
        await credits.finish_failed(hold, reason=error_code)
    else:
        await credits.settle(hold)


def _read_pages(payload: DocumentCreate) -> tuple[list[tuple[int, str]], int, int]:
    """((page, chunk) pairs, pages with text, characters). CPU work: run in a thread."""
    chunks, text_pages, characters = [], 0, 0
    for page in payload.pages:
        text = clean_text(page.text)
        if not text:
            continue
        text_pages += 1
        characters += len(text)
        chunks += [(page.page, chunk) for chunk in chunk_page(text)]
    return chunks, text_pages, characters


class DocumentService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.repo = DocumentRepository(db)

    async def create(self, payload: DocumentCreate, owner: CreditOwner) -> Document:
        """Saves the text and holds the credits in one transaction. An id that
        was already submitted returns that document and charges nothing."""
        existing = await self.repo.get(payload.id)
        if existing is not None:
            return self._own(existing, owner)

        if payload.page_count > settings.document_max_pages:
            raise HTTPException(422, {"code": "TOO_MANY_PAGES", "max_pages": settings.document_max_pages,
                                      "message": f"A PDF can have at most {settings.document_max_pages} pages."})
        chunks, text_pages, characters = await asyncio.to_thread(_read_pages, payload)
        if not chunks:
            raise HTTPException(422, {"code": "NO_TEXT",
                                      "message": "This PDF has no readable text. It may be a scan."})
        if characters > settings.document_max_chars:
            raise HTTPException(422, {"code": "TOO_MUCH_TEXT", "max_chars": settings.document_max_chars,
                                      "message": "This PDF has too much text."})

        now = datetime.now(timezone.utc)
        attempt_id = uuid.uuid4()
        cost = document_credit_cost(text_pages, characters)
        credits = CreditService(self.db, commit=False)
        try:
            created = await self.repo.create_once(
                id=payload.id, user_id=owner.user_id, attempt_id=attempt_id,
                title=title_for(clean_filename(payload.filename)), page_count=payload.page_count,
                text_page_count=text_pages, char_count=characters, chunk_count=len(chunks),
                credit_cost=cost, status="queued", created_at=now, updated_at=now,
                expires_at=now + timedelta(hours=settings.video_retention_hours))
            if not created:  # the same id was submitted at the same moment
                document = await self.repo.get(payload.id)
                if document is None:
                    raise HTTPException(409, "This document was just deleted. Please try again.")
                return self._own(document, owner)
            # Locks the wallet, so one user's submits are counted one at a time.
            summary = await credits.summary(owner)
            if await self.repo.count_active(owner.user_id, alive_after=dead_before(now)) > settings.document_max_active:
                raise HTTPException(429, {"code": "TOO_MANY_DOCUMENTS",
                                          "message": "Wait until your other PDFs are ready."})
            await credits.reserve(owner, source_type="document", source_id=payload.id,
                                  idempotency_key=document_reservation_key(payload.id, attempt_id), amount=cost)
            document = await self.repo.get(payload.id)
            if summary.is_paid:
                document.expires_at = now + timedelta(hours=settings.paid_retention_hours)
            await self.repo.add_chunks(payload.id, chunks)
            await self.db.commit()
        except BaseException:
            await self.db.rollback()
            raise
        logger.info("document_submitted document_id=%s pages=%s text_pages=%s chunks=%s credits=%s",
                    payload.id, payload.page_count, text_pages, len(chunks), cost)
        return document

    async def fail_unqueued(self, document_id: uuid.UUID, attempt_id: uuid.UUID) -> None:
        """Refunds a document that could not be queued, unless a worker has it after all."""
        document = await self.repo.get(document_id, lock=True)
        if document is not None and document.attempt_id == attempt_id and document.status == "queued":
            await finish_document(self.db, document, error_code="QUEUE_UNAVAILABLE")
        await self.db.commit()

    async def get(self, document_id: uuid.UUID, owner: CreditOwner) -> Document:
        document = self._own(await self.repo.get(document_id), owner)
        now = datetime.now(timezone.utc)
        if document.expires_at <= now:
            raise HTTPException(410, "This document has expired.")
        if is_dead(document, now):
            document = await self.repo.get(document_id, lock=True)
            if document is None:
                raise HTTPException(404, "Document not found.")
            if is_dead(document, now):  # unless the worker came back in between
                await finish_document(self.db, document, error_code="JOB_TIMED_OUT")
            await self.db.commit()
        return document

    async def page(self, owner: CreditOwner, *, limit: int, offset: int) -> tuple[list[DocumentResponse], int]:
        """Own unexpired documents, newest first. Read-only: a dead one is only shown as failed."""
        now = datetime.now(timezone.utc)
        documents, total = await self.repo.list_for_user(owner.user_id, now=now, limit=limit, offset=offset)
        shown = []
        for document in documents:
            item = DocumentResponse.model_validate(document)
            shown.append(item.model_copy(update={"status": "failed", "error_code": "JOB_TIMED_OUT"})
                         if is_dead(document, now) else item)
        return shown, total

    async def delete(self, document_id: uuid.UUID, owner: CreditOwner) -> None:
        """Removes the text, summary and questions at once. One still being
        prepared is refunded; its worker stops at its next step."""
        document = self._own(await self.repo.get(document_id, lock=True), owner)
        await self._remove(document, reason="DELETED_BY_USER")
        await self.db.commit()

    async def purge_expired(self, *, now: datetime | None = None) -> int:
        now = now or datetime.now(timezone.utc)
        documents = await self.repo.lock_expired(now=now, dead_before=dead_before(now))
        for document in documents:
            await self._remove(document, reason="JOB_TIMED_OUT")
        await self.db.commit()
        logger.info("documents_purged count=%s", len(documents))
        return len(documents)

    async def _remove(self, document: Document, *, reason: str) -> None:
        if document.status in ACTIVE:
            await finish_document(self.db, document, error_code=reason)
        await self.repo.delete(document.id)

    @staticmethod
    def _own(document: Document | None, owner: CreditOwner) -> Document:
        # Same answer for a missing document and someone else's, so ids cannot be probed.
        if document is None or document.user_id != owner.user_id:
            raise HTTPException(404, "Document not found.")
        return document
