from datetime import datetime

from sqlalchemy import BigInteger, DateTime, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class YouTubeAccountHealth(Base):
    """How one YouTube cookie account (a Secret Manager secret) has been doing,
    across every instance: shown on the admin panel so a dying account is
    noticed before users see YOUTUBE_BLOCKED."""
    __tablename__ = "youtube_account_health"

    secret_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    success_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    refused_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    rotated_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    proxy_error_count: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    # Roughly what the account's downloads put on disk: close to what the proxy was billed for.
    bytes_total: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default="0")
    last_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_refused_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_rotated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_proxy_error_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False)
