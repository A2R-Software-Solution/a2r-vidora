"""Bounded subprocesses and temporary files for captioned, styled MP4 clips."""
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from app.core.config import settings
from app.middleware.logging import logger
from app.pipeline.short_ass import build_ass, output_size
from app.pipeline.short_catalog import FONTS, devanagari_font_file, font_file
from app.pipeline.youtube_downloader import YouTubeSession, redact, with_cookie_failover, youtube_failure
from app.schemas.short_schema import MAX_CAPTIONS, MAX_CAPTION_CHARS, MAX_TOTAL_CAPTION_CHARS, ShortOptions


def _log_stderr(stderr, reason):
    """Logs the tail of stderr and returns it, so callers can classify the failure."""
    try:
        stderr.seek(0)
        text = redact(stderr.read()[-2000:].decode("utf-8", "replace").strip())
        logger.error("media_command_failed reason=%s stderr=%s", reason, " | ".join(text.splitlines()[-20:]))
        return text
    finally:
        stderr.close()


def _run(args, directory, timeout):
    # Keep stderr so failures are diagnosable; a temp file avoids pipe deadlocks.
    stderr = tempfile.TemporaryFile()
    process = subprocess.Popen(args, cwd=directory, stdout=subprocess.DEVNULL,
                               stderr=stderr, start_new_session=os.name != "nt")
    try:
        code = process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        # yt-dlp can start FFmpeg children; terminate the entire process group.
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True)
        else:
            import signal
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        _log_stderr(stderr, "timed out")
        raise RuntimeError("Media operation timed out.") from None
    if code:
        failure = youtube_failure(_log_stderr(stderr, f"exit code {code}"))
        if failure:
            raise failure
        raise RuntimeError("Media operation failed.")
    stderr.close()


def _srt_time(seconds):
    millis = max(0, round(seconds * 1000))
    hours, millis = divmod(millis, 3600000)
    minutes, millis = divmod(millis, 60000)
    secs, millis = divmod(millis, 1000)
    return f"{hours:02}:{minutes:02}:{secs:02},{millis:03}"


_MARKUP = re.compile(r"[<>{}\\]")


# Unlike _MARKUP this also drops control characters, which the ASS builder would
# turn into spaces: that would change the word count under the word times.
_NOT_SPOKEN = re.compile(r"[\x00-\x1f\x7f<>{}\\]")
_SENTENCE_END = re.compile(r"[.!?।॥…][\"'”’)\]]*$")
_CLAUSE_END = re.compile(r"[,;:–—][\"'”’)\]]*$")
_MIN_CUE_SECONDS = 0.5
# (words, characters, silence that always ends a line) per line. The first level
# reads well; the others are only for clips that would need too many lines.
_LINE_LEVELS = ((8, 42, 1.0), (10, 60, 1.5), (14, 90, 3.0), (30, MAX_CAPTION_CHARS, 60.0))


def _timed_words(chunk):
    """[(word, start, end)] in video seconds, or None when the chunk has no usable timings."""
    timings = getattr(chunk, "word_timings", None)
    words = chunk.chunk_text.split()
    if not timings or not words or len(timings) != 2 * len(words):
        return None
    return [(word, timings[2 * i] / 100, timings[2 * i + 1] / 100) for i, word in enumerate(words)]


def _split_lines(words, max_words, max_chars, hard_pause):
    """Index ranges of the lines for [(text, start, end)]: the cheapest split, where
    ending a line at a pause or a sentence end is free and in mid-phrase is not."""
    # A lone punctuation mark belongs to the word before it.
    marks = [not any(char.isalnum() for char in text) for text, _, _ in words]

    def gap(i):  # silence before word i
        return 0 if marks[i] else words[i][1] - words[i - 1][2]

    def break_cost(i):  # of ending a line before word i
        if i < len(words) and marks[i]:
            return 9
        if i == len(words) or gap(i) >= 0.35 or _SENTENCE_END.search(words[i - 1][0]):
            return 0
        return 1 if _CLAUSE_END.search(words[i - 1][0]) else 3

    best = [(0, 0)]  # cost of the best split of words[:i], and where its last line starts
    for i in range(1, len(words) + 1):
        options = []
        chars = -1
        inside = 0
        for j in range(i - 1, max(-1, i - 1 - max_words), -1):
            chars += len(words[j][0]) + 1
            if j < i - 1:
                if chars > max_chars or gap(j + 1) >= hard_pause:
                    break
                # A pause or a sentence end in the middle of a line reads badly.
                inside += 2 if break_cost(j + 1) == 0 else 0
            count = i - j
            size = 3 * max(0, 3 - count) + max(0, count - 7)
            options.append((best[j][0] + 1 + size + inside + break_cost(i), j))
        best.append(min(options))
    lines = []
    i = len(words)
    while i:
        lines.append((best[i][1], i))
        i = best[i][1]
    return lines[::-1]


def _timed_cues(words, start, end, floor, max_lines):
    """Lines cut at natural places from [(word, start, end)] in video seconds.
    No line starts before `floor` (clip seconds, where the previous line ended)."""
    duration = float(end - start)
    spoken = []
    previous = floor - 0.01
    for text, left, right in words:
        text = _NOT_SPOKEN.sub("", text)[:MAX_CAPTION_CHARS]
        # The clip's edge cuts through words: keep the ones mostly inside it.
        if not text or not start <= (left + right) / 2 < end:
            continue
        left = round(max(left - start, previous + 0.01), 2)
        if left >= duration:
            break
        spoken.append((text, left, round(max(left, min(right - start, duration)), 2)))
        previous = left
    if not spoken:
        return []
    for level in _LINE_LEVELS:
        lines = _split_lines(spoken, *level)
        if len(lines) <= max_lines:
            break
    cues = []
    for first, last in lines[:max_lines]:
        left = spoken[first][1]
        # Long enough to be seen, but never into the next line.
        limit = spoken[last][1] if last < len(spoken) else duration
        right = min(max(max(word[2] for word in spoken[first:last]), left + _MIN_CUE_SECONDS), limit)
        cues.append({"start": left, "end": round(right, 2), "text": " ".join(word[0] for word in spoken[first:last]),
                     "word_starts": [word[1] for word in spoken[first:last]]})
    return cues


def caption_cues(chunks, start, end):
    """Phrase cues from transcript chunks, in seconds from `start`.

    Chunks with word timings give lines cut at pauses and sentence ends, with
    `word_starts`. Older chunks have none: their words are spread evenly."""
    timed = [_timed_words(chunk) for chunk in chunks]
    if not any(timed):
        return _spread_cues(chunks, start, end)
    cues = []
    pending = []

    def flush():
        floor = cues[-1]["end"] if cues else 0.0
        cues.extend(_timed_cues(pending, start, end, floor, max(1, MAX_CAPTIONS - len(cues))))
        pending.clear()

    for chunk, words in zip(chunks, timed):
        if words:
            # Neighbouring chunks are one stream: a chunk edge is no reason to break a line.
            pending.extend(words)
            continue
        flush()
        cues.extend({**cue, "start": float(cue["start"]), "end": float(cue["end"])}
                    for cue in _spread_cues([chunk], start, end, cues[-1]["end"] if cues else 0.0))
    flush()
    total = 0
    for index, cue in enumerate(cues[:MAX_CAPTIONS]):
        total += len(cue["text"])
        if total > MAX_TOTAL_CAPTION_CHARS:
            return cues[:index]
    return cues[:MAX_CAPTIONS]


def has_captions(chunks, start, end):
    """Whether a clip of this range would get any caption from the transcript."""
    if any(_timed_words(chunk) for chunk in chunks):
        return bool(caption_cues(chunks, start, end))
    return any(chunk.chunk_text.strip() for chunk in chunks)


def _spread_cues(chunks, start, end, previous_end=0.0):
    """Approximate cues for chunks without word timings: each chunk's words are
    spread evenly over it."""
    cues = []
    for chunk in chunks:
        words = _MARKUP.sub("", chunk.chunk_text).split()
        if not words or chunk.end_time <= chunk.start_time:
            continue
        for index in range(0, len(words), 8):
            left = chunk.start_time + (chunk.end_time - chunk.start_time) * index / len(words)
            right = chunk.start_time + (chunk.end_time - chunk.start_time) * min(index + 8, len(words)) / len(words)
            left, right = max(left, start) - start, min(right, end) - start
            left = max(left, previous_end)
            if right <= left:
                continue
            cues.append({"start": left, "end": right, "text": " ".join(words[index:index + 8])})
            previous_end = right
    return cues


def caption_text(chunks, start, end):
    """The same cues as SRT text."""
    return "\n".join(
        f"{number}\n{_srt_time(cue['start'])} --> {_srt_time(cue['end'])}\n{cue['text']}\n"
        for number, cue in enumerate(caption_cues(chunks, start, end), 1))


_environment_checked = False


def _log_environment(ffmpeg):
    """Once per process: log whether this runtime can render styled captions, so a
    missing encoder, filter or font shows up in the logs instead of as a bare failure."""
    global _environment_checked
    if _environment_checked:
        return
    _environment_checked = True
    try:
        def listing(flag):
            return subprocess.run([ffmpeg, "-hide_banner", flag], capture_output=True, text=True, timeout=20).stdout
        missing_fonts = [key for key in FONTS if not font_file(key).is_file()]
        if not devanagari_font_file().is_file():
            missing_fonts.append("devanagari")
        logger.info("short_render_environment libx264=%s ass_filter=%s missing_fonts=%s",
                    " libx264 " in listing("-encoders"), " ass " in listing("-filters"), missing_fonts or "none")
    except Exception:
        logger.exception("short_render_environment_check_failed")


def prepare_captions(directory, options, cues):
    """Writes captions.ass and the one font file it needs into `directory`."""
    style = options["style"]
    directory = Path(directory)
    (directory / "captions.ass").write_text(build_ass(cues, style, options["ratio"]), encoding="utf-8")
    fonts = directory / "fonts"
    fonts.mkdir(exist_ok=True)
    shutil.copyfile(font_file(style["font"]), fonts / FONTS[style["font"]]["file"])
    # Hindi captions: the Latin fonts have no Devanagari glyphs.
    shutil.copyfile(devanagari_font_file(), fonts / devanagari_font_file().name)


def _prepare(start, end, chunks, directory, options):
    """FFmpeg's path and the validated options, with captions written to `directory`."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg is required.")
    _log_environment(ffmpeg)
    options = ShortOptions.model_validate(options or {}).model_dump()
    cues = options["captions"] if options["captions"] is not None else caption_cues(chunks, start, end)
    if not cues:
        raise ValueError("No captions available for this range.")
    prepare_captions(directory, options, cues)
    return ffmpeg, options


def render_short(url, start, end, chunks, directory, options=None):
    import sys
    directory = Path(directory)
    ffmpeg, options = _prepare(start, end, chunks, directory, options)
    def download(session: YouTubeSession):
        # Fetch only the requested section, not a multi-hour source video.
        _run([sys.executable, "-m", "yt_dlp", "--no-playlist", "--no-warnings",
              *session.cli_args(),
              "--download-sections", f"*{start}-{end}", "--force-keyframes-at-cuts",
              "-f", "bv*[height<=720]+ba/b[height<=720]", "--merge-output-format", "mp4",
              "-o", "source.%(ext)s", url], directory, settings.shorts_timeout_seconds // 2)

    # A refused account is set aside and the next one tried, as for analysis; a
    # session refreshed by a successful download is saved back by the helper.
    with_cookie_failover(str(directory), download)
    sources = [p for p in directory.glob("source.*") if p.suffix in {".mp4", ".webm", ".mkv"}]
    if len(sources) != 1:
        raise RuntimeError("Source clip is unavailable.")
    return render_local(sources[0], end - start, directory, ffmpeg, options)


def render_upload_short(source_url, start, end, chunks, directory, options=None):
    """A reel cut from an uploaded video, read over a signed HTTPS link: FFmpeg
    seeks to `start` with range requests, so only the clip's bytes are fetched."""
    directory = Path(directory)
    ffmpeg, options = _prepare(start, end, chunks, directory, options)
    return render_local(source_url, end - start, directory, ffmpeg, options, seek=start)


def build_filter(options):
    """The filter graph: fit the picture to the chosen frame, then burn in captions."""
    width, height = output_size(options["ratio"])
    background = options["background"]
    captions = "ass=captions.ass:fontsdir=fonts[out]"
    if background == "fill":
        picture = f"[0:v]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1"
    elif background == "solid":
        colour = "0x" + options["background_color"].lstrip("#").upper()
        picture = (f"[0:v]scale={width}:{height}:force_original_aspect_ratio=decrease,"
                   f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color={colour},setsar=1")
    else:
        picture = (
            "[0:v]split=2[bg][fg];"
            f"[bg]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},boxblur=20:2[back];"
            f"[fg]scale={width}:{height}:force_original_aspect_ratio=decrease[front];"
            "[back][front]overlay=(W-w)/2:(H-h)/2,setsar=1")
    return f"{picture},{captions}"


def render_local(source, duration, directory, ffmpeg=None, options=None, seek=None):
    """Renders `source` into short.mp4. Expects captions.ass and fonts/ in `directory`.

    With `seek`, `source` is a signed HTTPS link read from that second; only
    network protocols are allowed for it, as for upload analysis."""
    ffmpeg = ffmpeg or shutil.which("ffmpeg")
    options = ShortOptions.model_validate(options or {}).model_dump()
    output = Path(directory) / "short.mp4"
    source_args = (["-i", str(Path(source).resolve())] if seek is None else
                   ["-protocol_whitelist", "https,tls,tcp", "-ss", str(seek), "-i", source])
    _run([ffmpeg, "-y", "-v", "error", *source_args,
          "-filter_complex", build_filter(options), "-map", "[out]", "-map", "0:a:0?",
          "-t", str(duration), "-r", "30", "-c:v", "libx264", "-preset", "veryfast",
          "-crf", "24", "-pix_fmt", "yuv420p", "-threads", "2", "-filter_complex_threads", "1",
          "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(output.resolve())],
         directory, settings.shorts_timeout_seconds // 2)
    if not output.exists() or not output.stat().st_size:
        raise RuntimeError("Rendered clip is empty.")
    return output
