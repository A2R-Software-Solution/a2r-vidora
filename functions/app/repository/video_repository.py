from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.video_model import Video, VideoStatus


class VideoRepository:
    """Encapsulates all SQL access for the `videos` table."""

    def __init__(self, db: AsyncSession) -> None:
        self._db = db

    async def get_by_id(self, video_id: uuid.UUID) -> Video | None:
        result = await self._db.execute(select(Video).where(Video.id == video_id))
        return result.scalar_one_or_none()

    async def create_once(self, video_id: uuid.UUID, **values) -> bool:
        """Only the insert winner may start expensive processing, across instances."""
        result = await self._db.execute(
            insert(Video).values(id=video_id, status=VideoStatus.PROCESSING, **values)
            .on_conflict_do_nothing(index_elements=[Video.id]).returning(Video.id)
        )
        return result.scalar_one_or_none() is not None

    async def fail_stale(self, video_id: uuid.UUID, before: datetime) -> None:
        await self._db.execute(update(Video).where(
            Video.id == video_id, Video.status == VideoStatus.PROCESSING,
            Video.processing_updated_at < before,
            Video.processing_stage != "waiting_for_quota",
        ).values(status=VideoStatus.FAILED))

    async def list_by_user(self, user_id: uuid.UUID) -> list[Video]:
        result = await self._db.execute(
            select(Video).where(Video.user_id == user_id).order_by(Video.created_at.desc())
        )
        return list(result.scalars().all())

    async def list_unexpired_by_user(self, user_id: uuid.UUID, *, now: datetime,
                                     limit: int, offset: int) -> tuple[list[Video], int]:
        """One page of the user's own videos, newest first, and how many there are."""
        mine = (Video.user_id == user_id, Video.expires_at > now)
        total = (await self._db.execute(select(func.count()).select_from(Video).where(*mine))).scalar_one()
        result = await self._db.execute(
            select(Video).where(*mine)
            # The id breaks ties, so no video repeats or goes missing between pages.
            .order_by(Video.created_at.desc(), Video.id.desc()).limit(limit).offset(offset)
        )
        return list(result.scalars().all()), total

    async def find_reusable_completed(self, youtube_id: str, *, now: datetime) -> Video | None:
        """Return a still-retained completed analysis of the same public video."""
        result = await self._db.execute(
            select(Video)
            .where(
                Video.youtube_id == youtube_id,
                Video.status == VideoStatus.COMPLETED,
                Video.expires_at > now,
            )
            .order_by(Video.created_at.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def create(
        self,
        *,
        user_id: uuid.UUID | None,
        youtube_id: str,
        youtube_url: str,
        expires_at: datetime,
    ) -> Video:
        video = Video(
            user_id=user_id,
            youtube_id=youtube_id,
            youtube_url=youtube_url,
            status=VideoStatus.PROCESSING,
            expires_at=expires_at,
        )
        self._db.add(video)
        await self._db.flush()
        await self._db.refresh(video)
        return video

    async def update_metadata(
        self, video: Video, *, title: str | None, duration: int | None
    ) -> Video:
        video.title = title
        video.duration = duration
        await self._db.flush()
        await self._db.refresh(video)
        return video

    async def update_status(self, video: Video, status: VideoStatus) -> Video:
        video.status = status
        await self._db.flush()
        await self._db.refresh(video)
        return video

    async def update_summary(self, video: Video, summary: str) -> Video:
        video.summary = summary
        await self._db.flush()
        await self._db.refresh(video)
        return video

    async def update_progress(self, video: Video, *, stage: str, total_chunks: int | None = None,
                              completed_chunks: int | None = None) -> Video:
        video.processing_stage = stage
        video.processing_updated_at = datetime.now(timezone.utc)
        if total_chunks is not None:
            video.processing_total_chunks = total_chunks
        if completed_chunks is not None:
            video.processing_completed_chunks = completed_chunks
        await self._db.flush()
        await self._db.refresh(video)
        return video

    async def delete(self, video: Video) -> None:
        await self._db.delete(video)
        await self._db.flush()

    async def list_expired(self, *, before: datetime) -> list[Video]:
        result = await self._db.execute(select(Video).where(Video.expires_at < before))
        return list(result.scalars().all())
