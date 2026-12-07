"""Actual ingestion wiring with mocked external services; no paid provider calls."""
import asyncio
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch
import uuid
import wave

from app.integration import groq_client
from app.models.video_model import VideoStatus
from app.pipeline import audio_chunker, pipeline, transcriber
from app.pipeline.youtube_downloader import YouTubeBotChallengeError, VideoTooLongError
from app.pipeline.audio_chunker import AudioBatch, AudioChunk, SAMPLE_RATE
from app.pipeline.transcript_assembler import assemble_words
from app.pipeline.stt_packer import map_request_words, pack_stt_requests
from app.core.config import settings
from app.core.vad_config import VadSettings
from app.integration.stt_quota import SttQuotaDeferred


def chunk(index, start, end):
    return AudioChunk(f"chunk-{index}", index, round(start * SAMPLE_RATE), round(end * SAMPLE_RATE),
                      round(start * SAMPLE_RATE), round(end * SAMPLE_RATE), (index,), False)


class AssemblyTests(unittest.TestCase):
    def test_offsets_overlap_order_and_real_repeated_words(self):
        chunks = (chunk(0, 10, 40), chunk(1, 39, 60), chunk(2, 80, 90))
        results = {
            "chunk-2": [{"word": "again", "start": 1, "end": 2}],
            "chunk-0": [{"word": "start", "start": 0, "end": 1},
                        {"word": "left", "start": 29.1, "end": 29.3},
                        {"word": "right", "start": 29.6, "end": 29.8}],
            "chunk-1": [{"word": "left", "start": 0.1, "end": 0.3},
                        {"word": "right", "start": 0.6, "end": 0.8},
                        {"word": "again", "start": 10, "end": 11}],
        }
        assembled = assemble_words(chunks, results)
        self.assertEqual([s["text"] for s in assembled], ["start", "left", "right", "again", "again"])
        self.assertEqual([s["start"] for s in assembled], [10, 39.1, 39.6, 49, 81])

    def test_missing_results_and_bad_sequence_fail(self):
        chunks = (chunk(0, 0, 10), chunk(1, 20, 30))
        with self.assertRaises(ValueError):
            assemble_words(chunks, {"chunk-0": []})
        with self.assertRaises(ValueError):
            assemble_words((chunk(1, 0, 10),), {"chunk-1": []})

    def test_invalid_word_timestamps_are_skipped_without_losing_valid_words(self):
        valid = {"word": "good", "start": 1, "end": 2}
        for start, end in [(-1, 1), (2, 1), (0, float("nan")), (0, 11)]:
            with self.subTest(start=start, end=end):
                assembled = assemble_words(
                    (chunk(0, 0, 10),),
                    {"chunk-0": [valid, {"word": "bad", "start": start, "end": end}]},
                )
                self.assertEqual(assembled, [{"text": "good", "start": 1, "end": 2}])

    def test_long_audio_is_scanned_in_bounded_windows(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.mp3"
            source.write_bytes(b"test")

            def fake_decode(_, destination, __):
                with wave.open(str(destination), "wb") as wav:
                    wav.setnchannels(1)
                    wav.setsampwidth(2)
                    wav.setframerate(SAMPLE_RATE)
                    wav.writeframes(bytes(4 * SAMPLE_RATE * 2))

            def fake_detect(pcm, _):
                return [{"start": 0, "end": len(pcm) // 2}]

            with patch.object(audio_chunker, "SCAN_BLOCK_SECONDS", 2), \
                 patch.object(audio_chunker, "decode_audio", side_effect=fake_decode), \
                 patch.object(audio_chunker, "detect_speech", side_effect=fake_detect) as detect:
                batch = audio_chunker.prepare_audio(source, output_root=root,
                    settings=VadSettings(max_audio_seconds=10, max_chunk_seconds=2, group_target_seconds=1))
            self.assertEqual(detect.call_count, 3)
            self.assertEqual([c.sequence_number for c in batch.chunks], list(range(len(batch.chunks))))
            self.assertLessEqual(max(c.end_sample for c in batch.chunks), 4 * SAMPLE_RATE)
            self.assertEqual(len(batch.paths), len(batch.chunks))


class ChunkTranscriptionTests(unittest.IsolatedAsyncioTestCase):
    async def test_no_speech_skips_provider(self):
        with patch.object(transcriber, "transcribe_audio_words", AsyncMock()) as provider:
            with self.assertRaises(groq_client.EmptyTranscriptionError):
                await transcriber.transcribe_chunks(AudioBatch(Path("."), (), ()))
        provider.assert_not_awaited()

    async def test_bounded_parallel_calls_preserve_chronological_assembly(self):
        chunks = tuple(chunk(i, i * 10, (i + 1) * 10) for i in range(3))
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name)
        paths = tuple(directory / f"{i}.wav" for i in range(3))
        for path in paths:
            with wave.open(str(path), "wb") as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(SAMPLE_RATE)
                wav.writeframes(bytes(10 * SAMPLE_RATE * 2))
        batch = AudioBatch(directory, chunks, paths)
        active, peak = 0, 0
        async def stt(path):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0)
            active -= 1
            return [{"word": path, "start": 1, "end": 2}]
        with patch.object(transcriber, "transcribe_audio_words", AsyncMock(side_effect=stt)) as provider, \
             patch.object(transcriber, "reserve_stt_request", AsyncMock()):
            segments = await transcriber.transcribe_chunks(batch)
        self.assertEqual(peak, 1)
        self.assertEqual(provider.await_count, 1)
        self.assertEqual([s["start"] for s in segments], [1])
        with patch.object(transcriber, "transcribe_audio_words", AsyncMock(side_effect=RuntimeError("network"))) as provider, \
             patch.object(transcriber, "reserve_stt_request", AsyncMock()):
            with self.assertRaises(RuntimeError):
                await transcriber.transcribe_chunks(batch)
        self.assertEqual(provider.await_count, 1)

    async def test_packing_respects_duration_and_video_clock(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        directory = Path(temporary.name)
        chunks = (chunk(0, 5, 15), chunk(1, 30, 40), chunk(2, 270, 280))
        paths = tuple(directory / f"{i}.wav" for i in range(3))
        for path in paths:
            with wave.open(str(path), "wb") as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(SAMPLE_RATE)
                wav.writeframes(bytes(10 * SAMPLE_RATE * 2))
        requests = pack_stt_requests(AudioBatch(directory, chunks, paths),
                                     VadSettings(max_chunk_seconds=20, stt_request_seconds=25))
        self.assertEqual([(r.first_sequence, r.last_sequence) for r in requests], [(0, 1), (2, 2)])
        self.assertEqual(requests[0].audio_seconds, 21)
        self.assertEqual(requests[0].path.stat().st_size, 44 + 21 * SAMPLE_RATE * 2)
        self.assertEqual(map_request_words(requests[0],
            [{"word": "later", "start": 12, "end": 13}]),
            [{"text": "later", "start": 31, "end": 32}])
        mapped = map_request_words(requests[0], [
            {"word": "pause", "start": 10.2, "end": 10.6},
            {"word": "first", "start": 12, "end": 12.5},
            {"word": "second", "start": 11.8, "end": 12.2},
        ])
        self.assertEqual([word["text"] for word in mapped], ["pause", "first", "second"])
        self.assertEqual([word["start"] for word in mapped], [15, 31, 31])

    async def test_groq_wav_word_request_and_missing_timing_rejection(self):
        create = AsyncMock(return_value=SimpleNamespace(words=[{"word": "hello", "start": 0, "end": 1}], text="hello"))
        client = SimpleNamespace(audio=SimpleNamespace(transcriptions=SimpleNamespace(create=create)))
        async def call(operation, **kwargs):
            return await operation(client)
        with patch.object(groq_client, "_with_groq_client", call), patch.object(Path, "read_bytes", return_value=b"wav"):
            words = await groq_client.transcribe_audio_words("chunk.wav")
            self.assertEqual(words[0]["word"], "hello")
            self.assertEqual(create.call_args.kwargs["file"][2], "audio/wav")
            self.assertEqual(create.call_args.kwargs["timestamp_granularities"], ["word"])
            create.return_value = SimpleNamespace(words=None, text="hello")
            with self.assertRaises(groq_client.GroqRequestError):
                await groq_client.transcribe_audio_words("chunk.wav")


class IngestionWiringTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.video = SimpleNamespace(
            id=uuid.uuid4(), status=VideoStatus.PROCESSING, user_id=None,
            processing_total_chunks=0, priority=False,
            source_type="youtube", youtube_url="url", upload_object=None, title=None,
        )
        self.service = Mock(get_for_processing=AsyncMock(return_value=self.video),
            mark_metadata=AsyncMock(return_value=self.video), mark_completed=AsyncMock(return_value=self.video),
            mark_failed=AsyncMock(), mark_progress=AsyncMock(return_value=self.video))
        self.chunks = Mock(replace_all_for_video=AsyncMock())
        self.db = Mock(rollback=AsyncMock())
        self.stack.enter_context(patch.object(pipeline, "VideoService", return_value=self.service))
        self.stack.enter_context(patch.object(pipeline, "TranscriptChunkService", return_value=self.chunks))
        self.stack.enter_context(patch.object(pipeline, "download_audio", AsyncMock(return_value=SimpleNamespace(
            audio_path=Path("download.mp3"), title="Test", duration=60, has_video=None))))
        self.prepared_path = None
        async def prepare(source, *, output_root, **kwargs):
            self.prepared_path = output_root
            return AudioBatch(output_root, (chunk(0, 0, 10),), (output_root / "0.wav",))
        self.prepare = self.stack.enter_context(patch.object(pipeline.audio_chunker, "prepare_audio_async", AsyncMock(side_effect=prepare)))
        self.stt = self.stack.enter_context(patch.object(pipeline.transcriber, "transcribe_chunks", AsyncMock(return_value=[
            {"text": "hello", "start": 1, "end": 2}])))
        self.embed = self.stack.enter_context(patch.object(pipeline.embedder, "embed_chunks", AsyncMock(return_value=[
            {"chunk_text": "hello", "start_time": 1, "end_time": 2, "embedding": [0.0] * 384}])))
        self.summary = self.stack.enter_context(patch.object(pipeline.summarizer, "summarize", AsyncMock(return_value="Summary")))
        self.hold = SimpleNamespace(id=uuid.uuid4())
        self.credits = Mock(video_hold=AsyncMock(return_value=None),
            summary=AsyncMock(return_value=SimpleNamespace(available=10_000)),
            reserve_video=AsyncMock(return_value=self.hold), settle=AsyncMock(), finish_failed=AsyncMock())
        self.stack.enter_context(patch.object(pipeline, "CreditService", return_value=self.credits))

    async def test_signed_in_run_reserves_by_duration_then_settles(self):
        self.video.user_id = uuid.uuid4()
        await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.assertEqual(self.credits.reserve_video.call_args.args[1:], (self.video.id, 1))
        self.credits.settle.assert_awaited_once_with(self.hold.id)
        self.credits.finish_failed.assert_not_awaited()

    async def test_our_failure_refunds_the_hold(self):
        self.video.user_id = uuid.uuid4()
        self.stt.side_effect = RuntimeError("provider unavailable")
        with self.assertRaises(pipeline.PipelineError):
            await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.credits.finish_failed.assert_awaited_once_with(self.hold.id, reason=None)
        self.credits.settle.assert_not_awaited()

    async def test_speechless_video_is_charged(self):
        self.video.user_id = uuid.uuid4()
        self.stt.side_effect = groq_client.EmptyTranscriptionError("No speech detected in this video.")
        with self.assertRaises(pipeline.PipelineError):
            await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.service.mark_failed.assert_awaited_once_with(self.video, reason="no_speech")
        self.credits.finish_failed.assert_awaited_once_with(self.hold.id, reason="no_speech")

    async def test_empty_wallet_fails_before_download(self):
        self.video.user_id = uuid.uuid4()
        self.credits.summary.return_value = SimpleNamespace(available=0)
        with self.assertRaises(pipeline.PipelineError):
            await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        pipeline.download_audio.assert_not_awaited()
        self.service.mark_failed.assert_awaited_once_with(self.video, reason="insufficient_credits")
        self.credits.reserve_video.assert_not_awaited()

    async def test_download_is_capped_by_affordable_minutes(self):
        self.video.user_id = uuid.uuid4()
        self.credits.summary.return_value = SimpleNamespace(available=10)
        pipeline.download_audio.side_effect = VideoTooLongError("too long")
        with self.assertRaises(pipeline.PipelineError):
            await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.assertEqual(pipeline.download_audio.call_args.kwargs["max_duration_seconds"], 600)
        self.service.mark_failed.assert_awaited_once_with(self.video, reason="insufficient_credits")

    async def test_resumed_run_reuses_its_hold_without_rechecking_balance(self):
        self.video.user_id = uuid.uuid4()
        self.credits.video_hold.return_value = self.hold
        await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.credits.summary.assert_not_awaited()
        self.credits.reserve_video.assert_not_awaited()
        self.credits.settle.assert_awaited_once_with(self.hold.id)

    async def test_paid_video_keeps_its_lane_for_stt_and_requeue(self):
        self.video.priority = True
        self.stt.side_effect = SttQuotaDeferred(30)
        with patch.object(pipeline, "enqueue_video_processing", AsyncMock()) as enqueue:
            await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.assertTrue(self.stt.call_args.kwargs["priority"])
        self.assertTrue(enqueue.call_args.kwargs["priority"])

    async def test_legacy_guest_video_without_wallet_is_not_charged(self):
        await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.credits.summary.assert_not_awaited()
        self.credits.reserve_video.assert_not_awaited()

    async def test_real_pipeline_uses_vad_and_publishes_complete_result(self):
        result = await pipeline.run_pipeline(self.video.id, "https://youtu.be/yYF2Vf1Gc14", db=self.db)
        self.assertIs(result, self.video)
        self.prepare.assert_awaited_once()
        self.assertEqual(self.prepare.call_args.kwargs["source_id"], self.video.id)
        self.stt.assert_awaited_once()
        self.chunks.replace_all_for_video.assert_awaited_once()
        self.assertFalse(self.chunks.replace_all_for_video.call_args.kwargs["commit"])
        self.service.mark_completed.assert_awaited_once_with(self.video, summary="Summary")
        self.service.mark_failed.assert_not_awaited()
        self.assertFalse(self.prepared_path.exists())

    async def test_completed_video_is_not_processed_again(self):
        self.video.status = VideoStatus.COMPLETED
        await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.prepare.assert_not_awaited()
        self.stt.assert_not_awaited()

    async def test_stt_and_summary_failures_do_not_publish_partial_transcript(self):
        for failing in (self.stt, self.summary):
            with self.subTest(stage=failing):
                failing.side_effect = RuntimeError("provider unavailable")
                with self.assertRaises(pipeline.PipelineError):
                    await pipeline.run_pipeline(self.video.id, "url", db=self.db)
                self.chunks.replace_all_for_video.assert_not_awaited()
                self.service.mark_completed.assert_not_awaited()
                self.assertFalse(self.prepared_path.exists())
                failing.side_effect = None
        self.assertEqual(self.service.mark_failed.await_count, 2)

    async def test_cancellation_cleans_temp_and_marks_failure(self):
        self.stt.side_effect = asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            await pipeline.run_pipeline(self.video.id, "url", db=self.db)
        self.service.mark_failed.assert_awaited_once()
        self.chunks.replace_all_for_video.assert_not_awaited()
        self.assertFalse(self.prepared_path.exists())

    async def test_download_failures_have_distinct_ui_reasons(self):
        download = pipeline.download_audio
        for error, user_id, reason in (
            (YouTubeBotChallengeError("session unavailable"), None, "youtube_session_unavailable"),
            (VideoTooLongError("too long"), None, "anonymous_duration_limit"),
            (VideoTooLongError("too long"), uuid.uuid4(), "video_duration_limit"),
        ):
            with self.subTest(reason=reason):
                self.video.user_id = user_id
                self.service.mark_failed.reset_mock()
                download.side_effect = error
                with self.assertRaises(pipeline.PipelineError):
                    await pipeline.run_pipeline(self.video.id, "url", db=self.db)
                self.service.mark_failed.assert_awaited_once_with(self.video, reason=reason)

    async def test_quota_wait_reschedules_without_failing_video(self):
        self.stt.side_effect = SttQuotaDeferred(75)
        with patch.object(pipeline, "enqueue_video_processing", AsyncMock()) as enqueue:
            result = await pipeline.run_pipeline(self.video.id, "https://youtu.be/yYF2Vf1Gc14", db=self.db)
        self.assertIs(result, self.video)
        enqueue.assert_awaited_once_with(self.video.id, "https://youtu.be/yYF2Vf1Gc14", delay_seconds=75,
                                         priority=False)
        self.service.mark_failed.assert_not_awaited()
        self.chunks.replace_all_for_video.assert_not_awaited()
        self.assertEqual(self.service.mark_progress.call_args.kwargs["stage"], "waiting_for_quota")
