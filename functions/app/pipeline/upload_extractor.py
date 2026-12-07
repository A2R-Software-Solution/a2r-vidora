"""Audio from an uploaded file, read straight from Cloud Storage.

ffprobe and ffmpeg read the object over a signed HTTPS link, so the video
never lands on the worker's in-memory disk: only the extracted MP3 does
(the same file the YouTube path produces). Only network protocols are
allowed, so a crafted playlist or concat file cannot read local files."""
from __future__ import annotations

import asyncio
import json
import math
import shutil
import subprocess
from pathlib import Path

from app.core.config import settings
from app.integration import upload_storage
from app.middleware.logging import logger
from app.pipeline.youtube_downloader import DownloadResult, UnsupportedVideoError, VideoTooLongError

_PROTOCOLS = ["-protocol_whitelist", "https,tls,tcp"]
PROBE_TIMEOUT_SECONDS = 60


def _binaries() -> tuple[str, str]:
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        raise RuntimeError("ffmpeg and ffprobe are required for uploads.")
    return ffmpeg, ffprobe


def _is_picture(stream: dict) -> bool:
    # Cover art in an audio file is a one-frame "video" stream, not a picture to cut.
    return stream.get("codec_type") == "video" and not (stream.get("disposition") or {}).get("attached_pic")


def parse_probe(output: str) -> tuple[int, bool]:
    """Whole seconds of a file that has an audio stream, and whether it has a
    picture; raises when unusable."""
    try:
        info = json.loads(output or "{}")
    except json.JSONDecodeError as exc:
        raise UnsupportedVideoError("The uploaded file could not be read.") from exc
    streams = info.get("streams") or []
    if not any(s.get("codec_type") == "audio" for s in streams):
        raise UnsupportedVideoError("The uploaded file has no audio.")
    try:
        duration = float((info.get("format") or {}).get("duration"))
    except (TypeError, ValueError):
        raise UnsupportedVideoError("The uploaded file's length is unknown.") from None
    if not math.isfinite(duration) or duration <= 0:
        raise UnsupportedVideoError("The uploaded file's length is unknown.")
    return math.ceil(duration), any(_is_picture(s) for s in streams)


def _probe(ffprobe: str, url: str) -> tuple[int, bool]:
    result = subprocess.run(
        [ffprobe, "-v", "error", *_PROTOCOLS, "-show_entries",
         "format=duration:stream=codec_type:stream_disposition=attached_pic",
         "-of", "json", url],
        capture_output=True, text=True, timeout=PROBE_TIMEOUT_SECONDS)
    if result.returncode != 0:
        logger.warning("upload_probe_failed stderr=%s", result.stderr[-500:])
        raise UnsupportedVideoError("The uploaded file could not be read.")
    return parse_probe(result.stdout)


def _extract(ffmpeg: str, url: str, output: Path, limit_seconds: int) -> None:
    # -t caps the work even if the container lied about its length.
    result = subprocess.run(
        [ffmpeg, "-nostdin", "-v", "error", *_PROTOCOLS, "-i", url, "-map", "0:a:0",
         "-vn", "-sn", "-dn", "-ac", "1", "-c:a", "libmp3lame", "-b:a", f"{settings.audio_quality}k",
         "-t", str(limit_seconds), "-y", str(output)],
        capture_output=True, text=True, timeout=settings.upload_extract_timeout_seconds)
    if result.returncode != 0 or not output.exists() or output.stat().st_size == 0:
        logger.warning("upload_extract_failed code=%s stderr=%s", result.returncode, result.stderr[-500:])
        raise UnsupportedVideoError("Audio could not be extracted from the uploaded file.")


def _run(url: str, output_dir: str, max_duration_seconds: int) -> DownloadResult:
    ffmpeg, ffprobe = _binaries()
    duration, has_video = _probe(ffprobe, url)
    if duration > max_duration_seconds:
        raise VideoTooLongError(f"Upload duration {duration}s exceeds the {max_duration_seconds}s limit.")
    output = Path(output_dir) / "upload.mp3"
    _extract(ffmpeg, url, output, duration + 1)
    return DownloadResult(audio_path=output, title=None, duration=duration, has_video=has_video)


async def extract_audio(object_name: str, *, output_dir: str, max_duration_seconds: int) -> DownloadResult:
    """MP3 audio and length of an uploaded file, checked against the limit first."""
    url = await upload_storage.signed_read_url(
        object_name, valid_for=PROBE_TIMEOUT_SECONDS + settings.upload_extract_timeout_seconds + 300)
    result = await asyncio.to_thread(_run, url, output_dir, max_duration_seconds)
    logger.info("upload_audio_extracted object=%s duration=%s", object_name, result.duration)
    return result
