import json
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi.testclient import TestClient
from groq import APIStatusError, BadRequestError, RateLimitError

from app.controller import short_suggestion_controller as controller
from app.core.rate_limit import limiter, rate_limit_user
from app.deps import get_db
from app.integration import groq_client
from app.integration.groq_client import GroqRequestError, generate_short_suggestions, generate_summary
from app.main import app
from app.pipeline import summarizer
from app.services import short_suggestion_service as service
from app.services.short_suggestion_service import select_suggestions
from app.utils.transcript_coverage import GAP, cover, estimate_tokens

GOOD = json.dumps({"suggestions": [
    {"title": "A", "hook": "h", "start_time": 10, "end_time": 40, "reason": "r"},
    {"title": "B", "hook": "h", "start_time": 50, "end_time": 90, "reason": "r"},
    {"title": "C", "hook": "h", "start_time": 100, "end_time": 130, "reason": "r"},
]})
SHORT = [(0.0, 10.0, "hello")]
ENGLISH = "So the first thing you want to do is don't spend money on ads, because you haven't met a customer yet."
HINDI = "तो सबसे पहली बात यह है कि विज्ञापनों पर पैसा खर्च मत कीजिए, क्योंकि आपको ग्राहक का पता ही नहीं है।"


def _long_video(sentence, seconds=10800, step=36):
    """Transcript chunks of a 3-hour video, each naming its own position."""
    text = " ".join([sentence] * (500 // len(sentence) + 1))
    return [(float(t), float(t + step), f"part{t} {text}") for t in range(0, seconds, step)]


def _response(content):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))], usage=None)


def _error(kind, status, code, headers=None):
    request = httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")
    return kind("refused", response=httpx.Response(status, request=request, headers=headers),
                body={"error": {"code": code}})


def _bad_request():
    return _error(BadRequestError, 400, "json_validate_failed")


def _rate_limited(retry_after=None):
    return _error(RateLimitError, 429, "rate_limit_exceeded",
                  {"retry-after": str(retry_after)} if retry_after is not None else None)


def _chunk(start, end, text="some words", timings=None):
    return SimpleNamespace(start_time=start, end_time=end, chunk_text=text, word_timings=timings)


def _item(start, end, score=50, **changes):
    return {"title": "T", "hook": "H", "reason": "R", "start_time": start, "end_time": end, "score": score, **changes}


def _user_message(create, call=0):
    return create.await_args_list[call].kwargs["messages"][1]["content"]


def _prompt_estimate(create, call=0):
    return sum(estimate_tokens(m["content"]) for m in create.await_args_list[call].kwargs["messages"])


class ShortSuggestionTests(unittest.IsolatedAsyncioTestCase):
    def _patch(self, outcomes):
        create = AsyncMock(side_effect=outcomes)
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))

        async def fake_with_client(operation, **_):
            return await operation(client)

        patcher = patch.object(groq_client, "_with_groq_client", fake_with_client)
        patcher.start()
        self.addCleanup(patcher.stop)
        sleeper = patch.object(groq_client.asyncio, "sleep", AsyncMock())
        self.sleep = sleeper.start()
        self.addCleanup(sleeper.stop)
        return create

    async def test_first_call_leaves_room_for_reasoning_and_requests_json(self):
        create = self._patch([_response(GOOD)])
        result = await generate_short_suggestions(SHORT)
        self.assertEqual(len(result), 3)
        kwargs = create.await_args.kwargs
        self.assertGreaterEqual(kwargs["max_tokens"], 2000)
        self.assertEqual(kwargs["reasoning_effort"], "low")
        self.assertEqual(kwargs["response_format"], {"type": "json_object"})

    async def test_rejected_request_is_retried_without_json_mode(self):
        create = self._patch([_bad_request(), _response(GOOD)])
        with self.assertLogs(level="ERROR") as logs:
            result = await generate_short_suggestions(SHORT)
        self.assertEqual(len(result), 3)
        self.assertEqual(create.await_count, 2)
        retry = create.await_args_list[1].kwargs
        self.assertNotIn("response_format", retry)
        self.assertNotIn("reasoning_effort", retry)
        self.assertTrue(any("rejected" in line for line in logs.output))

    async def test_second_rejection_surfaces_as_provider_error(self):
        create = self._patch([_bad_request(), _bad_request()])
        with self.assertLogs(level="ERROR"), self.assertRaises(GroqRequestError):
            await generate_short_suggestions(SHORT)
        self.assertEqual(create.await_count, 2)

    async def test_short_transcript_is_sent_whole_in_one_call(self):
        create = self._patch([_response(GOOD)])
        await generate_short_suggestions([(0.0, 30.0, "first <b>line</b>"), (30.0, 60.0, "it's second")])
        self.assertEqual(create.await_count, 1)
        self.assertEqual(_user_message(create), "<transcript_context>\n[0-30] first &lt;b&gt;line&lt;/b&gt;\n"
                                                "[30-60] it's second\n</transcript_context>")

    async def test_three_hour_transcript_reaches_the_end_in_whole_moments(self):
        for sentence in (ENGLISH, HINDI):
            with self.subTest(sentence=sentence[:10]):
                create = self._patch([_response(GOOD)])
                await generate_short_suggestions(_long_video(sentence))
                message = _user_message(create)
                self.assertIn("part0 ", message)
                self.assertIn("part10764 ", message)
                self.assertLess(_prompt_estimate(create) + create.await_args.kwargs["max_tokens"], 8000)
                stretches = [block.strip().splitlines() for block in
                             message.split("\n", 1)[1].rsplit("\n", 1)[0].split(GAP)]
                self.assertGreaterEqual(len(stretches), 6)
                times = [[int(n) for n in line[1:line.index("]")].split("-")] for block in stretches for line in block]
                for block in stretches:
                    first, last = (block[i][1:block[i].index("]")].split("-") for i in (0, -1))
                    self.assertGreaterEqual(int(last[1]) - int(first[0]), 60)
                # No part of the video longer than 30 minutes is missing.
                self.assertLess(max(b[0] - a[1] for a, b in zip(times, times[1:])), 1800)

    async def test_refused_request_is_retried_with_less_transcript(self):
        for error, wait in ((_rate_limited(), 0), (_rate_limited(5), 5), (_rate_limited(40), 0),
                            (_error(APIStatusError, 413, "rate_limit_exceeded"), 0)):
            with self.subTest(error=type(error).__name__, wait=wait):
                create = self._patch([error, _response(GOOD)])
                with self.assertLogs(level="WARNING"):
                    result = await generate_short_suggestions(_long_video(ENGLISH))
                self.assertEqual(len(result), 3)
                self.assertLess(len(_user_message(create, 1)), len(_user_message(create)) * 0.6)
                self.assertIn("part10764 ", _user_message(create, 1))
                self.sleep.assert_awaited_once_with(wait)

    async def test_daily_limit_or_unshrinkable_request_is_not_repeated(self):
        for error, segments in ((_rate_limited(3000), _long_video(ENGLISH)), (_rate_limited(), SHORT)):
            create = self._patch([error])
            with self.assertLogs(level="ERROR"), self.assertRaises(GroqRequestError):
                await generate_short_suggestions(segments)
            self.assertEqual(create.await_count, 1)

    async def test_output_cut_off_at_the_token_limit_keeps_complete_items(self):
        self._patch([_response(GOOD[:GOOD.index('"C"') + 5])])
        self.assertEqual([item["title"] for item in await generate_short_suggestions(SHORT)], ["A", "B"])

    async def test_unusable_output_is_retried_once_and_never_logged(self):
        create = self._patch([_response("secret words"), _response("secret words")])
        with self.assertLogs(level="ERROR") as logs, self.assertRaises(GroqRequestError):
            await generate_short_suggestions(SHORT)
        self.assertEqual(create.await_count, 2)
        self.assertNotIn("secret", " ".join(logs.output))

    async def test_summary_covers_a_long_video_and_survives_a_refusal(self):
        for sentence in (ENGLISH, HINDI):
            create = self._patch([_rate_limited(12), _response("Summary.")])
            chunks = [{"chunk_text": text} for _, _, text in _long_video(sentence)]
            with self.assertLogs(level="WARNING"):
                self.assertEqual(await summarizer.summarize(chunks), "Summary.")
            self.sleep.assert_awaited_once_with(12)
            for call in (0, 1):
                self.assertIn("part0 ", _user_message(create, call))
                self.assertIn("part10764 ", _user_message(create, call))
            self.assertLess(_prompt_estimate(create) + create.await_args.kwargs["max_tokens"], 8000)

    async def test_summary_of_a_short_video_is_one_call_with_all_text(self):
        create = self._patch([_response("Summary.")])
        await generate_summary(["one", " ", "two"])
        self.assertEqual(create.await_count, 1)
        self.assertEqual(_user_message(create), "<transcript_context>\none\ntwo\n</transcript_context>")
        with self.assertRaises(ValueError):
            await generate_summary([" "])


class CoverTests(unittest.TestCase):
    def test_never_exceeds_the_budget(self):
        for size in (1, 7, 120, 900):
            for count in (1, 2, 3, 40, 400):
                for budget in (60, 500, 3600):
                    for stretch in (0, 50, 260, 5000):
                        lines = [f"{i} " + "x" * size for i in range(count)]
                        result = cover(lines, budget, stretch_tokens=stretch)
                        self.assertLessEqual(sum(estimate_tokens(line) + 1 for line in result), budget)
                        kept = [line for line in result if line != GAP]
                        self.assertEqual(kept, sorted(kept, key=lambda line: int(line.split()[0])))

    def test_ordinary_lines_are_kept_whole_and_the_ends_are_kept(self):
        lines = [f"{i} " + "word " * 100 for i in range(300)]
        for stretch in (1, 260, 900):
            result = cover(lines, 4000, stretch_tokens=stretch)
            self.assertEqual((result[0], result[-1]), (lines[0], lines[-1]))
            self.assertTrue(all(line in lines for line in result if line != GAP))

    def test_estimate_is_close_to_the_real_tokenizer(self):
        # Counted with the gpt-oss tokenizer; never below it, at most a third above.
        for text, real in ((ENGLISH, 23), (HINDI, 27), ("yeh kaise kaam karta hai bhai log", 11)):
            self.assertTrue(real <= estimate_tokens(text) <= real * 1.35 + 2, (text[:10], estimate_tokens(text)))


class SelectSuggestionTests(unittest.TestCase):
    CHUNKS = [_chunk(t, t + 30) for t in range(0, 600, 30)]

    def _ranges(self, items, chunks=None, duration=600):
        return [(s.start_time, s.end_time) for s in select_suggestions(items, chunks or self.CHUNKS, duration)]

    def test_times_snap_to_nearby_chunk_edges_only(self):
        self.assertEqual(self._ranges([_item(33, 58)]), [(30, 60)])
        self.assertEqual(self._ranges([_item(40, 80)]), [(40, 80)])
        # Moving both would make 62 seconds, so only the nearer one moves.
        self.assertEqual(self._ranges([_item(62, 118)], [_chunk(60, 90), _chunk(90, 121.5)]), [(60, 118)])

    def test_word_times_snap_to_sentences(self):
        # One word a second; sentences end after words 9 and 34.
        words = [f"w{i}" + ("." if i in (9, 34) else "") for i in range(60)]
        timings = [n for i in range(60) for n in (i * 100, i * 100 + 80)]
        chunk = _chunk(0, 60, " ".join(words), timings)
        self.assertEqual(self._ranges([_item(12, 32)], [chunk]), [(10, 35)])

    def test_slightly_wrong_lengths_are_repaired(self):
        self.assertEqual(self._ranges([_item(100, 115)]), [(100, 120)])
        self.assertEqual(self._ranges([_item(100, 170)]), [(100, 160)])
        self.assertEqual(self._ranges([_item(100, 165)]), [(100, 150)])
        self.assertEqual(self._ranges([_item(590, 640)]), [(580, 600)])
        self.assertEqual(self._ranges([_item(100, 103), _item(0, 600), _item(50, 40), _item(700, 730)]), [])

    def test_every_result_is_a_valid_clip(self):
        for start in range(0, 600, 7):
            for length in range(10, 91, 3):
                for clip in self._ranges([_item(start, start + length)]):
                    self.assertTrue(0 <= clip[0] and clip[1] <= 600 and 20 <= clip[1] - clip[0] <= 60, clip)

    def test_best_first_without_heavy_overlap_and_at_most_eight(self):
        items = [_item(0, 30, 40), _item(10, 40, 90), _item(300, 330, None), _item(200, 230, 70)]
        self.assertEqual(self._ranges(items), [(10, 40), (200, 230), (300, 330)])
        many = [_item(t, t + 30, t // 10) for t in range(0, 600, 30)]
        self.assertEqual(self._ranges(many)[0], (570, 600))
        self.assertEqual(len(self._ranges(many)), 8)

    def test_invalid_scores_become_null(self):
        for value, expected in ((88, 88), ("88", 88), (87.6, 88), (0, 0), (True, None), ("high", None), (101, None),
                                (-1, None), (None, None), (float("nan"), None), ([1], None), ("1:20", None)):
            clip = select_suggestions([_item(0, 30, value)], self.CHUNKS, 600)[0]
            self.assertEqual(clip.score, expected, value)
        item = _item(0, 30)
        del item["score"]
        self.assertIsNone(select_suggestions([item], self.CHUNKS, 600)[0].score)

    def test_odd_items_are_tolerated(self):
        items = [_item("1:00", "90.4"), _item(None, 5), _item([1], 40), _item(200, 230, title=""),
                 _item(300, 330, title="long " * 40, hook="a\nb\x00c")]
        result = select_suggestions(items, self.CHUNKS, 600)
        self.assertEqual([(s.start_time, s.end_time) for s in result], [(60, 90), (300, 330)])
        self.assertLessEqual(len(result[1].title), 100)
        self.assertEqual(result[1].hook, "a b c")

    def test_a_clip_where_nobody_speaks_is_dropped(self):
        self.assertEqual(self._ranges([_item(300, 330)], [_chunk(0, 30), _chunk(500, 530)]), [])


class SuggestServiceTests(unittest.IsolatedAsyncioTestCase):
    async def _suggest(self, items, duration=600):
        subject = service.ShortSuggestionService(Mock())
        subject._video_service = Mock(get_for_user=AsyncMock(return_value=SimpleNamespace(duration=duration)))
        subject._chunk_repo = Mock(list_by_video=AsyncMock(return_value=SelectSuggestionTests.CHUNKS))
        with patch.object(service, "generate_short_suggestions", AsyncMock(return_value=items)) as self.generate:
            return await subject.suggest(uuid.uuid4(), user_id=None)

    async def test_returns_clips_or_a_plain_error(self):
        result = await self._suggest([_item(0, 30, 80)])
        self.assertEqual(result[0].model_dump(), {"title": "T", "hook": "H", "start_time": 0, "end_time": 30,
                                                  "reason": "R", "score": 80})
        self.assertEqual(self.generate.await_args.args[0][1], (30.0, 60.0, "some words"))
        with self.assertRaises(ValueError):
            await self._suggest([])

    async def test_a_video_too_short_for_a_clip_costs_no_call(self):
        with self.assertRaises(ValueError):
            await self._suggest([_item(0, 30)], duration=15)
        self.generate.assert_not_awaited()


class SuggestEndpointTests(unittest.TestCase):
    def test_paused_ai_makes_no_call(self):
        limiter.reset()
        self.addCleanup(limiter.reset)
        app.dependency_overrides.update({get_db: lambda: Mock(), rate_limit_user: lambda: None})
        self.addCleanup(app.dependency_overrides.clear)
        with patch.object(controller, "ShortSuggestionService",
                          return_value=Mock(suggest=AsyncMock(return_value=[]))) as subject:
            for enabled, status in ((True, 200), (False, 503)):
                with patch.object(controller.settings, "ai_enabled", enabled):
                    response = TestClient(app).post(f"/videos/{uuid.uuid4()}/shorts/suggestions")
                self.assertEqual(response.status_code, status)
        self.assertEqual(response.json(), {"detail": "AI processing is temporarily paused."})
        subject.assert_called_once()


if __name__ == "__main__":
    unittest.main()
