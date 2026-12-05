"""Offline checks for uploaded video/audio analysis: file rules, the probe
parser, schemas and the pipeline's source choice. No cloud calls or DB."""
import asyncio
import json
import unittest
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from fastapi import HTTPException
from pydantic import ValidationError

from app.core.config import settings
from app.models.video_model import VideoStatus
from app.pipeline.upload_extractor import parse_probe
from app.pipeline.youtube_downloader import DownloadResult, UnsupportedVideoError
from app.schemas.video_schema import VideoResponse, VideoUploadCreate
from app.services.video_upload_service import clean_filename, file_kind, max_bytes, title_for


def _probe(duration="125.2", streams=("video", "audio")):
    return json.dumps({"format": {"duration": duration},
                       "streams": [{"codec_type": kind} for kind in streams]})


class FileRuleTests(unittest.TestCase):
    def test_video_and_audio_files_are_recognised_by_extension(self):
        self.assertEqual(file_kind("Lecture.MP4"), ("mp4", "video", "video/mp4"))
        self.assertEqual(file_kind("talk.mkv")[1], "video")
        self.assertEqual(file_kind("podcast.m4a"), ("m4a", "audio", "audio/mp4"))
        self.assertEqual(file_kind("song.mp3")[1], "audio")

    def test_other_files_are_refused(self):
        for name in ("notes.pdf", "playlist.m3u8", "list.txt", "noextension", "video.mp4.exe"):
            with self.subTest(name=name), self.assertRaises(HTTPException) as caught:
                file_kind(name)
            self.assertEqual(caught.exception.status_code, 422)

    def test_audio_has_its_own_smaller_limit(self):
        self.assertEqual(max_bytes("video"), settings.upload_max_video_bytes)
        self.assertEqual(max_bytes("audio"), settings.upload_max_audio_bytes)

    def test_file_names_lose_folders_and_control_characters(self):
        self.assertEqual(clean_filename("C:\\Users\\me\\My  talk.mp4"), "My talk.mp4")
        self.assertEqual(clean_filename("../../etc/passwd\x00.mp3"), "passwd.mp3")
        self.assertEqual(clean_filename("   "), "upload")
        self.assertLessEqual(len(clean_filename("a" * 400 + ".mp4")), 200)

    def test_title_is_the_name_without_extension(self):
        self.assertEqual(title_for("Team sync 3 Dec.mov"), "Team sync 3 Dec")


class ProbeTests(unittest.TestCase):
    def test_length_is_rounded_up_to_whole_seconds(self):
        self.assertEqual(parse_probe(_probe("125.2")), 126)
        self.assertEqual(parse_probe(_probe("60", streams=("audio",))), 60)

    def test_files_without_audio_or_length_are_unsupported(self):
        for output in (_probe(streams=("video",)), _probe(duration="N/A"), _probe(duration="0"),
                       _probe(duration="inf"), "not json", ""):
            with self.subTest(output=output), self.assertRaises(UnsupportedVideoError):
                parse_probe(output)


class SchemaTests(unittest.TestCase):
    def test_upload_needs_rights_confirmation(self):
        base = {"filename": "a.mp4", "size_bytes": 10}
        with self.assertRaises(ValidationError):
            VideoUploadCreate(**base)
        with self.assertRaises(ValidationError):
            VideoUploadCreate(**base, rights_confirmed=False)
        self.assertTrue(VideoUploadCreate(**base, rights_confirmed=True).rights_confirmed)

    def test_size_and_duration_must_be_positive(self):
        for extra in ({"size_bytes": 0}, {"duration_seconds": 0}):
            with self.subTest(extra=extra), self.assertRaises(ValidationError):
                VideoUploadCreate(**{"filename": "a.mp4", "size_bytes": 10, "rights_confirmed": True, **extra})

    def test_an_uploaded_video_has_no_youtube_link(self):
        now = datetime.now(timezone.utc)
        response = VideoResponse.model_validate(SimpleNamespace(
            id=uuid.uuid4(), user_id=uuid.uuid4(), source_type="upload", youtube_id=None, youtube_url=None,
            title="Lecture", duration=None, status=VideoStatus.PROCESSING, summary=None,
            processing_stage="queued", processing_total_chunks=0, processing_completed_chunks=0,
            created_at=now, expires_at=now + timedelta(hours=24)))
        self.assertEqual(response.source_type, "upload")
        self.assertIsNone(response.youtube_url)


class PipelineSourceTests(unittest.TestCase):
    """The worker picks the uploaded file over yt-dlp and keeps the file name."""

    def _video(self, **values):
        base = dict(id=uuid.uuid4(), user_id=None, guest_key=None, status=VideoStatus.PROCESSING,
                    source_type="upload", upload_object="uploads/u/x.mp4", youtube_url=None,
                    title="My lecture", priority=False)
        base.update(values)
        return SimpleNamespace(**base)

    def _run(self, video, extract_error=None):
        from app.pipeline import pipeline

        calls = {}

        async def extract(object_name, *, output_dir, max_duration_seconds):
            calls["object"] = object_name
            if extract_error:
                raise extract_error
            return DownloadResult(audio_path=Path(output_dir) / "upload.mp3", title=None, duration=90)

        async def download(*args, **kwargs):
            calls["youtube"] = True
            raise AssertionError("yt-dlp must not run for uploads")

        service = mock.MagicMock()
        service.get_for_processing = mock.AsyncMock(return_value=video)

        async def mark_metadata(v, *, title, duration):
            calls["title"] = title
            return v
        service.mark_metadata = mark_metadata

        async def mark_failed(v, *, reason=None):
            calls["reason"] = reason
            return v
        service.mark_failed = mark_failed
        service.mark_progress = mock.AsyncMock(side_effect=lambda v, **k: v)

        @contextmanager
        def tmp():
            yield "tmp"

        stop = RuntimeError("stop after metadata")
        db = mock.MagicMock()
        db.rollback = mock.AsyncMock()
        with mock.patch.object(pipeline, "VideoService", return_value=service), \
                mock.patch.object(pipeline, "make_temp_dir", tmp), \
                mock.patch.object(pipeline.upload_extractor, "extract_audio", extract), \
                mock.patch.object(pipeline, "download_audio", download), \
                mock.patch.object(pipeline.audio_chunker, "prepare_audio_async",
                                  mock.AsyncMock(side_effect=stop)):
            with self.assertRaises(pipeline.PipelineError):
                asyncio.run(pipeline.run_pipeline(video.id, None, db=db))
        return calls

    def test_upload_audio_comes_from_storage_and_keeps_the_file_name(self):
        calls = self._run(self._video())
        self.assertEqual(calls["object"], "uploads/u/x.mp4")
        self.assertEqual(calls["title"], "My lecture")
        self.assertNotIn("youtube", calls)

    def test_unreadable_upload_fails_with_its_own_reason(self):
        calls = self._run(self._video(), extract_error=UnsupportedVideoError("no audio"))
        self.assertEqual(calls["reason"], "unreadable_upload")

    def test_missing_file_is_an_unreadable_upload(self):
        calls = self._run(self._video(upload_object=None))
        self.assertEqual(calls["reason"], "unreadable_upload")
        self.assertNotIn("object", calls)


if __name__ == "__main__":
    unittest.main()
