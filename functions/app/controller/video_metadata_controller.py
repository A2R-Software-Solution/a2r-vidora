import uuid

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.rate_limit import rate_limit_user
from app.deps import get_db
from app.integration.groq_client import GroqRequestError
from app.schemas.video_metadata_schema import VideoMetadataRequest, VideoMetadataResponse
from app.services.video_metadata_service import VideoMetadataService
from app.services.video_service import VideoAccessDeniedError, VideoExpiredError, VideoNotFoundError


async def create_metadata(
    video_id: uuid.UUID,
    payload: VideoMetadataRequest,
    db: AsyncSession = Depends(get_db),
    user_id: uuid.UUID | None = Depends(rate_limit_user),
    *, request: Request, response: Response,
) -> VideoMetadataResponse:
    if not settings.ai_enabled:
        raise HTTPException(status_code=503, detail="AI processing is temporarily paused.")
    try:
        return await VideoMetadataService(db).generate(video_id, payload, user_id=user_id)
    except VideoNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Video not found.") from exc
    except VideoExpiredError as exc:
        raise HTTPException(status_code=410, detail="Video expired.") from exc
    except VideoAccessDeniedError as exc:
        raise HTTPException(status_code=403, detail="Video access denied.") from exc
    except GroqRequestError as exc:
        raise HTTPException(status_code=503, detail="Titles and hashtags are temporarily unavailable.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
