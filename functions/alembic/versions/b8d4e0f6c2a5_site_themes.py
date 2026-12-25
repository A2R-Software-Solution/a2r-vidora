"""Festival themes an admin schedules from the admin panel."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "b8d4e0f6c2a5"
down_revision = "a7c3d9e5b1f4"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "site_themes",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("opening", sa.String(20), nullable=False),
        sa.Column("effect", sa.String(20), nullable=False),
        sa.Column("message", sa.String(80), nullable=True),
        sa.Column("accent_color", sa.String(7), nullable=True),
        sa.Column("intensity", sa.String(10), nullable=False, server_default="medium"),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_by", sa.String(320), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("opening IN ('christmas', 'new_year', 'message', 'none')", name="ck_site_theme_opening"),
        sa.CheckConstraint("effect IN ('snow', 'confetti', 'sparkles', 'none')", name="ck_site_theme_effect"),
        sa.CheckConstraint("intensity IN ('low', 'medium', 'high')", name="ck_site_theme_intensity"),
        sa.CheckConstraint("opening <> 'none' OR effect <> 'none'", name="ck_site_theme_has_animation"),
        sa.CheckConstraint("ends_at IS NULL OR ends_at > starts_at", name="ck_site_theme_dates"),
    )


def downgrade():
    op.drop_table("site_themes")
