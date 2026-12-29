from fastapi import Depends, HTTPException, Query, Request, Response

from app.core.rate_limit import SIGN_IN_REQUIRED, limiter, rate_limit_user
from app.deps import get_db
from app.schemas.library_schema import LibraryResponse
from app.services.library_service import LibraryService
from app.utils.router_config import create_router

router = create_router(prefix="/library", tags=["Library"])


@router.get("", response_model=LibraryResponse)
@limiter.limit("50/minute")
async def get_library(request: Request, response: Response,
                      limit: int = Query(20, ge=1, le=50), offset: int = Query(0, ge=0, le=100_000),
                      db=Depends(get_db), user_id=Depends(rate_limit_user)):
    """The caller's own unexpired videos, newest first, each with its Reels."""
    if user_id is None:
        raise HTTPException(401, SIGN_IN_REQUIRED)
    return await LibraryService(db).page(user_id, limit=limit, offset=offset)
