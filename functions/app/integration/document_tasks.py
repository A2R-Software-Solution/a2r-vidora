"""Cloud Task dispatch for preparing a document."""
import asyncio
import uuid

from firebase_admin import functions as admin_functions
from firebase_admin.exceptions import AlreadyExistsError, ConflictError

from app.core.config import settings


async def enqueue_document(document_id: uuid.UUID, attempt_id: uuid.UUID) -> None:
    """Safe to repeat: the task is named after the attempt, so it is queued once."""
    queue = admin_functions.task_queue(settings.document_processing_task)
    options = admin_functions.TaskOptions(
        dispatch_deadline_seconds=settings.document_timeout_seconds + 120,
        task_id=f"document-{document_id.hex}-{attempt_id.hex}")
    try:
        await asyncio.to_thread(queue.enqueue, {
            "data": {"document_id": str(document_id), "attempt_id": str(attempt_id)}}, options)
    except (AlreadyExistsError, ConflictError):
        pass
