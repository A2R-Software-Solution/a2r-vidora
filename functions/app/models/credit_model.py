import uuid
from datetime import date, datetime

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, String, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class CreditAccount(Base):
    """One wallet per user or guest device. Reserving deducts immediately, so
    purchased_balance and free_used always reflect what is available."""
    __tablename__ = "credit_accounts"
    __table_args__ = (
        CheckConstraint("(user_id IS NULL) <> (guest_key IS NULL)", name="ck_credit_account_owner"),
        CheckConstraint("purchased_balance >= 0", name="ck_credit_account_balance"),
        CheckConstraint("free_used >= 0 AND daily_chat_used >= 0",
                        name="ck_credit_account_counters"),
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), unique=True, nullable=True)
    guest_key: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True)
    purchased_balance: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Free credits used this IST calendar month; reset lazily when free_month
    # (first day of the month) is not the current month.
    free_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    free_month: Mapped[date] = mapped_column(Date, nullable=False)
    # Question counter, reset lazily when daily_date is not today (IST).
    daily_chat_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    daily_date: Mapped[date] = mapped_column(Date, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class CreditReservation(Base):
    """Credits held for one video analysis, Short, audio merge or media download."""
    __tablename__ = "credit_reservations"
    __table_args__ = (
        CheckConstraint("source_type IN ('video', 'short', 'audio_merge', 'download', 'document', 'pdf_edit')",
                        name="ck_credit_reservation_source"),
        CheckConstraint("status IN ('held', 'settled', 'released')", name="ck_credit_reservation_status"),
        CheckConstraint("free_amount >= 0 AND purchased_amount >= 0 AND free_amount + purchased_amount > 0",
                        name="ck_credit_reservation_amounts"),
        Index("ix_credit_reservations_status_created", "status", "created_at"),
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("credit_accounts.id"), index=True)
    source_type: Mapped[str] = mapped_column(String(20))
    source_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), index=True)
    # e.g. "video:<id>" or "short:<id>:<attempt_id>"; a retry gets a new key.
    idempotency_key: Mapped[str] = mapped_column(String(120), unique=True)
    # Split per bucket so a release returns credits to where they came from.
    free_amount: Mapped[int] = mapped_column(Integer, default=0)
    purchased_amount: Mapped[int] = mapped_column(Integer, default=0)
    # A guest's per-IP allowance that free_amount also counted against.
    cap_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("credit_accounts.id"), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="held")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class Payment(Base):
    """A pack purchase. Price and credits are copied from the pack at checkout
    so later price changes never alter past payments."""
    __tablename__ = "payments"
    __table_args__ = (
        CheckConstraint("status IN ('created', 'paid', 'failed', 'refunded', 'disputed')",
                        name="ck_payment_status"),
        CheckConstraint("credits > 0 AND amount_cents > 0", name="ck_payment_amounts"),
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), index=True)
    pack_code: Mapped[str] = mapped_column(String(20))
    credits: Mapped[int] = mapped_column(Integer)
    amount_cents: Mapped[int] = mapped_column(Integer)
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    provider: Mapped[str] = mapped_column(String(20))
    provider_order_id: Mapped[str] = mapped_column(String(100), unique=True)
    provider_payment_id: Mapped[str | None] = mapped_column(String(100), unique=True, nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="created")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # The coupon used, if any. amount_cents and credits already include its effect.
    coupon_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("coupons.id"), nullable=True, index=True)
    coupon_code: Mapped[str | None] = mapped_column(String(40), nullable=True)


class CreditLedgerEntry(Base):
    """Append-only record of every credit movement; never updated or deleted."""
    __tablename__ = "credit_ledger"
    __table_args__ = (
        CheckConstraint("kind IN ('reserve', 'release', 'purchase', 'refund', 'adjust')",
                        name="ck_credit_ledger_kind"),
        CheckConstraint("bucket IN ('free', 'purchased')", name="ck_credit_ledger_bucket"),
        CheckConstraint("amount <> 0", name="ck_credit_ledger_amount"),
        # A reservation is reserved/released at most once per bucket, and a
        # payment is credited/refunded at most once, even under racing callers.
        Index("uq_credit_ledger_reservation_once", "reservation_id", "kind", "bucket", unique=True,
              postgresql_where=text("reservation_id IS NOT NULL")),
        Index("uq_credit_ledger_payment_once", "payment_id", "kind", unique=True,
              postgresql_where=text("payment_id IS NOT NULL")),
    )
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("credit_accounts.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))
    bucket: Mapped[str] = mapped_column(String(10))
    # Positive adds credits to the account, negative removes them.
    amount: Mapped[int] = mapped_column(Integer)
    reservation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("credit_reservations.id"), nullable=True)
    payment_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payments.id"), nullable=True)
    purchased_balance_after: Mapped[int] = mapped_column(Integer)
    note: Mapped[str | None] = mapped_column(String(250), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
