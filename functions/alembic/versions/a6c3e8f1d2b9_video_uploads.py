"""Uploaded video/audio files as a second analysis source next to YouTube links."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = "a6c3e8f1d2b9"
down_revision = "d4b8e1a6c3f2"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("videos", sa.Column("source_type", sa.String(16), nullable=False, server_default="youtube"))
    op.create_check_constraint("ck_video_source_type", "videos", "source_type IN ('youtube', 'upload')")
    # Storage object of an uploaded file; cleared once the file is deleted.
    op.add_column("videos", sa.Column("upload_object", sa.String(300)))
    op.alter_column("videos", "youtube_id", existing_type=sa.String(250), nullable=True)
    op.alter_column("videos", "youtube_url", existing_type=sa.String(500), nullable=True)
    op.create_check_constraint("ck_video_youtube_source", "videos",
                               "source_type <> 'youtube' OR (youtube_id IS NOT NULL AND youtube_url IS NOT NULL)")

    op.create_table("video_uploads",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("object_name", sa.String(300), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("content_type", sa.String(100), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("rights_confirmed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("kind IN ('video', 'audio')", name="ck_video_upload_kind"),
        sa.CheckConstraint("size_bytes > 0", name="ck_video_upload_size"))
    op.create_index("ix_video_uploads_user_id", "video_uploads", ["user_id"])
    op.create_index("ix_video_uploads_expires_at", "video_uploads", ["expires_at"])


def downgrade():
    op.drop_index("ix_video_uploads_expires_at", "video_uploads")
    op.drop_index("ix_video_uploads_user_id", "video_uploads")
    op.drop_table("video_uploads")
    # Uploaded analyses have no YouTube link and cannot survive the downgrade.
    op.execute("DELETE FROM transcript_chunks WHERE video_id IN (SELECT id FROM videos WHERE source_type = 'upload')")
    op.execute("DELETE FROM qa_logs WHERE video_id IN (SELECT id FROM videos WHERE source_type = 'upload')")
    op.execute("DELETE FROM shorts WHERE video_id IN (SELECT id FROM videos WHERE source_type = 'upload')")
    op.execute("DELETE FROM videos WHERE source_type = 'upload'")
    op.drop_constraint("ck_video_youtube_source", "videos", type_="check")
    op.alter_column("videos", "youtube_url", existing_type=sa.String(500), nullable=False)
    op.alter_column("videos", "youtube_id", existing_type=sa.String(250), nullable=False)
    op.drop_column("videos", "upload_object")
    op.drop_constraint("ck_video_source_type", "videos", type_="check")
    op.drop_column("videos", "source_type")
