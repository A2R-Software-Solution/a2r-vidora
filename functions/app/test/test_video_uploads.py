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


def _probe(duration="125.2", streams=("video", "audio"), cover_art=False):
    return json.dumps({"format": {"duration": duration},
                       "streams": [{"codec_type": kind, "disposition": {"attached_pic": int(cover_art)}}
                                   for kind in streams]})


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
        self.assertEqual(parse_probe(_probe("125.2"))[0], 126)
        self.assertEqual(parse_probe(_probe("60", streams=("audio",)))[0], 60)

    def test_a_picture_is_a_video_stream_that_is_not_cover_art(self):
        self.assertTrue(parse_probe(_probe())[1])
        self.assertFalse(parse_probe(_probe(streams=("audio",)))[1])
        self.assertFalse(parse_probe(_probe(cover_art=True))[1])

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

    def test_purpose_is_analyze_unless_the_reels_page_says_so(self):
        base = {"filename": "a.mp4", "size_bytes": 10, "rights_confirmed": True}
        self.assertEqual(VideoUploadCreate(**base).purpose, "analyze")
        self.assertEqual(VideoUploadCreate(**base, purpose="reels").purpose, "reels")
        with self.assertRaises(ValidationError):
            VideoUploadCreate(**base, purpose="shorts")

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

        async def mark_metadata(v, *, title, duration, has_video=None):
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



class ReelsUploadTests(unittest.TestCase):
    """v2: a video uploaded on the Reels page keeps its file for a while and
    can be cut into reels; nothing else can."""

    def _video(self, **values):
        base = dict(source_type="upload", purpose="reels", has_video=True, upload_object="uploads/u/x.mp4",
                    upload_file_expires_at=datetime.now(timezone.utc) + timedelta(hours=1))
        base.update(values)
        return SimpleNamespace(**base)

    def test_reels_page_refuses_audio_before_anything_is_stored(self):
        from app.services.video_upload_service import VideoUploadService
        owner = SimpleNamespace(user_id=uuid.uuid4())
        with self.assertRaises(HTTPException) as caught:
            asyncio.run(VideoUploadService(None).create(owner, filename="talk.mp3", size_bytes=10,
                                                        duration_seconds=None, origin="x", purpose="reels"))
        self.assertEqual(caught.exception.status_code, 422)
        self.assertEqual(caught.exception.detail["code"], "REELS_NEED_VIDEO")

    def test_only_a_reels_video_keeps_its_file(self):
        from app.pipeline.pipeline import keeps_upload_file
        self.assertTrue(keeps_upload_file(self._video()))
        self.assertFalse(keeps_upload_file(self._video(purpose="analyze")))
        self.assertFalse(keeps_upload_file(self._video(has_video=False)))
        self.assertFalse(keeps_upload_file(self._video(has_video=None)))

    def test_reels_allowed_for_youtube_and_a_kept_reels_video(self):
        from app.services.short_service import ensure_reel_source
        ensure_reel_source(SimpleNamespace(source_type="youtube"))
        ensure_reel_source(self._video())

    def test_analyze_uploads_and_audio_never_make_reels(self):
        from app.services.short_service import ensure_reel_source
        for video in (self._video(purpose="analyze"), self._video(has_video=False)):
            with self.subTest(video=video), self.assertRaises(HTTPException) as caught:
                ensure_reel_source(video)
            self.assertEqual(caught.exception.detail["code"], "SHORTS_UNAVAILABLE_FOR_UPLOAD")

    def test_an_expired_or_deleted_file_asks_for_a_new_upload(self):
        from app.services.short_service import ensure_reel_source
        past = datetime.now(timezone.utc) - timedelta(seconds=1)
        for video in (self._video(upload_file_expires_at=past), self._video(upload_object=None),
                      self._video(upload_file_expires_at=None)):
            with self.subTest(video=video), self.assertRaises(HTTPException) as caught:
                ensure_reel_source(video)
            self.assertEqual(caught.exception.status_code, 410)
            self.assertEqual(caught.exception.detail["code"], "UPLOAD_FILE_EXPIRED")

    def test_an_upload_reel_seeks_into_the_signed_link_with_network_protocols_only(self):
        from app.pipeline import short_renderer
        calls = []

        def run(args, directory, timeout):
            calls.append(args)
            (Path(directory) / "short.mp4").write_bytes(b"x")

        import tempfile
        with tempfile.TemporaryDirectory() as directory,                 mock.patch.object(short_renderer, "_run", run),                 mock.patch.object(short_renderer, "_log_environment"),                 mock.patch.object(short_renderer, "prepare_captions"),                 mock.patch.object(short_renderer.shutil, "which", return_value="ffmpeg"):
            short_renderer.render_upload_short("https://storage.example/x.mp4?sig", 30, 75, [], directory,
                                               {"captions": [{"start": 0, "end": 2, "text": "hi"}]})
        args = calls[0]
        source = args.index("-i")
        self.assertEqual(args[source + 1], "https://storage.example/x.mp4?sig")
        self.assertEqual(args[args.index("-ss") + 1], "30")
        self.assertLess(args.index("-ss"), source)
        self.assertEqual(args[args.index("-protocol_whitelist") + 1], "https,tls,tcp")
        self.assertEqual(args[args.index("-t") + 1], "45")


if __name__ == "__main__":
    unittest.main()
