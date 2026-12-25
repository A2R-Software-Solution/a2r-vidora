from fastapi import Request, Response

from app.core.rate_limit import limiter
from app.schemas.site_theme_schema import SiteThemeResponse
from app.services import site_theme_service
from app.utils.router_config import create_router

router = create_router(prefix="/site-theme", tags=["Site theme"])


@router.get("", response_model=SiteThemeResponse)
@limiter.limit("60/minute")
async def current_site_theme(request: Request, response: Response):
    """The festival theme every visitor sees now, or null."""
    response.headers["Cache-Control"] = "public, max-age=60"
    return {"theme": await site_theme_service.current_theme()}
