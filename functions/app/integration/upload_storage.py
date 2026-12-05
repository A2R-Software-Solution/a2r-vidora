"""Private bucket for files users upload for analysis.

The browser sends the file straight to Cloud Storage through a resumable
upload session, because the API cannot accept request bodies this large.
The worker reads it back through a short-lived signed link, which lets
ffmpeg seek (an MP4 may keep its index at the end of the file)."""
import asyncio
from datetime import timedelta

import google.auth
from google.api_core.exceptions import NotFound
from google.auth.transport.requests import Request
from google.cloud import storage

from app.core.config import settings


def _bucket():
    if not settings.upload_bucket:
        raise RuntimeError("UPLOAD_BUCKET is required.")
    return storage.Client(project=settings.gcp_project_id).bucket(settings.upload_bucket)


def _start_session(name, content_type, size, origin):
    # The declared size is enforced by Cloud Storage: the upload cannot finish
    # with more (or fewer) bytes. Origin makes the session answer CORS for it.
    return _bucket().blob(name).create_resumable_upload_session(
        content_type=content_type, size=size, origin=origin, timeout=30)


async def start_upload(name, *, content_type, size, origin):
    """Returns the session URL the browser uploads to."""
    return await asyncio.to_thread(_start_session, name, content_type, size, origin)


def _size(name):
    blob = _bucket().get_blob(name, timeout=30)
    return None if blob is None else blob.size


async def uploaded_size(name):
    """Size of the finished object, or None when the upload has not completed."""
    return await asyncio.to_thread(_size, name)


def _signed_read_url(name, valid_for):
    credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    options = {}
    signer = settings.upload_signer_email or settings.shorts_signer_email
    if signer:
        credentials.refresh(Request())
        options = {"service_account_email": signer, "access_token": credentials.token}
    return _bucket().blob(name).generate_signed_url(
        version="v4", expiration=timedelta(seconds=valid_for), method="GET",
        credentials=credentials, **options)


async def signed_read_url(name, *, valid_for=3600):
    return await asyncio.to_thread(_signed_read_url, name, valid_for)


async def delete(name):
    try:
        await asyncio.to_thread(_bucket().blob(name).delete, timeout=30)
    except NotFound:
        pass
