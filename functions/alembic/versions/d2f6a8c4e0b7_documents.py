"""PDF chat: documents, their text chunks and their questions.

Run this before deploying the code that uses it. It only adds tables and one
allowed value, so the code before it keeps working.
"""
from alembic import op
from pgvector.sqlalchemy import Vector
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import TSVECTOR, UUID

revision = "d2f6a8c4e0b7"
down_revision = "c9e5f1a7d3b6"
branch_labels = None
depends_on = None

_SOURCE_CHECK = "ck_credit_reservation_source"


def upgrade():
    op.drop_constraint(_SOURCE_CHECK, "credit_reservations", type_="check")
    op.create_check_constraint(_SOURCE_CHECK, "credit_reservations",
        "source_type IN ('video', 'short', 'audio_merge', 'download', 'document')")

    op.create_table("documents",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("attempt_id", UUID(as_uuid=True), nullable=False),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("page_count", sa.Integer(), nullable=False),
        sa.Column("text_page_count", sa.Integer(), nullable=False),
        sa.Column("char_count", sa.Integer(), nullable=False),
        sa.Column("chunk_count", sa.Integer(), nullable=False),
        sa.Column("embedded_chunk_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("credit_cost", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("error_code", sa.String(50)),
        sa.Column("summary", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("status IN ('queued', 'processing', 'completed', 'failed')", name="ck_document_status"),
        sa.CheckConstraint("page_count > 0 AND text_page_count BETWEEN 1 AND page_count",
                           name="ck_document_pages"))
    op.create_index("ix_documents_user_created", "documents", ["user_id", "created_at"])
    op.create_index("ix_documents_expires_at", "documents", ["expires_at"])

    op.create_table("document_chunks",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("document_id", UUID(as_uuid=True),
                  sa.ForeignKey("documents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("page", sa.Integer(), nullable=False),
        sa.Column("chunk_text", sa.Text(), nullable=False),
        sa.Column("embedding", Vector(384)),
        sa.Column("search_vector", TSVECTOR(),
                  sa.Computed("to_tsvector('english', chunk_text)", persisted=True)),
        sa.UniqueConstraint("document_id", "position", name="uq_document_chunk_position"))
    # No vector or full-text index: every search is limited to one document's few
    # hundred chunks, which the unique index above finds.

    op.create_table("document_questions",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("document_id", UUID(as_uuid=True),
                  sa.ForeignKey("documents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False))
    op.create_index("ix_document_questions_document_created", "document_questions", ["document_id", "created_at"])


def downgrade():
    # Fails while document reservations exist; the credit history must not be lost silently.
    op.drop_table("document_questions")
    op.drop_table("document_chunks")
    op.drop_table("documents")
    op.drop_constraint(_SOURCE_CHECK, "credit_reservations", type_="check")
    op.create_check_constraint(_SOURCE_CHECK, "credit_reservations",
        "source_type IN ('video', 'short', 'audio_merge', 'download')")
