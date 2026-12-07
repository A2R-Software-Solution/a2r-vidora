"""Uploaded video/audio files as an analysis source.

Two calls: create() opens a resumable upload straight to Cloud Storage, and
submit() turns the finished upload into a normal video job (same credits,
same pipeline after the audio is extracted)."""
from __future__ import annotations

import re
import unicodedata
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import PurePath

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.integration import upload_storage
from app.middleware.logging import logger
from app.models.video_model import Video, VideoStatus
from app.models.video_upload_model import VideoUpload
from app.repository.video_repository import VideoRepository
from app.services.credit_service import CreditOwner, CreditService, InsufficientCreditsError

# Chosen by extension: browsers often send no type (or a wrong one) for
# .mkv/.m4a, and the stored type is ours, not the client's.
VIDEO_TYPES = {
    "mp4": "video/mp4", "m4v": "video/x-m4v", "mov": "video/quicktime", "webm": "video/webm",
    "mkv": "video/x-matroska", "avi": "video/x-msvideo", "3gp": "video/3gpp",
}
AUDIO_TYPES = {
    "mp3": "audio/mpeg", "m4a": "audio/mp4", "aac": "audio/aac", "wav": "audio/wav",
    "ogg": "audio/ogg", "opus": "audio/ogg", "flac": "audio/flac",
}
# Uploads opened but not yet submitted, per user, so storage cannot be filled.
MAX_PENDING_UPLOADS = 3


def file_kind(filename: str) -> tuple[str, str, str]:
    """(extension, kind, content type) for an accepted file name."""
    extension = PurePath(filename).suffix.lower().lstrip(".")
    if extension in VIDEO_TYPES:
        return extension, "video", VIDEO_TYPES[extension]
    if extension in AUDIO_TYPES:
        return extension, "audio", AUDIO_TYPES[extension]
    raise HTTPException(422, {"code": "UNSUPPORTED_FILE",
                              "message": "This file type is not supported. Upload a video or audio file."})


def max_bytes(kind: str) -> int:
    return settings.upload_max_video_bytes if kind == "video" else settings.upload_max_audio_bytes


def clean_filename(filename: str) -> str:
    """A display name without folders or control characters."""
    name = PurePath(filename.replace("\\", "/")).name
    name = "".join(ch for ch in unicodedata.normalize("NFC", name) if unicodedata.category(ch)[0] != "C")
    name = re.sub(r"\s+", " ", name).strip()
    return (name or "upload")[:200]


def title_for(filename: str) -> str:
    stem = PurePath(filename).stem.strip()
    return (stem or filename)[:300]


class VideoUploadService:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def create(self, owner: CreditOwner, *, filename: str, size_bytes: int,
                     duration_seconds: int | None, origin: str,
                     purpose: str = "analyze") -> tuple[VideoUpload, str]:
        """The upload row and the session URL the browser sends the file to
        (not stored: only the uploader gets it)."""
        filename = clean_filename(filename)
        extension, kind, content_type = file_kind(filename)
        if purpose == "reels" and kind != "video":
            raise HTTPException(422, {"code": "REELS_NEED_VIDEO",
                                      "message": "Reels need a video file. Upload a video instead of audio."})
        if size_bytes > max_bytes(kind):
            raise HTTPException(413, {"code": "FILE_TOO_LARGE",
                                      "message": f"This {kind} file is larger than the upload limit."})

        credits = CreditService(self.db)
        summary = await credits.ensure_available(owner)
        if duration_seconds is not None:
            # The browser's reading; the worker checks the real length again.
            if duration_seconds > settings.max_video_duration_seconds:
                raise HTTPException(422, {"code": "video_duration_limit",
                                          "message": "This file is longer than the analysis limit."})
            needed = -(-duration_seconds // 60)
            if needed > summary.available:
                raise InsufficientCreditsError(needed, summary.available)

        now = datetime.now(timezone.utc)
        pending = (await self.db.execute(select(func.count()).select_from(VideoUpload).where(
            VideoUpload.user_id == owner.user_id, VideoUpload.submitted_at.is_(None),
            VideoUpload.expires_at > now))).scalar_one()
        if pending >= MAX_PENDING_UPLOADS:
            raise HTTPException(429, {"code": "TOO_MANY_UPLOADS",
                                      "message": "Finish or cancel your other uploads first."})

        upload_id = uuid.uuid4()
        object_name = f"uploads/{owner.user_id}/{upload_id}.{extension}"
        upload_url = await upload_storage.start_upload(object_name, content_type=content_type,
                                                       size=size_bytes, origin=origin)
        upload = VideoUpload(
            id=upload_id, user_id=owner.user_id, object_name=object_name, filename=filename,
            content_type=content_type, kind=kind, size_bytes=size_bytes, purpose=purpose, rights_confirmed_at=now,
            expires_at=now + timedelta(hours=settings.upload_session_hours),
        )
        self.db.add(upload)
        await self.db.commit()
        logger.info("video_upload_started upload_id=%s kind=%s size_bytes=%s", upload_id, kind, size_bytes)
        return upload, upload_url

    async def _owned(self, upload_id: uuid.UUID, owner: CreditOwner, *, lock: bool = False) -> VideoUpload:
        stmt = select(VideoUpload).where(VideoUpload.id == upload_id)
        if lock:
            stmt = stmt.with_for_update()
        upload = (await self.db.execute(stmt)).scalar_one_or_none()
        if upload is None or upload.user_id != owner.user_id:
            raise HTTPException(404, "Upload not found.")
        return upload

    async def submit(self, upload_id: uuid.UUID, owner: CreditOwner) -> tuple[Video, bool]:
        """The video for a finished upload; created (True) only on the first submit."""
        upload = await self._owned(upload_id, owner, lock=True)
        repo = VideoRepository(self.db)
        if upload.submitted_at is not None:
            await self.db.commit()
            video = await repo.get_by_id(upload.id)
            if video is None:
                raise HTTPException(410, "This upload has expired. Please upload the file again.")
            return video, False
        now = datetime.now(timezone.utc)
        if upload.expires_at <= now:
            await self.db.commit()
            raise HTTPException(410, "This upload has expired. Please upload the file again.")

        size = await upload_storage.uploaded_size(upload.object_name)
        if size is None:
            await self.db.commit()
            raise HTTPException(409, {"code": "UPLOAD_INCOMPLETE",
                                      "message": "The file has not finished uploading yet."})
        if size != upload.size_bytes:
            # Cloud Storage enforces the declared size, so this is unexpected.
            logger.error("video_upload_size_mismatch upload_id=%s declared=%s stored=%s",
                         upload.id, upload.size_bytes, size)
            await self.db.commit()
            raise HTTPException(422, "The uploaded file is incomplete. Please upload it again.")

        # Cost is known after the worker reads the real duration; it reserves then.
        priority = (await CreditService(self.db).ensure_available(owner)).is_paid
        retention = settings.paid_retention_hours if priority else settings.video_retention_hours
        # A Reels upload keeps its file for reels; the same window for paid and free.
        reels = upload.purpose == "reels"
        created = await repo.create_once(
            upload.id, user_id=owner.user_id, priority=priority, source_type="upload",
            upload_object=upload.object_name, title=title_for(upload.filename),
            purpose=upload.purpose, expires_at=now + timedelta(hours=retention),
            upload_file_expires_at=now + timedelta(hours=settings.upload_reels_file_hours) if reels else None,
        )
        upload.submitted_at = now
        await self.db.commit()
        video = await repo.get_by_id(upload.id)
        return video, created

    async def cancel(self, upload_id: uuid.UUID, owner: CreditOwner) -> None:
        """Drops an upload that was never submitted, and its file."""
        upload = await self._owned(upload_id, owner, lock=True)
        if upload.submitted_at is not None:
            await self.db.commit()
            raise HTTPException(409, "This upload is already being analysed.")
        await upload_storage.delete(upload.object_name)
        await self.db.delete(upload)
        await self.db.commit()

    async def purge_expired(self, *, now: datetime | None = None) -> int:
        """Unsubmitted uploads past their window, and files of failed analyses.

        A failed video keeps its file while Cloud Tasks may still retry it;
        stale_processing_seconds is longer than any retry window."""
        now = now or datetime.now(timezone.utc)
        removed = 0
        abandoned = (await self.db.execute(select(VideoUpload).where(
            VideoUpload.submitted_at.is_(None), VideoUpload.expires_at <= now))).scalars().all()
        for upload in abandoned:
            await upload_storage.delete(upload.object_name)
            await self.db.delete(upload)
            removed += 1
        # Submitted uploads are only bookkeeping once their window has passed.
        old = (await self.db.execute(select(VideoUpload).where(
            VideoUpload.submitted_at.is_not(None), VideoUpload.expires_at <= now))).scalars().all()
        for upload in old:
            await self.db.delete(upload)

        cutoff = now - timedelta(seconds=settings.stale_processing_seconds)
        finished = (Video.status != VideoStatus.PROCESSING) & (Video.processing_updated_at < cutoff)
        # A completed Reels upload keeps its file until its own window ends.
        # (Spelled out for NULL: a NULL here would also drop the row from the "finished" branch.)
        kept = ((Video.status == VideoStatus.COMPLETED) & Video.upload_file_expires_at.is_not(None)
                & (Video.upload_file_expires_at > now))
        leftover = (await self.db.execute(select(Video).where(
            Video.upload_object.is_not(None),
            # A kept file that expired goes, but never while it is still being analysed.
            (Video.expires_at <= now) | (finished & ~kept)
            | ((Video.upload_file_expires_at <= now) & (Video.status != VideoStatus.PROCESSING)),
        ))).scalars().all()
        for video in leftover:
            await upload_storage.delete(video.upload_object)
            video.upload_object = None
            removed += 1
        await self.db.commit()
        logger.info("video_uploads_purged count=%s", removed)
        return removed
