"""All SQL for documents, their chunks and their questions."""
from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import delete, func, insert, or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.document_model import Document, DocumentChunk, DocumentQuestion
from app.repository.hybrid_search import hybrid_search_ids

ACTIVE = ("queued", "processing")


class DocumentRepository:
    def __init__(self, db: AsyncSession) -> None:
        self._db = db

    # -- documents

    async def get(self, document_id: uuid.UUID, *, lock: bool = False) -> Document | None:
        statement = select(Document).where(Document.id == document_id)
        if lock:
            statement = statement.with_for_update().execution_options(populate_existing=True)
        return (await self._db.execute(statement)).scalar_one_or_none()

    async def create_once(self, **values) -> bool:
        """False when the id is taken; waits for a concurrent insert of the same id."""
        result = await self._db.execute(
            pg_insert(Document).values(**values).on_conflict_do_nothing(index_elements=[Document.id])
            .returning(Document.id))
        return result.scalar_one_or_none() is not None

    async def count_active(self, user_id: uuid.UUID, *, alive_after: datetime) -> int:
        return (await self._db.execute(select(func.count()).select_from(Document).where(
            Document.user_id == user_id, Document.status.in_(ACTIVE),
            Document.updated_at >= alive_after))).scalar_one()

    async def list_for_user(self, user_id: uuid.UUID, *, now: datetime, limit: int,
                            offset: int) -> tuple[list[Document], int]:
        mine = (Document.user_id == user_id, Document.expires_at > now)
        rows = (await self._db.execute(
            select(Document).where(*mine).order_by(Document.created_at.desc(), Document.id.desc())
            .limit(limit).offset(offset))).scalars().all()
        total = (await self._db.execute(select(func.count()).select_from(Document).where(*mine))).scalar_one()
        return list(rows), total

    async def lock_expired(self, *, now: datetime, dead_before: datetime) -> list[Document]:
        """Expired documents that no worker can still be preparing."""
        return list((await self._db.execute(select(Document).where(
            Document.expires_at <= now,
            or_(Document.status.not_in(ACTIVE), Document.updated_at < dead_before),
        ).with_for_update(skip_locked=True))).scalars())

    async def delete(self, document_id: uuid.UUID) -> None:
        """Its chunks and questions go with it (ON DELETE CASCADE)."""
        await self._db.execute(delete(Document).where(Document.id == document_id))

    # -- chunks

    async def add_chunks(self, document_id: uuid.UUID, chunks: list[tuple[int, str]]) -> None:
        await self._db.execute(insert(DocumentChunk), [
            {"id": uuid.uuid4(), "document_id": document_id, "position": position, "page": page, "chunk_text": text}
            for position, (page, text) in enumerate(chunks)])

    async def next_without_embedding(self, document_id: uuid.UUID, limit: int) -> list[tuple[uuid.UUID, str]]:
        rows = await self._db.execute(
            select(DocumentChunk.id, DocumentChunk.chunk_text)
            .where(DocumentChunk.document_id == document_id, DocumentChunk.embedding.is_(None))
            .order_by(DocumentChunk.position).limit(limit))
        return [tuple(row) for row in rows.all()]

    async def save_embeddings(self, vectors: list[tuple[uuid.UUID, list[float]]]) -> None:
        await self._db.execute(update(DocumentChunk), [
            {"id": chunk_id, "embedding": vector} for chunk_id, vector in vectors])

    async def count_embedded(self, document_id: uuid.UUID) -> int:
        return (await self._db.execute(select(func.count()).select_from(DocumentChunk).where(
            DocumentChunk.document_id == document_id, DocumentChunk.embedding.is_not(None)))).scalar_one()

    async def texts(self, document_id: uuid.UUID,
                    pages: tuple[int, int] | None = None) -> list[tuple[int, str]]:
        """(page, text) of every chunk in reading order, or of a range of pages."""
        statement = select(DocumentChunk.page, DocumentChunk.chunk_text).where(
            DocumentChunk.document_id == document_id)
        if pages is not None:
            statement = statement.where(DocumentChunk.page.between(*pages))
        return [tuple(row) for row in (await self._db.execute(statement.order_by(DocumentChunk.position))).all()]

    async def search(self, document_id: uuid.UUID, embedding: list[float], question: str, *,
                     top_k: int) -> list[tuple[int, str]]:
        """(page, text) of the best matching chunks, best first."""
        ids = await hybrid_search_ids(self._db, "document_chunks", document_id, embedding, question, top_k=top_k)
        if not ids:
            return []
        rows = (await self._db.execute(select(
            DocumentChunk.id, DocumentChunk.page, DocumentChunk.chunk_text).where(DocumentChunk.id.in_(ids)))).all()
        found = {row[0]: (row[1], row[2]) for row in rows}
        return [found[chunk_id] for chunk_id in ids if chunk_id in found]

    # -- questions

    async def add_question(self, document_id: uuid.UUID, question: str, answer: str) -> DocumentQuestion:
        row = DocumentQuestion(document_id=document_id, question=question, answer=answer)
        self._db.add(row)
        await self._db.flush()
        await self._db.refresh(row)
        return row

    async def list_questions(self, document_id: uuid.UUID, *, limit: int,
                             offset: int) -> tuple[list[DocumentQuestion], int]:
        rows = (await self._db.execute(
            select(DocumentQuestion).where(DocumentQuestion.document_id == document_id)
            .order_by(DocumentQuestion.created_at.desc(), DocumentQuestion.id.desc())
            .limit(limit).offset(offset))).scalars().all()
        total = (await self._db.execute(select(func.count()).select_from(DocumentQuestion).where(
            DocumentQuestion.document_id == document_id))).scalar_one()
        return list(rows), total
