"""Let Vidu Edit: the AI inside the PDF editor. Nothing of the PDF is stored."""
import asyncio
from collections.abc import AsyncIterator
from contextlib import aclosing
import json
import uuid

import anyio
from fastapi import Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from app.core.config import settings
from app.core.rate_limit import credit_owner_for, limiter, rate_limit_user
from app.deps import get_db
from app.integration.groq_client import GroqRequestError
from app.integration.pdf_edit_client import UnusableEditsError, stream_edits
from app.middleware.logging import logger
from app.routes.document_routes import is_open
from app.schemas.pdf_edit_schema import PdfEditRequest
from app.services.credit_service import CreditService
from app.utils.router_config import create_router

router = create_router(prefix="/pdf-edits", tags=["PDF Editor"])
_HEARTBEAT_SECONDS = 15


def _event(name: str, data: dict) -> str:
    return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("")
@limiter.limit("60/hour")
async def edit_pdf(request: Request, payload: PdfEditRequest,
                   db=Depends(get_db), user_id=Depends(rate_limit_user)):
    """The edits for one request as server-sent events: `action` for each one, then
    `done` or `error`. Charged only when there are any."""
    owner = credit_owner_for(request, user_id)
    if not await is_open(db, user_id, settings.pdf_agent_enabled):
        raise HTTPException(503, "Let Vidu Edit is not available yet.")
    if not settings.ai_enabled:
        raise HTTPException(503, "AI processing is temporarily paused.")

    credits = CreditService(db)
    edit_id, cost = uuid.uuid4(), settings.pdf_agent_credit_cost
    # Commits, so no transaction is open while the model works. If this process
    # dies, the cleanup job gives the credits back.
    hold = (await credits.reserve(owner, source_type="pdf_edit", source_id=edit_id,
                                  idempotency_key=f"pdf_edit:{edit_id}", amount=cost)).id
    events: asyncio.Queue[str | None] = asyncio.Queue()
    writer = asyncio.create_task(_write_edits(payload, credits, hold, cost, events))

    async def finish() -> None:
        writer.cancel()  # does nothing once it is done; otherwise the user has left
        await asyncio.gather(writer, return_exceptions=True)

    return StreamingResponse(
        _read_events(events), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        # Also runs after a disconnect: the database session stays open until the credits are settled.
        background=BackgroundTask(finish),
    )


async def _write_edits(payload: PdfEditRequest, credits: CreditService, hold: uuid.UUID, cost: int,
                       events: asyncio.Queue) -> None:
    count, reply = 0, ""

    async def settle() -> None:
        if count:
            await credits.settle(hold)
        else:
            await credits.finish_failed(hold, reason="NOTHING_TO_EDIT")

    try:
        async with aclosing(stream_edits(payload)) as edits:
            async for edit in edits:
                if isinstance(edit, str):
                    reply = edit
                else:
                    count += 1
                    events.put_nowait(_event("action", edit.model_dump()))
        await settle()
        # Never the request or the text of the PDF.
        logger.info("pdf_edit_planned actions=%s pages=%s", count, len(payload.pages))
        events.put_nowait(_event("done", {"reply": reply, "credits_charged": cost if count else 0}))
    except Exception as exc:
        # Type only: a database error's message would contain more.
        logger.error("pdf_edit_failed error_type=%s actions=%s", type(exc).__name__, count)
        events.put_nowait(_event("error", {
            "code": "not_understood" if isinstance(exc, UnusableEditsError)
            else "provider_unavailable" if isinstance(exc, GroqRequestError) else "server_error"}))
        await credits.finish_failed(hold, reason="AI_UNAVAILABLE")
    except asyncio.CancelledError:
        with anyio.CancelScope(shield=True):
            await settle()  # the edits made so far stay in the user's PDF
        raise
    finally:
        events.put_nowait(None)


async def _read_events(events: asyncio.Queue) -> AsyncIterator[str]:
    while True:
        try:
            event = await asyncio.wait_for(events.get(), _HEARTBEAT_SECONDS)
        except TimeoutError:
            event = ": waiting\n\n"
        if event is None:
            return
        yield event
