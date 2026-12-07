"""Analysis of a file the user uploads instead of a YouTube link."""
import uuid

from fastapi import Depends, Header, HTTPException, Request, Response

from app.core.config import settings
from app.core.rate_limit import credit_owner_for, limiter, rate_limit_user
from app.core.recaptcha import verify_recaptcha
from app.deps import get_db
from app.integration.video_tasks import enqueue_video_processing
from app.middleware.logging import logger
from app.models.video_model import VideoStatus
from app.schemas.video_schema import VideoResponse, VideoUploadCreate, VideoUploadStarted
from app.services.video_service import VideoService
from app.services.video_upload_service import AUDIO_TYPES, VIDEO_TYPES, VideoUploadService
from app.utils.router_config import create_router

router = create_router(prefix="/videos/uploads", tags=["Video uploads"])


def _enabled() -> bool:
    return settings.uploads_enabled and bool(settings.upload_bucket)


def _ensure_enabled() -> None:
    if not settings.ai_enabled:
        raise HTTPException(503, "AI processing is temporarily paused.")
    if not _enabled():
        raise HTTPException(503, "File uploads are not available yet.")


@router.get("/limits")
@limiter.limit("60/minute")
async def upload_limits(request: Request, response: Response):
    """What the upload box needs before a file is picked."""
    return {
        "enabled": _enabled(),
        "max_video_bytes": settings.upload_max_video_bytes,
        "max_audio_bytes": settings.upload_max_audio_bytes,
        "max_duration_seconds": settings.max_video_duration_seconds,
        "video_extensions": sorted(VIDEO_TYPES),
        "audio_extensions": sorted(AUDIO_TYPES),
    }


@router.post("", response_model=VideoUploadStarted, status_code=201)
@limiter.limit("10/hour")
async def start_upload(request: Request, response: Response, payload: VideoUploadCreate,
                       recaptcha_token: str | None = Header(default=None, alias="X-Recaptcha-Token"),
                       db=Depends(get_db), user_id=Depends(rate_limit_user)):
    _ensure_enabled()
    owner = credit_owner_for(request, user_id)
    # The upload session answers CORS only for this origin, so it must be ours.
    origin = request.headers.get("origin")
    if origin not in settings.cors_origins:
        raise HTTPException(403, "Uploads must start from the Vidora website.")
    await verify_recaptcha(recaptcha_token, expected_action="upload_video")
    upload, upload_url = await VideoUploadService(db).create(
        owner, filename=payload.filename, size_bytes=payload.size_bytes,
        duration_seconds=payload.duration_seconds, origin=origin, purpose=payload.purpose)
    return VideoUploadStarted(upload_id=upload.id, upload_url=upload_url, kind=upload.kind,
                              content_type=upload.content_type, size_bytes=upload.size_bytes,
                              expires_at=upload.expires_at)


@router.post("/{upload_id}/submit", response_model=VideoResponse)
@limiter.limit(f"{settings.submit_limit}/{settings.submit_window_seconds} seconds")
async def submit_upload(request: Request, response: Response, upload_id: uuid.UUID,
                        db=Depends(get_db), user_id=Depends(rate_limit_user)):
    """Starts the analysis of a finished upload. Repeating it is safe."""
    _ensure_enabled()
    owner = credit_owner_for(request, user_id)
    video, created = await VideoUploadService(db).submit(upload_id, owner)
    if not created:
        if video.status == VideoStatus.FAILED:
            raise HTTPException(409, "This upload could not be analysed. Please upload the file again.")
        return VideoResponse.model_validate(video)
    try:
        await enqueue_video_processing(video.id, None, priority=video.priority)
    except Exception as exc:
        logger.exception("video_enqueue_failed video_id=%s", video.id)
        await VideoService(db).mark_failed(video)
        raise HTTPException(503, "Video processing queue is temporarily unavailable.") from exc
    return VideoResponse.model_validate(video)


@router.delete("/{upload_id}", status_code=204)
@limiter.limit("30/minute")
async def cancel_upload(request: Request, response: Response, upload_id: uuid.UUID,
                        db=Depends(get_db), user_id=Depends(rate_limit_user)):
    """The user gave up before submitting: free the slot and delete the file."""
    await VideoUploadService(db).cancel(upload_id, credit_owner_for(request, user_id))
    return Response(status_code=204)
