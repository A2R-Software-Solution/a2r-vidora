import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, Integer, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Coupon(Base):
    """A code a buyer enters on the pricing page for a lower price, extra
    credits, or both. Coupons are deactivated, never deleted, so past
    payments keep pointing at the coupon they used."""
    __tablename__ = "coupons"
    __table_args__ = (
        CheckConstraint("percent_off BETWEEN 0 AND 100", name="ck_coupon_percent_off"),
        CheckConstraint("bonus_credits >= 0", name="ck_coupon_bonus_credits"),
        CheckConstraint("percent_off > 0 OR bonus_credits > 0", name="ck_coupon_has_benefit"),
        CheckConstraint("max_uses IS NULL OR max_uses > 0", name="ck_coupon_max_uses"),
        CheckConstraint("per_user_limit IS NULL OR per_user_limit > 0", name="ck_coupon_per_user_limit"),
        CheckConstraint("currency IS NULL OR currency IN ('USD', 'INR')", name="ck_coupon_currency"),
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Stored upper-case; buyers may type it in any case.
    code: Mapped[str] = mapped_column(String(40), unique=True)
    percent_off: Mapped[int] = mapped_column(Integer, default=0)
    bonus_credits: Mapped[int] = mapped_column(Integer, default=0)
    # Comma-separated pack codes, or None for every pack.
    packs: Mapped[str | None] = mapped_column(String(60), nullable=True)
    # USD or INR, or None for both.
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    # Total paid uses allowed, or None for no limit.
    max_uses: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Paid uses allowed per user, or None for no limit.
    per_user_limit: Mapped[int | None] = mapped_column(Integer, nullable=True, default=1)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_by: Mapped[str] = mapped_column(String(320))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
