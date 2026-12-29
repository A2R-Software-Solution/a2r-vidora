import asyncio
import tempfile
import uuid
from datetime import datetime, timezone
from sqlalchemy import select
from app.core.config import settings
from app.db.session import AsyncSessionLocal
from app.models.short_model import Short
from app.models.video_model import Video
from app.repository.transcript_chunk_repository import TranscriptChunkRepository
from app.pipeline.short_renderer import render_short, render_upload_short
from app.integration import short_storage, upload_storage
from app.middleware.logging import logger
from app.services.credit_service import CreditService, short_reservation_key


async def _finish_credits(short_id, attempt_id, *, succeeded: bool, reason: str | None = None) -> None:
    """Settles or refunds this attempt's hold. A failure here is only logged:
    the cleanup job reconciles any hold left open."""
    try:
        async with AsyncSessionLocal() as db:
            credits = CreditService(db)
            hold = await credits.reservation_id(short_reservation_key(short_id, attempt_id))
            if hold is None:
                return
            if succeeded:
                await credits.settle(hold)
            else:
                await credits.finish_failed(hold, reason=reason)
    except Exception:
        logger.exception("short_credit_finish_failed short_id=%s", short_id)


async def process_short(short_id, attempt_id):
    short_id, attempt_id = uuid.UUID(short_id), uuid.UUID(attempt_id)
    async with AsyncSessionLocal() as db:
        job = (await db.execute(select(Short).where(Short.id == short_id).with_for_update())).scalar_one_or_none()
        if not job or job.attempt_id != attempt_id or job.status != "queued":
            return
        if job.expires_at <= datetime.now(timezone.utc):
            job.status = "expired"
            await db.commit()
            await _finish_credits(short_id, attempt_id, succeeded=False, reason="expired")
            return
        job.status, job.updated_at = "rendering", datetime.now(timezone.utc)
        video = await db.get(Video, job.video_id)
        chunks = await TranscriptChunkRepository(db).find_in_time_range(
            job.video_id, job.start_time, job.end_time, with_word_timings=True)
        url, start, end, options = video.youtube_url, job.start_time, job.end_time, job.options
        # A Reels-page upload: cut from its kept file (gone once it expires).
        from_upload, upload_object = video.source_type == "upload", video.upload_object
        await db.commit()
    object_name = f"shorts/{short_id}/{attempt_id}.mp4"
    try:
        with tempfile.TemporaryDirectory(prefix="vidora_short_") as directory:
            if from_upload:
                if not upload_object:
                    raise RuntimeError("The uploaded video is no longer kept.")
                source = await upload_storage.signed_read_url(
                    upload_object, valid_for=settings.shorts_timeout_seconds + 300)
                path = await asyncio.to_thread(render_upload_short, source, start, end, chunks, directory, options)
            else:
                path = await asyncio.to_thread(render_short, url, start, end, chunks, directory, options)
            await short_storage.upload(object_name, path)
        async with AsyncSessionLocal() as db:
            job = (await db.execute(select(Short).where(Short.id == short_id).with_for_update())).scalar_one_or_none()
            if not job or job.attempt_id != attempt_id or job.status != "rendering" or job.expires_at <= datetime.now(timezone.utc):
                await short_storage.delete(object_name)
                return
            job.status, job.object_name, job.updated_at = "completed", object_name, datetime.now(timezone.utc)
            await db.commit()
        await _finish_credits(short_id, attempt_id, succeeded=True)
    except Exception:
        logger.exception("short_render_failed short_id=%s", short_id)
        # Delete partial uploads; failed attempts are refunded below.
        try:
            await short_storage.delete(object_name)
        except Exception:
            logger.exception("short_upload_cleanup_failed short_id=%s", short_id)
        async with AsyncSessionLocal() as db:
            job = (await db.execute(select(Short).where(Short.id == short_id).with_for_update())).scalar_one_or_none()
            if job and job.attempt_id == attempt_id and job.status == "rendering":
                job.status, job.error_code = "failed", "RENDER_FAILED"
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
        await _finish_credits(short_id, attempt_id, succeeded=False, reason="RENDER_FAILED")
