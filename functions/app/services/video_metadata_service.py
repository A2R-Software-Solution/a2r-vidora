from __future__ import annotations

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.integration.metadata_client import generate_metadata
from app.pipeline.short_renderer import caption_cues
from app.repository.transcript_chunk_repository import TranscriptChunkRepository
from app.schemas.video_metadata_schema import VideoMetadataRequest, VideoMetadataResponse
from app.services.video_service import VideoService


class VideoMetadataService:
    """Titles, description and hashtags for posting a video or one reel. Nothing is stored."""

    def __init__(self, db: AsyncSession) -> None:
        self._video_service = VideoService(db)
        self._chunk_repo = TranscriptChunkRepository(db)

    async def generate(self, video_id: uuid.UUID, payload: VideoMetadataRequest, *,
                       user_id: uuid.UUID | None) -> VideoMetadataResponse:
        video = await self._video_service.get_for_user(video_id, user_id=user_id)
        self._video_service.ensure_ready_for_qa(video)
        reel = payload.start_time is not None
        if reel:
            if payload.end_time > (video.duration or 0):
                raise ValueError("Clip exceeds the video duration.")
            chunks = await self._chunk_repo.find_in_time_range(
                video_id, payload.start_time, payload.end_time, with_word_timings=True)
            # Chunks reach past the reel on both sides; its captions are exactly what it says.
            texts = [cue["text"] for cue in caption_cues(chunks, payload.start_time, payload.end_time)]
            texts = [" ".join(texts)]
        else:
            texts = [chunk.chunk_text for chunk in await self._chunk_repo.list_by_video(video_id)]
        if not any(text.strip() for text in texts):
            raise ValueError("This range has no transcript." if reel else "This video has no transcript.")
        result = await generate_metadata(texts, title=video.title, summary=None if reel else video.summary,
                                         reel=reel, language=payload.language)
        return VideoMetadataResponse(**result)
