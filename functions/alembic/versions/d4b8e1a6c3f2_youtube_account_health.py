"""Per-account health of the YouTube cookie accounts, for the admin panel."""
from alembic import op
import sqlalchemy as sa

revision = "d4b8e1a6c3f2"
down_revision = "c7e2a9f4b1d6"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "youtube_account_health",
        sa.Column("secret_id", sa.String(255), primary_key=True),
        sa.Column("success_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("refused_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("rotated_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_success_at", sa.DateTime(timezone=True)),
        sa.Column("last_refused_at", sa.DateTime(timezone=True)),
        sa.Column("last_rotated_at", sa.DateTime(timezone=True)),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade():
    op.drop_table("youtube_account_health")
