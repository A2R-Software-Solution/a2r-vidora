from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.video_model import VideoStatus
from app.utils.youtube import extract_youtube_id

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

_YOUTUBE_URL_MAX_LEN: int = 500


# ---------------------------------------------------------------------------
# Base config shared by all Video schemas
# ---------------------------------------------------------------------------

class _VideoBase(BaseModel):
    model_config = ConfigDict(
        str_strip_whitespace=True,
        str_min_length=1,
        frozen=False,
    )


# ---------------------------------------------------------------------------
# Schema: VideoCreate
# Used by: POST /videos/analyze
# The client sends only the URL — id, youtube_id, title, duration, status,
# created_at, expires_at are all set server-side by the pipeline.
# ---------------------------------------------------------------------------

class VideoCreate(_VideoBase):
    """
    Payload required to submit a video for analysis.
    Only youtube_url is client-facing — everything else (youtube_id,
    title, duration, status, timestamps) is derived or set server-side.
    """

    youtube_url: str = Field(
        ...,
        max_length=_YOUTUBE_URL_MAX_LEN,
        description="Full YouTube watch URL.",
    )

    @field_validator("youtube_url")
    @classmethod
    def validate_youtube_url(cls, v: str) -> str:
        if any(ch.isspace() for ch in v):
            raise ValueError("youtube_url must not contain whitespace.")
        # Raises ValueError itself if invalid — validates domain, scheme,
        # path shape, and video id format before this ever reaches yt-dlp.
        extract_youtube_id(v)
        return v


# ---------------------------------------------------------------------------
# Schemas: uploads (POST /videos/uploads, .../submit)
# ---------------------------------------------------------------------------

class VideoUploadCreate(_VideoBase):
    """A file the browser is about to upload. Type and limits are checked by
    name and declared size; the worker checks the real content."""

    filename: str = Field(..., max_length=255)
    size_bytes: int = Field(..., gt=0)
    # Read by the browser before uploading, so a file the user cannot pay for
    # is refused before gigabytes are sent. Optional: some files hide it.
    duration_seconds: int | None = Field(default=None, gt=0)
    # "reels": uploaded on the Reels page; video files only, and the file is
    # kept for a while so reels can be cut from it.
    purpose: Literal["analyze", "reels"] = "analyze"
    rights_confirmed: Literal[True] = Field(
        ..., description="The user confirmed they may upload and analyse this file.")


class VideoUploadStarted(BaseModel):
    upload_id: uuid.UUID
    upload_url: str = Field(..., description="Resumable upload session; PUT the file here.")
    kind: str
    content_type: str = Field(..., description="Send this Content-Type with the upload.")
    size_bytes: int
    expires_at: datetime


# ---------------------------------------------------------------------------
# Schema: VideoResponse
# Used by: all endpoints that return a full video object
# ---------------------------------------------------------------------------

class VideoResponse(_VideoBase):
    """
    Read-only schema returned from API responses.
    Maps directly to the DB row. `summary` is null until status is
    'completed'. `status: failed` never leaks internal error detail —
    that belongs in server-side logs only, not this schema.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID = Field(..., description="Primary key (UUID v4).")
    user_id: uuid.UUID | None = Field(..., description="Owning user, null if anonymous.")
    source_type: str = Field("youtube", description="youtube (a link) or upload (a file).")
    purpose: str = Field("analyze", description="analyze, or reels for a file uploaded on the Reels page.")
    has_video: bool | None = Field(None, description="Whether an uploaded file has a picture; null for links.")
    upload_file_expires_at: datetime | None = Field(
        None, description="Until then reels can be cut from an uploaded file; null when it is not kept.")
    youtube_id: str | None = Field(..., description="11-character YouTube video id; null for uploads.")
    youtube_url: str | None = Field(..., description="Original YouTube watch URL; null for uploads.")
    title: str | None = Field(..., description="YouTube title, or the uploaded file's name.")
    duration: int | None = Field(..., description="Video duration in seconds.")
    status: VideoStatus = Field(..., description="Processing state.")
    summary: str | None = Field(..., description="LLM-generated summary, null until completed.")
    processing_stage: str = Field(..., description="Safe current worker stage for processing UI.")
    processing_total_chunks: int = Field(..., ge=0)
    processing_completed_chunks: int = Field(..., ge=0)
    created_at: datetime = Field(..., description="UTC timestamp video was submitted.")
    expires_at: datetime = Field(..., description="UTC timestamp data will be deleted.")


# ---------------------------------------------------------------------------
# Schema: VideoInDB  (internal use only — never returned to client)
# ---------------------------------------------------------------------------

class VideoInDB(VideoResponse):
    """
    Internal schema for service-layer use only.
    Extend here if the DB row ever gains sensitive/internal columns
    that must NOT be exposed via API.
    """
    pass


# ---------------------------------------------------------------------------
# Schema: VideoPublic  (safe minimal projection for embedding in other responses)
# ---------------------------------------------------------------------------

class VideoPublic(_VideoBase):
    """
    Minimal public projection of a video — safe to embed inside
    an Ask Video response without leaking user_id ownership details.
    """

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str | None
    status: VideoStatus


class ShortSuggestion(_VideoBase):
    """A proposed clip; Phase 1 does not create or store a video file."""

    title: str = Field(..., max_length=100)
    hook: str = Field(..., max_length=180)
    start_time: int = Field(..., ge=0)
    end_time: int = Field(..., gt=0)
    reason: str = Field(..., max_length=300)
    # The model's own 0-100 estimate of the clip; null when it gave none.
    score: int | None = Field(default=None, ge=0, le=100)
