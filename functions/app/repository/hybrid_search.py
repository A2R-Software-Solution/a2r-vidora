"""Semantic + keyword search inside one video or one document."""
from __future__ import annotations

import uuid

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings

# Table and owner column are fixed here, never taken from input.
_SOURCES = {"transcript_chunks": "video_id", "document_chunks": "document_id"}


async def hybrid_search_ids(db: AsyncSession, table: str, owner_id: uuid.UUID, query_embedding: list[float],
                            query_text: str, *, top_k: int) -> list[uuid.UUID]:
    """
    Combines pgvector semantic search and Postgres full-text search via
    Reciprocal Rank Fusion, so the two signals need no manual weights.
    Returns chunk ids, best first, of this one owner only.
    """
    owner = _SOURCES[table]
    candidate_pool = max(top_k * settings.retrieval_candidate_multiplier, settings.retrieval_min_candidates)
    sql = text(
        f"""
        with semantic as (
            select id, row_number() over (
                order by embedding <=> :query_embedding
            ) as rank
            from {table}
            where {owner} = :owner_id
            order by embedding <=> :query_embedding
            limit :candidate_pool
        ),
        -- plainto_tsquery ANDs every content word, so a natural-language
        -- question matched no chunk almost every time. Re-join the same
        -- stemmed terms with OR and let ts_rank order by how many match.
        lexical_query as (
            select replace(
                plainto_tsquery('english', :query_text)::text, ' & ', ' | '
            )::tsquery as tsq
        ),
        keyword as (
            select id, row_number() over (
                order by ts_rank(search_vector, lexical_query.tsq) desc
            ) as rank
            from {table}, lexical_query
            where {owner} = :owner_id
              and search_vector @@ lexical_query.tsq
            order by ts_rank(search_vector, lexical_query.tsq) desc
            limit :candidate_pool
        ),
        fused as (
            select
                coalesce(semantic.id, keyword.id) as id,
                (1.0 / (:rrf_k + coalesce(semantic.rank, :candidate_pool + 1)))
                + (1.0 / (:rrf_k + coalesce(keyword.rank, :candidate_pool + 1))) as score
            from semantic
            full outer join keyword on semantic.id = keyword.id
        )
        select id from fused order by score desc limit :top_k
        """
    )
    result = await db.execute(sql, {
        "owner_id": owner_id,
        "query_embedding": str(query_embedding),
        "query_text": query_text,
        "candidate_pool": candidate_pool,
        "rrf_k": settings.retrieval_rrf_k,
        "top_k": top_k,
    })
    return [row[0] for row in result.all()]
