"""Reels from uploaded videos: an upload made on the Reels page keeps its file
for a short while so clips can be cut from it."""
from alembic import op
import sqlalchemy as sa

revision = "c7d2f9a4e1b3"
down_revision = "a6c3e8f1d2b9"
branch_labels = None
depends_on = None


def upgrade():
    # "analyze" (Analyze page) or "reels" (Reels page; the file is kept).
    op.add_column("video_uploads", sa.Column("purpose", sa.String(10), nullable=False, server_default="analyze"))
    op.create_check_constraint("ck_video_upload_purpose", "video_uploads", "purpose IN ('analyze', 'reels')")
    op.add_column("videos", sa.Column("purpose", sa.String(10), nullable=False, server_default="analyze"))
    op.create_check_constraint("ck_video_purpose", "videos", "purpose IN ('analyze', 'reels')")
    # Whether the uploaded file has a picture (ffprobe); null for YouTube links.
    op.add_column("videos", sa.Column("has_video", sa.Boolean()))
    # Until then a kept upload may be cut into reels; the cleanup job deletes it after.
    op.add_column("videos", sa.Column("upload_file_expires_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("videos", "upload_file_expires_at")
    op.drop_column("videos", "has_video")
    op.drop_constraint("ck_video_purpose", "videos", type_="check")
    op.drop_column("videos", "purpose")
    op.drop_constraint("ck_video_upload_purpose", "video_uploads", type_="check")
    op.drop_column("video_uploads", "purpose")
