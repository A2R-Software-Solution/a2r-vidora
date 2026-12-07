import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class VideoUpload(Base):
    """A file the user is uploading for analysis. Its id becomes the video's id
    on submit, so a repeated submit finds the same video."""
    __tablename__ = "video_uploads"
    __table_args__ = (
        CheckConstraint("kind IN ('video', 'audio')", name="ck_video_upload_kind"),
        CheckConstraint("size_bytes > 0", name="ck_video_upload_size"),
        CheckConstraint("purpose IN ('analyze', 'reels')", name="ck_video_upload_purpose"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False, index=True)
    object_name: Mapped[str] = mapped_column(String(300), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str] = mapped_column(String(100), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # "analyze" or "reels" (Reels page: video files only, the file is kept).
    purpose: Mapped[str] = mapped_column(String(10), nullable=False, default="analyze", server_default="analyze")
    rights_confirmed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    # Until then the upload may be submitted; unsubmitted files are deleted after it.
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
