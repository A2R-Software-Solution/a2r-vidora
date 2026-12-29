import asyncio
import os
import uuid

from firebase_admin import initialize_app, credentials
from firebase_functions import https_fn, scheduler_fn, tasks_fn
from sqlalchemy import text
from firebase_functions.options import (
    MemoryOption,
    RateLimits,
    RetryConfig,
    set_global_options,
)


from app.core.config import settings
from app.jobs.cleanup_job import run_cleanup
from app.main import app as fastapi_app
from app.integration.groq_client import EmptyTranscriptionError
from app.pipeline.pipeline import PipelineError, run_pipeline
from app.pipeline.youtube_downloader import UnsupportedVideoError, VideoTooLongError
from app.services.credit_service import InsufficientCreditsError
from app.db.session import AsyncSessionLocal
from app.services import runtime_settings
from app.integration.embedding_client import embed_text
from app.utils.wsgi_bridge import run_asgi

set_global_options(
    max_instances=settings.vidora_function_max_instances,
    memory=MemoryOption(settings.vidora_function_memory_mb),
    cpu=settings.vidora_function_cpu,
    timeout_sec=settings.vidora_function_timeout_seconds,
)

if settings.google_credentials_path and os.path.exists(settings.google_credentials_path):
    initialize_app(credentials.Certificate(settings.google_credentials_path))
else:
    initialize_app()


async def _warm_reusable_resources() -> None:
    """Prime resources that are reused by every analysis in this instance.

    External work (YouTube download and Groq requests) is deliberately excluded:
    it is per-video work, costs money, and cannot be cached safely.  The small
    embedding call both loads the bundled model and verifies it can run.
    """
    await embed_text("warmup")
    async with AsyncSessionLocal() as db:
        await db.execute(text("SELECT 1"))


def _wsgi_app(environ, start_response):
    """The FastAPI app as a WSGI callable; event streams are sent as they are produced."""
    return run_asgi(fastapi_app, environ, start_response)


@https_fn.on_request(
    concurrency=settings.vidora_function_concurrency,
    secrets=["GROQ_API_KEY", "GROQ_API_KEY_FALLBACK", "DATABASE_URL", "RECAPTCHA_SECRET_KEY",
             "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"],
)
def api(req: https_fn.Request) -> https_fn.Response:
    if req.method == "POST" and req.args.get("warmup", "").lower() == "true":
        asyncio.run(_warm_reusable_resources())
        return https_fn.Response(
            '{"warm":true}',
            status=200,
            content_type="application/json",
            headers={"Access-Control-Allow-Origin": "*"},
        )

    return https_fn.Response.from_app(_wsgi_app, req.environ)


@https_fn.on_request()
def ping(req: https_fn.Request) -> https_fn.Response:
    environ = dict(req.environ, PATH_INFO="/ping")
    return https_fn.Response.from_app(_wsgi_app, environ)


async def _with_settings(work):
    """Runs background work with the admin panel's current setting overrides."""
    await runtime_settings.refresh()
    return await work


async def _process_video(data: dict) -> None:
    video_id = data.get("video_id")
    if not video_id:
        raise ValueError("Task payload requires video_id.")

    # The source (YouTube link or uploaded file) is read from the video row;
    # youtube_url is still sent for tasks queued before uploads existed.
    async with AsyncSessionLocal() as db:
        await run_pipeline(uuid.UUID(video_id), data.get("youtube_url") or None, db=db)


def _run_video_task(request) -> None:
    try:
        asyncio.run(_with_settings(_process_video(request.data)))
    except PipelineError as exc:
        # Duration violations, missing credits and speechless videos are
        # permanent; retrying would repeat the same outcome (and could charge
        # again). Transient failures remain retryable.
        if isinstance(exc.__cause__, (VideoTooLongError, UnsupportedVideoError,
                                      InsufficientCreditsError, EmptyTranscriptionError)):
            return
        raise


@tasks_fn.on_task_dispatched(
    secrets=["GROQ_API_KEY", "GROQ_API_KEY_FALLBACK", "DATABASE_URL"],
    timeout_sec=settings.task_function_timeout_seconds,
    retry_config=RetryConfig(max_attempts=settings.task_max_attempts),
    rate_limits=RateLimits(max_concurrent_dispatches=settings.task_max_concurrent_dispatches),
)
def processvideo(request) -> None:
    _run_video_task(request)


# Same work for paid videos, on its own queue and concurrency so a backlog of
# free videos never delays them. Name must match VIDEO_PRIORITY_PROCESSING_TASK.
@tasks_fn.on_task_dispatched(
    secrets=["GROQ_API_KEY", "GROQ_API_KEY_FALLBACK", "DATABASE_URL"],
    timeout_sec=settings.task_function_timeout_seconds,
    retry_config=RetryConfig(max_attempts=settings.task_max_attempts),
    rate_limits=RateLimits(max_concurrent_dispatches=settings.task_priority_max_concurrent_dispatches),
)
def processvideopriority(request) -> None:
    _run_video_task(request)


@tasks_fn.on_task_dispatched(
    secrets=["DATABASE_URL"],
    timeout_sec=settings.shorts_timeout_seconds + 120,
    retry_config=RetryConfig(max_attempts=3),
    rate_limits=RateLimits(max_concurrent_dispatches=1),
)
def processshort(request) -> None:
    from app.pipeline.short_worker import process_short
    asyncio.run(_with_settings(process_short(request.data["short_id"], request.data["attempt_id"])))


@tasks_fn.on_task_dispatched(
    secrets=["DATABASE_URL"],
    timeout_sec=settings.audio_merge_timeout_seconds + 120,
    retry_config=RetryConfig(max_attempts=3),
    rate_limits=RateLimits(max_concurrent_dispatches=2),
)
def processaudiomerge(request) -> None:
    from app.pipeline.audio_merge_worker import process_audio_merge
    asyncio.run(_with_settings(process_audio_merge(request.data["merge_id"], request.data["attempt_id"])))


# Song Merger Pro editor: fetches a YouTube track's preview and waveform.
# Name must match AUDIO_MERGE_SOURCE_TASK.
@tasks_fn.on_task_dispatched(
    secrets=["DATABASE_URL"],
    timeout_sec=settings.audio_merge_source_timeout_seconds + 60,
    retry_config=RetryConfig(max_attempts=2),
    rate_limits=RateLimits(max_concurrent_dispatches=3),
)
def prepareaudiosource(request) -> None:
    from app.pipeline.audio_source_worker import process_audio_source
    asyncio.run(_with_settings(process_audio_source(request.data["source_id"])))


@tasks_fn.on_task_dispatched(
    secrets=["DATABASE_URL"],
    timeout_sec=settings.media_download_timeout_seconds + 120,
    retry_config=RetryConfig(max_attempts=3),
    rate_limits=RateLimits(max_concurrent_dispatches=2),
)
def processmediadownload(request) -> None:
    from app.pipeline.media_download_worker import process_media_download
    asyncio.run(_with_settings(process_media_download(request.data["download_id"], request.data["attempt_id"])))


# PDF chat: embeds and summarises a document. Name must match DOCUMENT_PROCESSING_TASK.
@tasks_fn.on_task_dispatched(
    secrets=["GROQ_API_KEY", "GROQ_API_KEY_FALLBACK", "DATABASE_URL"],
    timeout_sec=settings.document_timeout_seconds + 120,
    retry_config=RetryConfig(max_attempts=settings.document_max_attempts, min_backoff_seconds=30),
    rate_limits=RateLimits(max_concurrent_dispatches=2),
)
def processdocument(request) -> None:
    from app.pipeline.document_worker import process_document
    retries = int(request.raw_request.headers.get("X-CloudTasks-TaskRetryCount") or 0)
    asyncio.run(_with_settings(process_document(
        request.data["document_id"], request.data["attempt_id"],
        last_attempt=retries + 1 >= settings.document_max_attempts)))


@scheduler_fn.on_schedule(
    schedule=settings.cleanup_schedule, secrets=["GROQ_API_KEY", "DATABASE_URL"]
)
def cleanup_expired_videos(event: scheduler_fn.ScheduledEvent) -> None:
    asyncio.run(_with_settings(run_cleanup()))
