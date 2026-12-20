from __future__ import annotations

import asyncio
import os
import re
import shlex
import shutil
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator

import yt_dlp

from app.core.config import settings
from app.middleware.logging import logger
from app.integration import secret_manager_client, youtube_account_health



class DownloadError(Exception):
    """Raised when yt-dlp fails to fetch audio or metadata for a video."""


class YouTubeBotChallengeError(DownloadError):
    """YouTube temporarily refused the server's download session."""


class YouTubeProxyError(YouTubeBotChallengeError):
    """The proxy of a YouTube account failed (down, refused the login, timed out).
    Users see it like a YouTube refusal ("try again later"); the failover treats it
    differently: the account is only set aside briefly, and nothing marks YouTube's
    verdict on it."""


_CREDENTIALS = re.compile(r"(://)[^/\s]*@")


def redact(text: str) -> str:
    """Hides the user name and password of any proxy URL ("scheme://user:pass@host")
    in `text`, so credentials never reach the logs or an error message."""
    return _CREDENTIALS.sub(lambda match: match.group(1) + "***@", text)


def pot_extractor_args() -> dict:
    """yt-dlp (Python API) extractor args pointing at the PO-token service, if configured."""
    url = (settings.pot_provider_url or "").strip()
    return {"youtubepot-bgutilhttp": {"base_url": [url]}} if url else {}


def pot_cli_args() -> list[str]:
    """The same setting as yt-dlp command-line arguments."""
    url = (settings.pot_provider_url or "").strip()
    return ["--extractor-args", f"youtubepot-bgutilhttp:base_url={url}"] if url else []


def is_youtube_bot_challenge(message: str) -> bool:
    normalized = message.casefold().translate({
        ord("\u2018"): "'",
        ord("\u2019"): "'",
        ord("\u02bc"): "'",
    })
    if "the page needs to be reloaded" in normalized:
        return True
    return "sign in" in normalized and (
        "confirm you're not a bot" in normalized
        or "confirm you are not a bot" in normalized
        or "confirm you're human" in normalized
        or "confirm you are human" in normalized
    )


_PROXY_FAILURES = ("unable to connect to proxy", "proxyerror", "proxy error", "tunnel connection failed",
                   "proxy authentication required", "cannot connect to proxy", "sockserror")


def is_proxy_failure(message: str) -> bool:
    normalized = message.casefold()
    return any(marker in normalized for marker in _PROXY_FAILURES)


def youtube_failure(message: str) -> YouTubeBotChallengeError | None:
    """The error a yt-dlp failure message stands for when it is the session's or the
    proxy's fault rather than the video's, else None."""
    if is_proxy_failure(message):
        return YouTubeProxyError("The proxy for this YouTube account failed.")
    if is_youtube_bot_challenge(message):
        return YouTubeBotChallengeError("YouTube session temporarily unavailable.")
    return None


class VideoTooLongError(Exception):
    """Raised when a video's duration exceeds the platform's processing limit."""


class UnsupportedVideoError(Exception):
    """Raised when a live or duration-less video cannot be processed safely."""


def _resolve_js_runtime() -> dict:
    """
    Locates the `deno` binary installed via the `deno` PyPI package on
    PATH (works the same way locally and on Cloud Run, since both
    resolve it from the active venv's bin/Scripts dir). Falls back to
    yt-dlp's own default resolution if not found on PATH, rather than
    silently disabling the JS runtime.
    """
    deno_path = shutil.which("deno")
    if deno_path:
        logger.info(f"Using deno JS runtime at: {deno_path}")
        return {"deno": {"path": deno_path}}

    logger.warning("deno binary not found on PATH; falling back to yt-dlp's default lookup")
    return {"deno": {}}


class _YtDlpLogger:
    """
    Routes yt-dlp's internal messages through our app logger instead of
    yt-dlp's default write_string(), which writes raw bytes to
    sys.stdout.buffer. Cloud Functions/Cloud Run wrap sys.stdout with a
    stream that doesn't support that raw-bytes write, which crashes with
    `TypeError: string argument expected, got 'bytes'` — this sidesteps
    that path entirely.
    """

    def debug(self, msg: str) -> None:
        if msg.startswith("[debug] "):
            logger.debug(redact(msg))
        else:
            logger.info(redact(msg))

    def info(self, msg: str) -> None:
        logger.info(redact(msg))

    def warning(self, msg: str) -> None:
        logger.warning(redact(msg))

    def error(self, msg: str) -> None:
        logger.error(redact(msg))


@dataclass(frozen=True)
class DownloadResult:
    audio_path: Path
    title: str | None
    duration: int | None
    # Uploads only: whether the file has a picture (reels need one).
    has_video: bool | None = None


@dataclass(frozen=True)
class YouTubeSession:
    """Everything one YouTube request needs: the account's cookies, its proxy, the
    PO-token service, the JS runtime and the timeouts. Every yt-dlp call takes these
    from here, so no call can reach YouTube with an account's cookies from the wrong IP.

    The proxy URL holds a password: it stays out of repr() and out of argv (the CLI
    reads it from a config file that lives next to the cookie file).
    """
    account: str
    cookiefile: str
    proxy: str | None = field(default=None, repr=False)
    proxy_config_file: str | None = field(default=None, repr=False)

    def ydl_options(self) -> dict:
        """Options for the yt-dlp Python API."""
        options = {
            "cookiefile": self.cookiefile,
            "extractor_args": pot_extractor_args(),
            "js_runtimes": _resolve_js_runtime(),
            "socket_timeout": settings.download_timeout_seconds,
            "retries": settings.download_retries,
            "fragment_retries": settings.download_retries,
        }
        if self.proxy:
            options["proxy"] = self.proxy
        return options

    def cli_args(self) -> list[str]:
        """The same settings as yt-dlp command-line arguments."""
        args = ["--cookies", self.cookiefile, "--js-runtimes", "deno", *pot_cli_args(),
                "--socket-timeout", str(settings.download_timeout_seconds),
                "--retries", str(settings.download_retries)]
        if self.proxy_config_file:
            args += ["--config-locations", self.proxy_config_file]
        return args


def _proxy_for(account: str, direct: set[str]) -> str | None:
    """The account's proxy, None when it has none or is set to go direct. A proxy
    secret that cannot be read stops the call unless going direct is allowed."""
    if account in direct:
        return None
    try:
        return secret_manager_client.get_youtube_proxy(account)
    except secret_manager_client.ProxyConfigError as exc:
        if settings.youtube_proxy_direct_fallback:
            logger.warning(f"{exc} Going direct for {account}.")
            return None
        raise YouTubeProxyError(str(exc)) from None


def _tree_bytes(directory: str) -> int:
    total = 0
    for path in Path(directory).rglob("*"):
        try:
            if path.is_file():
                total += path.stat().st_size
        except OSError:
            continue
    return total


@contextmanager
def _cookie_session(output_dir: str, exclude: set[str] = frozenset(),
                    direct: set[str] = frozenset()) -> Iterator[YouTubeSession]:
    """Writes one account's YouTube cookies to a temp file for one yt-dlp call
    and yields its YouTubeSession (cookie file, and the account's proxy if it has one).

    yt-dlp may rewrite that file with a refreshed session, and that is saved
    back to Secret Manager, but only when the call succeeded: after a refusal
    the file holds a degraded session, and saving it would overwrite cookies
    that were just rotated by hand. The file is deleted either way: it holds a
    live session and must not stay on disk longer than the call needs it.
    """
    secret_id, cookie_content = secret_manager_client.get_youtube_cookie(exclude)
    proxy = _proxy_for(secret_id, direct)
    cookie_file = tempfile.NamedTemporaryFile(
        mode="w", suffix=".txt", delete=False, dir=output_dir
    )
    proxy_file = None
    try:
        cookie_file.write(cookie_content)
        cookie_file.close()
        if proxy:
            proxy_file = tempfile.NamedTemporaryFile(mode="w", suffix=".conf", delete=False, dir=output_dir)
            try:
                os.chmod(proxy_file.name, 0o600)
            except OSError:
                pass  # not supported everywhere (Windows); the directory is private anyway
            proxy_file.write(f"--proxy {shlex.quote(proxy)}\n")
            proxy_file.close()
        yield YouTubeSession(secret_id, cookie_file.name, proxy, proxy_file.name if proxy_file else None)
        refreshed_content = Path(cookie_file.name).read_text(encoding="utf-8")
        if secret_manager_client.cookies_changed(cookie_content, refreshed_content):
            secret_manager_client.update_youtube_cookie(secret_id, refreshed_content)
            youtube_account_health.record(secret_id, "rotated")
    finally:
        Path(cookie_file.name).unlink(missing_ok=True)
        if proxy_file is not None:
            proxy_file.close()
            Path(proxy_file.name).unlink(missing_ok=True)


def with_cookie_failover(output_dir: str, body):
    """Runs `body(session)` with one account's YouTubeSession. When YouTube refuses
    the account it is set aside for a while; when its proxy fails it is set aside
    briefly (or, if `youtube_proxy_direct_fallback` is on, tried once without its
    proxy). Either way the same call is retried with the next account."""
    tried: set[str] = set()
    direct: set[str] = set()
    while True:
        session = None
        try:
            with _cookie_session(output_dir, tried, direct) as session:
                before = _tree_bytes(output_dir)
                result = body(session)
                downloaded = max(_tree_bytes(output_dir) - before, 0)
            youtube_account_health.record(session.account, "success", downloaded_bytes=downloaded)
            return result
        except YouTubeProxyError:
            if session is None:
                raise
            current = session.account
            youtube_account_health.record(current, "proxy_error")
            if session.proxy and settings.youtube_proxy_direct_fallback and current not in direct:
                direct.add(current)
                continue
            tried.add(current)
            secret_manager_client.report_bad_youtube_proxy(current)
            if len(tried) >= len(settings.youtube_cookie_secret_ids):
                raise
        except YouTubeBotChallengeError:
            if session is None:
                raise
            current = session.account
            tried.add(current)
            secret_manager_client.report_bad_youtube_cookie(current)
            youtube_account_health.record(current, "refused")
            if len(tried) >= len(settings.youtube_cookie_secret_ids):
                raise


def _run_download(youtube_url: str, output_dir: str, max_duration_seconds: int) -> DownloadResult:
    """Synchronous yt-dlp call — executed off the event loop by the caller."""
    output_template = str(Path(output_dir) / "%(id)s.%(ext)s")

    def attempt(session: YouTubeSession):
        ydl_opts = {
            **session.ydl_options(),
            "format": "bestaudio/best",
            "outtmpl": output_template,
            "postprocessors": [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": settings.audio_quality,
                }
            ],
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "nocheckcertificate": False,
            "logger": _YtDlpLogger(),
        }

        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                # Check metadata before spending bandwidth on the audio.
                probe_info = ydl.extract_info(youtube_url, download=False)
                if not probe_info:
                    raise DownloadError("yt-dlp returned no video metadata.")

                live_status = probe_info.get("live_status")
                if probe_info.get("is_live") or live_status in {"is_live", "is_upcoming"}:
                    raise UnsupportedVideoError("Live and upcoming streams are not supported.")

                probe_duration = probe_info.get("duration")
                if probe_duration is None:
                    raise UnsupportedVideoError("Video duration is unavailable.")
                if probe_duration > max_duration_seconds:
                    raise VideoTooLongError(
                        f"Video duration {probe_duration}s exceeds the "
                        f"{max_duration_seconds}s limit."
                    )

                return ydl.extract_info(youtube_url, download=True)
        except yt_dlp.utils.DownloadError as exc:
            failure = youtube_failure(str(exc))
            if failure:
                raise failure from exc
            raise DownloadError(f"yt-dlp failed for {youtube_url}: {redact(str(exc))}") from exc

    info = with_cookie_failover(output_dir, attempt)

    duration = info.get("duration")
    if duration is None:
        raise UnsupportedVideoError("Downloaded video duration is unavailable.")
    if duration > max_duration_seconds:
        raise VideoTooLongError(
            f"Video duration {duration}s exceeds the {max_duration_seconds}s limit."
        )

    video_id = info["id"]
    audio_path = Path(output_dir) / f"{video_id}.mp3"
    if not audio_path.exists():
        raise DownloadError(f"Expected audio file not found at {audio_path}.")

    return DownloadResult(
        audio_path=audio_path,
        title=info.get("title"),
        duration=duration,
    )


async def download_audio(youtube_url: str, *, output_dir: str, max_duration_seconds: int | None = None) -> DownloadResult:
    """
    Downloads best-available audio for `youtube_url` into `output_dir`
    as an mp3, and returns its path plus title/duration metadata.

    Caller owns `output_dir` lifecycle (create before, clean up after —
    see pipeline.py which uses a TemporaryDirectory context manager).
    Runs the blocking yt-dlp call in a thread executor.
    """
    logger.info(f"Downloading audio for {youtube_url}")
    loop = asyncio.get_running_loop()
    limit = max_duration_seconds or settings.max_video_duration_seconds
    result = await loop.run_in_executor(None, _run_download, youtube_url, output_dir, limit)
    logger.info(f"Downloaded audio: {result.audio_path} (duration={result.duration}s)")
    return result


def make_temp_dir() -> tempfile.TemporaryDirectory:
    """Convenience factory so pipeline.py doesn't import tempfile directly."""
    return tempfile.TemporaryDirectory(prefix="vidoraai_")
