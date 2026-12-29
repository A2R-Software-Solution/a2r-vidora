import asyncio
import json
import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from contextlib import aclosing, asynccontextmanager

import anyio
from fastapi import Request, Response, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.deps import get_db
from app.core.rate_limit import credit_owner_for, rate_limit_user
from app.services.credit_service import CreditOwner, CreditService
from app.integration.embedding_client import embed_text
from app.integration.groq_client import GroqRequestError, generate_answer, stream_answer
from app.middleware.logging import logger
from app.schemas.qa_logs_schema import QALogResponse, QuestionRequest
from app.services.qa_log_service import QALogService
from app.services.video_service import (
    VideoAccessDeniedError,
    VideoExpiredError,
    VideoNotFoundError,
)

_PROVIDER_DOWN = "AI provider temporarily unavailable."


class _CountedQuestion:
    """A question already counted against today's limit; given back at most once."""

    def __init__(self, db: AsyncSession, credits: CreditService, owner: CreditOwner) -> None:
        self._db, self._credits, self._owner = db, credits, owner
        self._given_back = False

    async def give_back(self) -> None:
        if self._given_back:
            return
        self._given_back = True
        # A client leaving at this moment must not leave the question half returned.
        with anyio.CancelScope(shield=True):
            await self._db.rollback()
            await self._credits.return_question(self._owner)


class _ClientLeft(Exception):
    """The client disconnected before the answer started."""


def _http_error(exc: BaseException) -> HTTPException | None:
    if isinstance(exc, VideoNotFoundError):
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    if isinstance(exc, VideoExpiredError):
        return HTTPException(status_code=status.HTTP_410_GONE, detail=str(exc))
    if isinstance(exc, VideoAccessDeniedError):
        return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    if isinstance(exc, GroqRequestError):
        return HTTPException(status_code=503, detail=_PROVIDER_DOWN)
    if isinstance(exc, ValueError):
        return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))
    return None


@asynccontextmanager
async def _counted_question(db: AsyncSession, request: Request,
                            user_id: uuid.UUID | None) -> AsyncIterator[_CountedQuestion]:
    """Counts one question for the work inside and turns its errors into HTTP ones.
    Unanswered questions (bad input, missing video, provider outage, client
    gone) don't count."""
    if not settings.ai_enabled:
        raise HTTPException(status_code=503, detail="AI processing is temporarily paused.")
    owner = credit_owner_for(request, user_id)
    credits = CreditService(db)
    await credits.consume_question(owner)
    question = _CountedQuestion(db, credits, owner)
    try:
        yield question
    except BaseException as exc:  # also a cancelled request
        await question.give_back()
        error = _http_error(exc)
        if error is None:
            raise
        raise error from exc


async def ask_question(
    video_id: uuid.UUID,
    payload: QuestionRequest,
    db: AsyncSession = Depends(get_db),
    user_id: uuid.UUID | None = Depends(rate_limit_user),
    *, request: Request, response: Response,
) -> QALogResponse:
    async with _counted_question(db, request, user_id):
        log = await QALogService(db).ask(
            video_id,
            payload.question,
            user_id=user_id,
            embed_fn=embed_text,
            answer_fn=generate_answer,
        )
    return QALogResponse.model_validate(log)


async def ask_question_stream(
    video_id: uuid.UUID,
    payload: QuestionRequest,
    db: AsyncSession = Depends(get_db),
    user_id: uuid.UUID | None = Depends(rate_limit_user),
    *, request: Request, response: Response,
) -> Response:
    """ask_question as server-sent events."""
    service = QALogService(db)
    return await stream_counted_answer(
        db, request, user_id, service=service, stream_fn=stream_answer, answer_model=QALogResponse,
        prepare=lambda: service.prepare(video_id, payload.question, user_id=user_id, embed_fn=embed_text),
    )


async def stream_counted_answer(db: AsyncSession, request: Request, user_id: uuid.UUID | None, *, service,
                                prepare: Callable[[], Awaitable], stream_fn, answer_model: type[BaseModel]) -> Response:
    """Counts, answers and saves one question about a video or a document.
    `service` has stream_answer(prepared, stream_fn) and save(prepared, answer).
    The first piece of the answer is awaited before responding, so every
    earlier failure is a normal HTTP error."""
    try:
        async with _counted_question(db, request, user_id) as question:
            prepared = await prepare()
            pieces = service.stream_answer(prepared, stream_fn)
            first = await _first_piece(pieces, request)
    except _ClientLeft:
        return Response(status_code=499)  # nobody is there to read it
    events: asyncio.Queue[str | None] = asyncio.Queue()
    writer = asyncio.create_task(_write_answer(service, prepared, question, first, pieces, events, answer_model))

    async def finish() -> None:
        await writer

    return StreamingResponse(
        _answer_events(first, events),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        # Also runs after a disconnect: keeps the request, and its database session, open until the answer is saved.
        background=BackgroundTask(finish),
    )


async def _first_piece(pieces: AsyncGenerator[str, None], request: Request) -> str:
    """The first piece of the answer, or _ClientLeft if the client goes away first."""
    async def client_left() -> None:
        while (await request.receive())["type"] != "http.disconnect":
            pass

    first = asyncio.ensure_future(anext(pieces))
    left = asyncio.create_task(client_left())
    try:
        await asyncio.wait({first, left}, return_when=asyncio.FIRST_COMPLETED)
        if first.done():
            return first.result()
        raise _ClientLeft
    finally:
        left.cancel()
        first.cancel()  # does nothing once it is done
        await asyncio.gather(first, left, return_exceptions=True)


def _event(name: str, data: str) -> str:
    return f"event: {name}\ndata: {data}\n\n"


def _token_event(text: str) -> str:
    return _event("token", json.dumps({"text": text}, ensure_ascii=False))


async def _write_answer(service, prepared, question: _CountedQuestion, first: str,
                        pieces: AsyncGenerator[str, None], events: asyncio.Queue,
                        answer_model: type[BaseModel]) -> None:
    """Writes and saves the whole answer, putting its events, then None, into
    `events`. Runs as its own task: a client that leaves half-way finds the
    finished answer in the history. A question whose answer was not saved is
    given back."""
    answer = [first]
    try:
        async with aclosing(pieces):
            async for piece in pieces:
                answer.append(piece)
                events.put_nowait(_token_event(piece))
        log = await service.save(prepared, "".join(answer))
        events.put_nowait(_event("done", answer_model.model_validate(log).model_dump_json()))
    except Exception as exc:
        # Type only: a database error's message would contain the question and answer.
        logger.error("qa_stream_failed source_id=%s error_type=%s", prepared.source_id, type(exc).__name__)
        try:
            await question.give_back()
        except Exception as failure:
            logger.error("qa_question_return_failed error_type=%s", type(failure).__name__)
        provider = isinstance(exc, GroqRequestError)
        events.put_nowait(_event("error", json.dumps({
            "detail": _PROVIDER_DOWN if provider else "An unexpected server error occurred.",
            "code": "provider_unavailable" if provider else "server_error",
        })))
    except asyncio.CancelledError:  # the server is stopping this request
        await question.give_back()
        raise
    finally:
        events.put_nowait(None)


async def _answer_events(first: str, events: asyncio.Queue) -> AsyncIterator[str]:
    yield _token_event(first)
    while (event := await events.get()) is not None:
        yield event


async def list_qa_logs(
    video_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user_id: uuid.UUID | None = Depends(rate_limit_user),
    search: str | None = Query(default=None),
    limit: int = Query(default=settings.qa_page_size, ge=1, le=settings.qa_max_page_size),
    offset: int = Query(default=0, ge=0),
    *, request: Request, response: Response,
) -> dict:
    service = QALogService(db)
    try:
        logs, total = await service.list_for_video(
            video_id, requesting_user_id=user_id, search=search, limit=limit, offset=offset,
        )
    except VideoNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Video not found.") from exc
    except VideoExpiredError as exc:
        raise HTTPException(status_code=410, detail="Video expired.") from exc
    except VideoAccessDeniedError as exc:
        raise HTTPException(status_code=403, detail="Video access denied.") from exc
    return {
        "items": [QALogResponse.model_validate(log) for log in logs],
        "total": total,
        "limit": limit,
        "offset": offset,
    }
