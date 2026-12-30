from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware

from slowapi.errors import RateLimitExceeded
from app.core.rate_limit import limiter, rate_limit_exceeded
from app.routes.health_routes import router as health_router
from app.core.config import settings
from app.deps import AccountBannedError
from app.middleware.logging import logger, setup_logging
from app.routes.user_routes import router as user_router
from app.routes.video_routes import router as video_router
from app.routes.video_upload_routes import router as video_upload_router
from app.routes.qa_log_routes import router as qa_log_router
from app.routes.short_suggestion_routes import router as short_suggestion_router
from app.routes.video_metadata_routes import router as video_metadata_router
from app.routes.short_routes import router as short_router
from app.routes.short_preset_routes import router as short_preset_router
from app.routes.library_routes import router as library_router
from app.routes.audio_merge_routes import router as audio_merge_router
from app.routes.media_download_routes import router as media_download_router
from app.routes.document_routes import router as document_router
from app.routes.pdf_edit_routes import router as pdf_edit_router
from app.routes.credit_routes import router as credit_router
from app.routes.billing_routes import router as billing_router
from app.routes.admin_routes import router as admin_router
from app.routes.site_theme_routes import router as site_theme_router
from app.services.credit_service import ChatLimitError, InsufficientCreditsError


@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging()
    logger.info(f"Starting {settings.app_name} ({settings.environment})")
    yield
    logger.info("Shutting down")


app = FastAPI(title=settings.app_name, lifespan=lifespan)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"],
)

app.include_router(health_router)
app.include_router(user_router)
app.include_router(video_router)
app.include_router(video_upload_router)
app.include_router(qa_log_router)
app.include_router(short_suggestion_router)
app.include_router(video_metadata_router)
app.include_router(short_router)
app.include_router(short_preset_router)
app.include_router(library_router)
app.include_router(audio_merge_router)
app.include_router(media_download_router)
app.include_router(document_router)
app.include_router(pdf_edit_router)
app.include_router(credit_router)
app.include_router(billing_router)
app.include_router(admin_router)
app.include_router(site_theme_router)


@app.exception_handler(InsufficientCreditsError)
async def insufficient_credits(request: Request, exc: InsufficientCreditsError) -> JSONResponse:
    return JSONResponse(status_code=402, content={
        "detail": "Not enough credits for this request.", "code": "insufficient_credits",
        "needed": exc.needed, "available": exc.available,
    })


@app.exception_handler(AccountBannedError)
async def account_banned(request: Request, exc: AccountBannedError) -> JSONResponse:
    reason = exc.reason or "Please contact support."
    return JSONResponse(status_code=403, content={
        "detail": f"Your account has been suspended. {reason}", "code": "account_banned", "reason": reason,
    })


@app.exception_handler(ChatLimitError)
async def chat_limit_reached(request: Request, exc: ChatLimitError) -> JSONResponse:
    return JSONResponse(status_code=429, content={
        "detail": "Daily question limit reached. It resets at midnight IST.",
        "code": "daily_question_limit", "limit": exc.limit,
    })


@app.exception_handler(Exception)
async def report_unhandled_exception(request: Request, exc: Exception) -> JSONResponse:
    """Emit one safe, searchable event for unexpected API failures.

    Cloud Monitoring alerts on this event and on 5xx request logs.  Do not log
    request bodies here: video URLs, credentials and other user input must not
    be copied into operational alert emails.
    """
    logger.exception(
        "unhandled_request_error method=%s path=%s error_type=%s",
        request.method,
        request.url.path,
        type(exc).__name__,
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected server error occurred."},
    )
