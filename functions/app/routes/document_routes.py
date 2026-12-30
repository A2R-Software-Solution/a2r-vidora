"""PDF chat. The browser sends a PDF's text page by page; the file stays there."""
import uuid

from fastapi import Depends, HTTPException, Query, Request, Response

from app.controller.qa_log_controller import stream_counted_answer
from app.core.config import settings
from app.core.rate_limit import credit_owner_for, limiter, rate_limit_user
from app.deps import get_db
from app.integration.document_client import stream_document_answer
from app.integration.document_tasks import enqueue_document
from app.integration.embedding_client import embed_text
from app.middleware.logging import logger
from app.repository.user_repository import UserRepository
from app.routes.qa_log_routes import question_limit
from app.schemas.document_schema import (
    DocumentAnswer, DocumentAnswerList, DocumentCreate, DocumentListResponse, DocumentResponse)
from app.schemas.qa_logs_schema import QuestionRequest
from app.services.document_qa_service import DocumentQAService
from app.services.document_service import DocumentService
from app.utils.router_config import create_router

router = create_router(prefix="/documents", tags=["PDF Chat"])


async def is_open(db, user_id: uuid.UUID | None, enabled: bool) -> bool:
    """While a feature is off, admins can already use it, to test it live."""
    if enabled:
        return True
    user = await UserRepository(db).get_by_id(user_id) if user_id else None
    return user is not None and user.is_admin


async def _ensure_open(db, user_id: uuid.UUID | None) -> None:
    # Only new work is refused: documents already made can still be read and deleted.
    if not await is_open(db, user_id, settings.pdf_chat_enabled):
        raise HTTPException(503, "PDF chat is not available yet.")
    if not settings.ai_enabled:
        raise HTTPException(503, "AI processing is temporarily paused.")


@router.get("/limits")
@limiter.limit("60/minute")
async def document_limits(request: Request, response: Response, db=Depends(get_db),
                          user_id=Depends(rate_limit_user)):
    """What the page needs to check a PDF and show its price before sending it."""
    return {
        "enabled": settings.ai_enabled and await is_open(db, user_id, settings.pdf_chat_enabled),
        "agent_enabled": settings.ai_enabled and await is_open(db, user_id, settings.pdf_agent_enabled),
        "agent_credit_cost": settings.pdf_agent_credit_cost,
        "max_pages": settings.document_max_pages,
        "max_chars": settings.document_max_chars,
        "pages_per_credit": settings.document_pages_per_credit,
        "chars_per_page": settings.document_chars_per_page,
    }


@router.post("", response_model=DocumentResponse, status_code=202)
@limiter.limit("20/hour")
async def create_document(request: Request, response: Response, payload: DocumentCreate,
                          db=Depends(get_db), user_id=Depends(rate_limit_user)):
    owner = credit_owner_for(request, user_id)
    await _ensure_open(db, user_id)
    service = DocumentService(db)
    document = await service.create(payload, owner)
    # Also for a repeated request: the first one may have died before queueing.
    if document.status == "queued":
        try:
            await enqueue_document(document.id, document.attempt_id)
        except Exception as exc:
            logger.error("document_enqueue_failed document_id=%s error_type=%s", document.id, type(exc).__name__)
            await service.fail_unqueued(document.id, document.attempt_id)
            raise HTTPException(503, "The queue is unavailable. Please try again.") from exc
    return document


@router.get("", response_model=DocumentListResponse)
@limiter.limit("50/minute")
async def list_documents(request: Request, response: Response, limit: int = Query(20, ge=1, le=50),
                         offset: int = Query(0, ge=0, le=100_000), db=Depends(get_db),
                         user_id=Depends(rate_limit_user)):
    items, total = await DocumentService(db).page(credit_owner_for(request, user_id), limit=limit, offset=offset)
    return DocumentListResponse(items=items, total=total, limit=limit, offset=offset)


@router.get("/{document_id}", response_model=DocumentResponse)
@limiter.limit("120/minute")
async def get_document(document_id: uuid.UUID, request: Request, response: Response,
                       db=Depends(get_db), user_id=Depends(rate_limit_user)):
    return await DocumentService(db).get(document_id, credit_owner_for(request, user_id))


@router.delete("/{document_id}", status_code=204)
@limiter.limit("30/minute")
async def delete_document(document_id: uuid.UUID, request: Request, response: Response,
                          db=Depends(get_db), user_id=Depends(rate_limit_user)) -> None:
    await DocumentService(db).delete(document_id, credit_owner_for(request, user_id))


@router.post("/{document_id}/questions/stream")
@question_limit
async def ask_document(document_id: uuid.UUID, payload: QuestionRequest, request: Request, response: Response,
                       db=Depends(get_db), user_id=Depends(rate_limit_user)):
    """The answer as server-sent events, in the same format as video chat."""
    owner = credit_owner_for(request, user_id)
    await _ensure_open(db, user_id)
    service = DocumentQAService(db)
    return await stream_counted_answer(
        db, request, user_id, service=service, stream_fn=stream_document_answer, answer_model=DocumentAnswer,
        prepare=lambda: service.prepare(document_id, payload.question, owner=owner, embed_fn=embed_text))


@router.get("/{document_id}/questions", response_model=DocumentAnswerList)
@limiter.limit("50/minute")
async def list_document_questions(
        document_id: uuid.UUID, request: Request, response: Response,
        limit: int = Query(settings.qa_page_size, ge=1, le=settings.qa_max_page_size),
        offset: int = Query(0, ge=0, le=100_000), db=Depends(get_db), user_id=Depends(rate_limit_user)):
    items, total = await DocumentQAService(db).history(
        document_id, credit_owner_for(request, user_id), limit=limit, offset=offset)
    return DocumentAnswerList(items=items, total=total, limit=limit, offset=offset)
