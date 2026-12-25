import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class SiteTheme(Base):
    """A scheduled festival theme: an opening animation, a site-wide effect, or
    both. The animations live in the frontend; a row only names which to play.
    When several are running, site_theme_service.pick_current chooses one."""
    __tablename__ = "site_themes"
    __table_args__ = (
        CheckConstraint("opening IN ('christmas', 'new_year', 'message', 'none')", name="ck_site_theme_opening"),
        CheckConstraint("effect IN ('snow', 'confetti', 'sparkles', 'none')", name="ck_site_theme_effect"),
        CheckConstraint("intensity IN ('low', 'medium', 'high')", name="ck_site_theme_intensity"),
        CheckConstraint("opening <> 'none' OR effect <> 'none'", name="ck_site_theme_has_animation"),
        CheckConstraint("ends_at IS NULL OR ends_at > starts_at", name="ck_site_theme_dates"),
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Only admins see the name.
    name: Mapped[str] = mapped_column(String(60))
    opening: Mapped[str] = mapped_column(String(20))
    effect: Mapped[str] = mapped_column(String(20))
    # Plain text shown in the opening.
    message: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # #RRGGBB, or None for the animation's own colours.
    accent_color: Mapped[str | None] = mapped_column(String(7), nullable=True)
    intensity: Mapped[str] = mapped_column(String(10), default="medium")
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # None: runs until an admin turns it off.
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[str] = mapped_column(String(320))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
