"""A user's own videos with their Reels, for the My library page. Read-only."""
import uuid
from collections import defaultdict
from datetime import datetime, timezone

from sqlalchemy import select

from app.models.short_model import Short
from app.models.video_model import VideoStatus
from app.repository.video_repository import VideoRepository
from app.schemas.library_schema import LibraryItem, LibraryResponse
from app.schemas.short_schema import ShortResponse
from app.schemas.video_schema import VideoResponse
from app.services.short_service import ShortService
from app.services.video_service import VideoService


class LibraryService:
    def __init__(self, db):
        self.db = db

    async def page(self, user_id: uuid.UUID, *, limit: int, offset: int) -> LibraryResponse:
        now = datetime.now(timezone.utc)
        videos, total = await VideoRepository(self.db).list_unexpired_by_user(
            user_id, now=now, limit=limit, offset=offset)
        reels = await self._reels([video.id for video in videos], now)
        return LibraryResponse(
            items=[LibraryItem(video=self._video(video, now), reels=reels[video.id]) for video in videos],
            total=total, limit=limit, offset=offset)

    async def _reels(self, video_ids, now) -> dict[uuid.UUID, list[ShortResponse]]:
        """The unexpired Reels of these videos in one query, newest first."""
        reels = defaultdict(list)
        if video_ids:
            jobs = (await self.db.execute(
                select(Short)
                .where(Short.video_id.in_(video_ids), Short.expires_at > now, Short.status != "expired")
                .order_by(Short.created_at.desc(), Short.id.desc()))).scalars()
            for job in jobs:
                reels[job.video_id].append(self._reel(job, now))
        return reels

    # A dead job is only shown as failed, as opening the video would mark it. This
    # list must not lock or write rows that a worker may be updating.
    @staticmethod
    def _video(video, now) -> VideoResponse:
        shown = VideoResponse.model_validate(video)
        return (shown.model_copy(update={"status": VideoStatus.FAILED})
                if VideoService.is_stale(video, now) else shown)

    @staticmethod
    def _reel(job, now) -> ShortResponse:
        shown = ShortResponse.model_validate(job)
        return (shown.model_copy(update={"status": "failed", "error_code": "JOB_TIMED_OUT"})
                if ShortService.is_stalled(job, now) else shown)
