"""Proxy failures and downloaded bytes per YouTube cookie account."""
from alembic import op
import sqlalchemy as sa

revision = "a7c3d9e5b1f4"
down_revision = "c7d2f9a4e1b3"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("youtube_account_health", sa.Column(
        "proxy_error_count", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("youtube_account_health", sa.Column(
        "bytes_total", sa.BigInteger(), nullable=False, server_default="0"))
    op.add_column("youtube_account_health", sa.Column(
        "last_proxy_error_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("youtube_account_health", "last_proxy_error_at")
    op.drop_column("youtube_account_health", "bytes_total")
    op.drop_column("youtube_account_health", "proxy_error_count")
