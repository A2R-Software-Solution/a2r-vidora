import uuid
from datetime import datetime

from sqlalchemy import DateTime, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base


class AudioMerge(Base):
    __tablename__ = "audio_merges"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Exactly one of user_id / guest_key, like a credit wallet owner.
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    guest_key: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    guest_cap_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # [{"source": "youtube"|"upload", "url"|"object_name", "start_time", "end_time"}]
    tracks: Mapped[list] = mapped_column(JSONB)
    output_format: Mapped[str] = mapped_column(String(8), default="mp3")
    crossfade_seconds: Mapped[int] = mapped_column(Integer, default=0)
    total_seconds: Mapped[int] = mapped_column(Integer)
    credit_cost: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    attempt_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)
    object_name: Mapped[str | None] = mapped_column(String(250), nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class AudioSource(Base):
    """A YouTube track fetched once for the Pro editor: a small preview and
    waveform peaks for the browser, and the original audio for the merge."""
    __tablename__ = "audio_sources"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Exactly one of user_id / guest_key, like a credit wallet owner.
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    guest_key: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    video_id: Mapped[str] = mapped_column(String(16))
    url: Mapped[str] = mapped_column(String(500))
    title: Mapped[str | None] = mapped_column(String(300), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    error_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    duration_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Loudness of equal slices of the track, 0-100.
    peaks: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    preview_object: Mapped[str | None] = mapped_column(String(250), nullable=True)
    original_object: Mapped[str | None] = mapped_column(String(250), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
