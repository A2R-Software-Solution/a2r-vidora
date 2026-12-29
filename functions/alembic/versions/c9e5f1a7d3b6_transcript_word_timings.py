"""Real word times per transcript chunk, for captions.

Run this before deploying the code that maps the column: inserts and caption
queries name it. The code before it ignores the column.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = "c9e5f1a7d3b6"
down_revision = "b8d4e0f6c2a5"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("transcript_chunks", sa.Column("word_timings", JSONB(), nullable=True))


def downgrade():
    op.drop_column("transcript_chunks", "word_timings")
