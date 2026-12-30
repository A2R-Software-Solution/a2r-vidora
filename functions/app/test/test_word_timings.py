"""Real word times: from the transcript chunker, through storage and reuse, to caption lines."""
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.orm import Session, make_transient_to_detached

from app.models.transcript_chunk_model import TranscriptChunk
from app.models.video_model import VideoStatus
from app.pipeline import embedder
from app.pipeline.chunker import chunk_segments
from app.pipeline.short_renderer import caption_cues, has_captions
from app.repository.transcript_chunk_repository import TranscriptChunkRepository
from app.schemas.short_schema import MAX_CAPTIONS, ShortRange, ShortRequest
from app.schemas.video_schema import VideoCreate
from app.services.short_service import ShortService
from app.services.transcript_chunk_service import TranscriptChunkService
from app.services.video_service import VideoService


def seg(text, start, end):
    return {"text": text, "start": start, "end": end}


def speech(text, start=0.0, word=0.2, gap=0.05, pauses=None):
    """Transcript chunks as stored, one segment per word; pauses: {word index: seconds before it}."""
    segments = []
    for index, token in enumerate(text.split()):
        start += (pauses or {}).get(index, 0)
        segments.append(seg(token, start, start + word))
        start += word + gap
    return [SimpleNamespace(**chunk) for chunk in chunk_segments(segments)]


def untimed(text, start, end):
    return SimpleNamespace(chunk_text=text, start_time=start, end_time=end, word_timings=None)


class ChunkerTests(unittest.TestCase):
    def test_one_pair_per_word_in_centiseconds(self):
        [chunk] = chunk_segments([seg("Hello", 1.0, 1.4), seg("world", 1.5, 2.004), seg(".", 2.004, 2.02)])
        self.assertEqual(chunk["chunk_text"], "Hello world .")
        self.assertEqual(chunk["word_timings"], [100, 140, 150, 200, 200, 202])
        self.assertEqual((chunk["start_time"], chunk["end_time"]), (1.0, 2.02))

    def test_a_segment_with_several_words_is_shared_by_length(self):
        [chunk] = chunk_segments([seg("ab abcdef", 1.0, 1.8), seg("next", 1.7, 2.0)])
        self.assertEqual(chunk["word_timings"], [100, 120, 120, 180, 170, 200])

    def test_starts_never_go_back(self):
        [chunk] = chunk_segments([seg("a b", 1.0, 3.0), seg("c", 1.5, 3.5)])
        self.assertEqual(chunk["word_timings"][::2], [100, 200, 200])

    def test_every_chunk_lines_up_with_its_own_words(self):
        chunks = chunk_segments([seg(f"word{i}", i, i + 0.5) for i in range(500)])
        self.assertGreater(len(chunks), 1)
        for chunk in chunks:
            self.assertEqual(len(chunk["word_timings"]), 2 * len(chunk["chunk_text"].split()))
            self.assertEqual(chunk["word_timings"][0], chunk["start_time"] * 100)

    def test_times_that_make_no_sense_store_nothing_but_keep_the_text(self):
        for name, second in {"nan": seg("b", float("nan"), 3), "infinite": seg("b", 2, float("inf")),
                             "ends first": seg("b", 3, 2), "goes back": seg("b", 0.5, 3)}.items():
            with self.subTest(name):
                [chunk] = chunk_segments([seg("a", 1, 2), second])
                self.assertIsNone(chunk["word_timings"])
                self.assertEqual(chunk["chunk_text"], "a b")


class StorageTests(unittest.IsolatedAsyncioTestCase):
    async def test_timings_survive_embedding_and_saving(self):
        chunks = chunk_segments([seg("hello", 1, 2)])
        with patch.object(embedder, "embed_texts", AsyncMock(return_value=[[0.0] * 384])):
            embedded = await embedder.embed_chunks(chunks)
        db = Mock(execute=AsyncMock(), flush=AsyncMock(), refresh=AsyncMock(), commit=AsyncMock())
        [row] = await TranscriptChunkService(db).replace_all_for_video(uuid.uuid4(), embedded)
        self.assertEqual(row.word_timings, [100, 200])
        [row] = await TranscriptChunkService(db).replace_all_for_video(
            uuid.uuid4(), [{**embedded[0], "word_timings": None}])
        self.assertIsNone(row.word_timings)

    async def test_a_reused_video_copies_the_timings(self):
        now = datetime.now(timezone.utc)
        source = SimpleNamespace(id=uuid.uuid4(), title="t", duration=20, summary="s", processing_total_chunks=1,
                                 processing_completed_chunks=1, expires_at=now + timedelta(hours=1),
                                 status=VideoStatus.COMPLETED)
        db = Mock(add=Mock(), add_all=Mock(), commit=AsyncMock(), refresh=AsyncMock())
        service = VideoService(db)
        service._repo = Mock(get_by_id=AsyncMock(return_value=None),
                             find_reusable_completed=AsyncMock(return_value=source))
        stored = SimpleNamespace(chunk_text="hi", start_time=0, end_time=1, embedding=[0.0] * 384, word_timings=[0, 90])
        service._chunk_repo = Mock(list_by_video=AsyncMock(return_value=[stored]))
        await service.submit_once(VideoCreate(youtube_url="https://youtu.be/yYF2Vf1Gc14"), user_id=None,
                                  request_id=uuid.uuid4())
        self.assertEqual(db.add_all.call_args.args[0][0].word_timings, [0, 90])
        # Without this the deferred column would raise when it is copied.
        service._chunk_repo.list_by_video.assert_awaited_once_with(source.id, with_word_timings=True)

    async def test_only_caption_queries_load_the_column(self):
        empty = Mock(all=Mock(return_value=[(uuid.uuid4(),)]),
                     scalars=Mock(return_value=Mock(all=Mock(return_value=[]))))
        db = Mock(execute=AsyncMock(return_value=empty))
        repo, video_id = TranscriptChunkRepository(db), uuid.uuid4()

        async def sql(call):
            await call
            return str(db.execute.await_args.args[0].compile(dialect=postgresql.dialect()))

        for call in (repo.get_by_id(video_id), repo.list_by_video(video_id), repo.find_in_time_range(video_id, 0, 9),
                     repo.search_similar(video_id, [0.0] * 384), repo.hybrid_search(video_id, [0.0] * 384, "q")):
            self.assertNotIn("word_timings", await sql(call))
        self.assertIn("word_timings", await sql(repo.list_by_video(video_id, with_word_timings=True)))
        self.assertIn("word_timings", await sql(repo.find_in_time_range(video_id, 0, 9, with_word_timings=True)))

    def test_reading_the_column_unloaded_raises_instead_of_a_lazy_load(self):
        chunk = TranscriptChunk(id=uuid.uuid4())
        make_transient_to_detached(chunk)
        with Session() as session:
            session.add(chunk)
            with self.assertRaises(InvalidRequestError):
                chunk.word_timings


class CueTests(unittest.TestCase):
    def check(self, cues, start, end):
        """What every timed result must satisfy; the request schema must accept it as it is."""
        previous = 0.0
        for cue in cues:
            starts = cue["word_starts"]
            self.assertGreaterEqual(cue["start"], previous)
            self.assertGreater(cue["end"], cue["start"])
            self.assertLessEqual(cue["end"], end - start)
            self.assertEqual(starts[0], cue["start"])
            self.assertEqual(starts, sorted(starts))
            self.assertEqual(len(starts), len(cue["text"].split()))
            previous = cue["end"]
        payload = ShortRequest(start_time=start, end_time=end, captions=cues)
        self.assertEqual([c.word_starts for c in payload.captions], [c["word_starts"] for c in cues])

    def test_without_timings_the_old_output_is_unchanged(self):
        chunks = [untimed("one two <b>three</b> four five six seven eight nine ten eleven", 5.0, 20.0),
                  untimed("a b c", 19.5, 50.0)]
        # Recorded from the code before word timings existed.
        self.assertEqual(caption_cues(chunks, 10, 30), [
            {"start": 0, "end": 5.909090909090908, "text": "one two bthree/b four five six seven eight"},
            {"start": 5.909090909090908, "end": 10.0, "text": "nine ten eleven"},
            {"start": 10.0, "end": 20, "text": "a b c"}])

    def test_lines_break_at_pauses_and_sentence_ends(self):
        chunks = speech("I went home early. Then the phone rang and I picked it up", start=10, pauses={9: 1.2})
        cues = caption_cues(chunks, 10, 40)
        self.check(cues, 10, 40)
        self.assertEqual([cue["text"] for cue in cues],
                         ["I went home early.", "Then the phone rang and", "I picked it up"])
        # The pause belongs to no line.
        self.assertGreater(cues[2]["start"] - cues[1]["end"], 1)

    def test_hindi_sentences_break_at_the_danda(self):
        cues = caption_cues(speech("मुझे घर जाना है। तुम भी साथ चलो"), 0, 30)
        self.check(cues, 0, 30)
        self.assertEqual([cue["text"] for cue in cues], ["मुझे घर जाना है।", "तुम भी साथ चलो"])

    def test_a_lone_mark_stays_with_its_word(self):
        cues = caption_cues(speech("this is the end . and this goes on", pauses={4: 1.5}), 0, 30)
        self.check(cues, 0, 30)
        self.assertTrue(cues[0]["text"].endswith("end ."))

    def test_a_line_runs_across_a_chunk_edge(self):
        words = "one two three four".split()
        chunks = [SimpleNamespace(chunk_text=" ".join(words[i:i + 2]), start_time=i, end_time=i + 2,
                                  word_timings=[i * 100, i * 100 + 90, i * 100 + 100, i * 100 + 190]) for i in (0, 2)]
        self.assertEqual([cue["text"] for cue in caption_cues(chunks, 0, 30)], ["one two three four"])

    def test_only_words_inside_the_clip(self):
        chunks = speech(" ".join(f"w{i}" for i in range(60)), start=0, word=0.9, gap=0.1)
        cues = caption_cues(chunks, 10, 30)
        self.check(cues, 10, 30)
        self.assertEqual(" ".join(cue["text"] for cue in cues).split(), [f"w{i}" for i in range(10, 30)])
        self.assertEqual(cues[0]["start"], 0)

    def test_a_word_cut_by_the_edge_is_kept_when_most_of_it_is_inside(self):
        chunk = SimpleNamespace(chunk_text="out in last gone", start_time=9, end_time=31,
                                word_timings=[900, 1040, 960, 1080, 2950, 3020, 2990, 3100])
        cues = caption_cues([chunk], 10, 30)
        self.check(cues, 10, 30)
        self.assertEqual(" ".join(cue["text"] for cue in cues), "in last")
        self.assertEqual((cues[0]["start"], cues[-1]["end"]), (0, 20))

    def test_words_with_the_same_time_still_give_valid_lines(self):
        words = "a b c d e f g h i j k l".split()
        chunk = SimpleNamespace(chunk_text=" ".join(words), start_time=1, end_time=2, word_timings=[100, 101] * 12)
        self.check(caption_cues([chunk], 0, 30), 0, 30)

    def test_a_fast_minute_stays_within_the_limits(self):
        for text in ("No. Yes. " * 400, "and so on we go " * 100, "extraordinary circumstances notwithstanding " * 200):
            with self.subTest(text[:10]):
                cues = caption_cues(speech(text, word=0.1, gap=0.02), 0, 60)
                self.check(cues, 0, 60)
                self.assertLessEqual(len(cues), MAX_CAPTIONS)

    def test_a_fast_speaker_loses_no_words(self):
        text = "Is it so? Yes, I think that we can do it now. " * 25  # 300 words in a minute
        cues = caption_cues(speech(text, word=0.18, gap=0.02), 0, 60)
        self.check(cues, 0, 60)
        self.assertEqual(" ".join(cue["text"] for cue in cues), " ".join(text.split()))

    def test_markup_is_removed_with_its_time(self):
        chunk = SimpleNamespace(chunk_text="one <> two\x01 {three}", start_time=0, end_time=4,
                                word_timings=[0, 50, 60, 100, 110, 150, 160, 200])
        [cue] = caption_cues([chunk], 0, 30)
        self.assertEqual((cue["text"], cue["word_starts"]), ("one two three", [0, 1.1, 1.6]))

    def test_timings_that_do_not_match_the_text_are_ignored(self):
        for timings in ([0, 50], [0, 50, 60], []):
            chunk = SimpleNamespace(chunk_text="one two", start_time=0, end_time=4, word_timings=timings)
            self.assertEqual(caption_cues([chunk], 0, 30), [{"start": 0, "end": 4, "text": "one two"}])

    def test_a_video_with_some_chunks_untimed_mixes_both(self):
        chunks = [*speech("real times here"), untimed("spread evenly here", Decimal("0.5"), Decimal("5.0")),
                  *speech("real again now", start=4.9)]
        cues = caption_cues(chunks, 0, 30)
        self.assertEqual(["word_starts" in cue for cue in cues], [True, False, True])
        self.assertTrue(all(isinstance(cue[key], float) for cue in cues for key in ("start", "end")))
        ShortRequest(start_time=0, end_time=30, captions=cues)

    def test_a_long_silence_inside_a_chunk_has_no_captions(self):
        chunk = SimpleNamespace(chunk_text="before after", start_time=0, end_time=60, word_timings=[0, 50, 5900, 5950])
        self.assertFalse(has_captions([chunk], 10, 40))
        self.assertTrue(has_captions([chunk], 0, 30))
        self.assertTrue(has_captions([untimed("before after", 0, 60)], 10, 40))
        self.assertFalse(has_captions([], 10, 40))


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def draft(self, chunks):
        service = ShortService(Mock())
        service._video = AsyncMock(return_value=SimpleNamespace(duration=100))
        with patch("app.services.short_service.VideoService"), \
             patch("app.services.short_service.TranscriptChunkRepository") as repo:
            repo.return_value.find_in_time_range = AsyncMock(return_value=chunks)
            cues = await service.draft(uuid.uuid4(), ShortRange(start_time=10, end_time=40), None)
            self.assertTrue(repo.return_value.find_in_time_range.await_args.kwargs["with_word_timings"])
        return cues

    async def test_the_draft_has_word_starts_only_when_known(self):
        [cue] = await self.draft(speech("one two three", start=11))
        self.assertEqual(cue, {"start": 1.0, "end": 1.7, "text": "one two three", "word_starts": [1.0, 1.25, 1.5]})
        [cue] = await self.draft([untimed("one two three", 11, 14)])
        self.assertEqual(set(cue), {"start", "end", "text"})


if __name__ == "__main__":
    unittest.main()
