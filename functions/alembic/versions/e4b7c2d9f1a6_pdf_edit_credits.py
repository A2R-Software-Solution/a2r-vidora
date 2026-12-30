"""Lets credits be charged for AI edits of a PDF.

Run this before deploying the code that uses it. It only allows one more value,
so the code before it keeps working.
"""
from alembic import op

revision = "e4b7c2d9f1a6"
down_revision = "d2f6a8c4e0b7"
branch_labels = None
depends_on = None

_SOURCE_CHECK = "ck_credit_reservation_source"


def upgrade():
    op.drop_constraint(_SOURCE_CHECK, "credit_reservations", type_="check")
    op.create_check_constraint(_SOURCE_CHECK, "credit_reservations",
        "source_type IN ('video', 'short', 'audio_merge', 'download', 'document', 'pdf_edit')")


def downgrade():
    # Fails while such reservations exist; the credit history must not be lost silently.
    op.drop_constraint(_SOURCE_CHECK, "credit_reservations", type_="check")
    op.create_check_constraint(_SOURCE_CHECK, "credit_reservations",
        "source_type IN ('video', 'short', 'audio_merge', 'download', 'document')")
