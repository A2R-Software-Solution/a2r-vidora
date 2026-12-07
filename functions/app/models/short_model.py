import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint, CheckConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base


class Short(Base):
    __tablename__ = "shorts"
    __table_args__ = (
        # One job per range *and look*: the same clip can be rendered in other styles.
        UniqueConstraint("video_id", "start_time", "end_time", "options_hash", name="uq_short_render"),
        CheckConstraint("start_time >= 0 AND end_time - start_time BETWEEN 20 AND 60", name="ck_short_range"),
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    video_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("videos.id"), index=True)
    start_time: Mapped[int] = mapped_column(Integer)
    end_time: Mapped[int] = mapped_column(Integer)
    # Ratio, background, caption style and edited captions; None renders the default look.
    options: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # sha256 of `options`; '' for the default look (and for rows from before styles).
    options_hash: Mapped[str] = mapped_column(String(64), default="", server_default="")
    status: Mapped[str] = mapped_column(String(20), default="queued")
    attempt_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), default=uuid.uuid4)
    object_name: Mapped[str | None] = mapped_column(String(250), nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ShortPreset(Base):
    """A caption style a signed-in user saved to reuse."""
    __tablename__ = "short_presets"
    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_short_preset_name"),)
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(40))
    style: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
