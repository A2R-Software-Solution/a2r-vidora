"""GET /library: own unexpired videos with their Reels. The queries run on an
in-memory SQLite database; no real database is used."""
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.dialects import postgresql
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value
from sqlalchemy.pool import StaticPool

from app.core.rate_limit import limiter
from app.deps import AccountBannedError, get_current_user_id, get_db
from app.main import app
from app.models.short_model import Short
from app.models.video_model import Video, VideoStatus
from app.repository.video_repository import VideoRepository

NOW = datetime.now(timezone.utc)
ME, OTHER = uuid.uuid4(), uuid.uuid4()


@compiles(JSONB, "sqlite")
def _jsonb_on_sqlite(type_, compiler, **kw):
    return "JSON"


class LibraryTests(unittest.TestCase):
    def setUp(self):
        limiter.reset()
        engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        self.addCleanup(engine.dispose)
        for table in (Video.__table__, Short.__table__):
            table.create(engine)
        self.session = Session(engine)
        self.addCleanup(self.session.close)

        @event.listens_for(self.session, "loaded_as_persistent")
        def restore_utc(_, row):  # SQLite drops the time zone PostgreSQL keeps
            for name, value in list(vars(row).items()):
                if isinstance(value, datetime) and value.tzinfo is None:
                    set_committed_value(row, name, value.replace(tzinfo=timezone.utc))

        self.statements = []
        self.user = ME

        async def execute(statement):
            self.statements.append(statement)
            return self.session.execute(statement)

        # commit is absent on purpose: a read must not write.
        self.db = Mock(spec=["execute"], execute=execute)

        async def user():
            if isinstance(self.user, Exception):
                raise self.user
            return self.user

        async def db():
            yield self.db

        app.dependency_overrides[get_current_user_id] = user
        app.dependency_overrides[get_db] = db
        self.addCleanup(app.dependency_overrides.clear)
        self.addCleanup(limiter.reset)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def video(self, minutes_ago=0, user_id=ME, **values):
        video = Video(**{"id": uuid.uuid4(), "user_id": user_id, "title": "t", "duration": 100, "summary": "s",
                         "status": VideoStatus.COMPLETED, "processing_stage": "completed",
                         "created_at": NOW - timedelta(minutes=minutes_ago), "processing_updated_at": NOW,
                         "expires_at": NOW + timedelta(hours=5), **values})
        video_id = video.id
        self.save(video)
        return str(video_id)

    def reel(self, video_id, minutes_ago=0, start=0, **values):
        reel = Short(**{"id": uuid.uuid4(), "video_id": uuid.UUID(video_id), "start_time": start,
                        "end_time": start + 30, "status": "completed", "object_name": "shorts/secret.mp4",
                        "created_at": NOW - timedelta(minutes=minutes_ago), "updated_at": NOW,
                        "expires_at": NOW + timedelta(hours=5), **values})
        reel_id = reel.id
        self.save(reel)
        return str(reel_id)

    def save(self, row):
        self.session.add(row)
        self.session.commit()
        self.session.expunge_all()

    def get(self, query=""):
        return self.client.get(f"/library{query}")

    def ids(self, query=""):
        return [item["video"]["id"] for item in self.get(query).json()["items"]]

    def test_needs_an_account(self):
        self.user = None
        self.assertEqual(self.get().status_code, 401)
        self.assertEqual(self.statements, [])

    def test_a_banned_account_is_refused(self):
        self.user = AccountBannedError("spam")
        response = self.get()
        self.assertEqual((response.status_code, response.json()["code"]), (403, "account_banned"))

    def test_only_own_unexpired_videos_newest_first(self):
        old, new = self.video(60), self.video(1)
        reels_page = self.video(30, source_type="upload", purpose="reels", has_video=True)
        self.video(5, user_id=OTHER)
        self.video(5, user_id=None)
        self.video(5, expires_at=NOW - timedelta(seconds=1))
        self.assertEqual(self.ids(), [new, reels_page, old])
        self.assertEqual(self.get().json()["total"], 3)

    def test_empty_library(self):
        self.assertEqual(self.get().json(), {"items": [], "total": 0, "limit": 20, "offset": 0})
        self.assertEqual(len(self.statements), 2)  # no Reels query without videos

    def test_pages_cover_everything_once_even_when_times_tie(self):
        expected = {self.video(0) for _ in range(5)}
        pages = [self.ids(f"?limit=2&offset={offset}") for offset in (0, 2, 4, 6)]
        self.assertEqual([len(page) for page in pages], [2, 2, 1, 0])
        self.assertEqual({video_id for page in pages for video_id in page}, expected)
        last = self.get("?limit=2&offset=6").json()
        self.assertEqual((last["total"], last["limit"], last["offset"]), (5, 2, 6))

    def test_paging_values_are_bounded(self):
        for query in ("?limit=0", "?limit=51", "?limit=x", "?offset=-1", "?offset=99999999999999999999"):
            with self.subTest(query):
                self.assertEqual(self.get(query).status_code, 422)
        self.assertEqual(self.get("?limit=50").status_code, 200)

    def test_reels_belong_to_their_video_newest_first_in_one_query(self):
        first, second, bare = self.video(1), self.video(2), self.video(3)
        older, newer = self.reel(first, 20), self.reel(first, 10, start=40)
        other = self.reel(second, 5)
        self.reel(first, 1, start=5, expires_at=NOW - timedelta(seconds=1))
        self.reel(first, 1, start=6, status="expired")
        items = {item["video"]["id"]: [reel["id"] for reel in item["reels"]] for item in self.get().json()["items"]}
        self.assertEqual(items, {first: [newer, older], second: [other], bare: []})
        self.assertEqual(len(self.statements), 3)  # count, videos, Reels: no query per video

    def test_internal_fields_are_never_returned(self):
        video_id = self.video(source_type="upload", purpose="reels", upload_object="uploads/secret.mp4",
                              guest_key="secret-guest")
        self.reel(video_id)
        text = self.get().text
        for hidden in ("secret", "upload_object", "object_name", "attempt_id", "options_hash", "guest"):
            self.assertNotIn(hidden, text)

    def test_dead_jobs_are_shown_as_failed_without_locks_or_writes(self):
        long_ago = NOW - timedelta(hours=9)
        dead = self.video(1, status=VideoStatus.PROCESSING, processing_stage="download", processing_updated_at=long_ago)
        waiting = self.video(2, status=VideoStatus.PROCESSING, processing_stage="waiting_for_quota",
                             processing_updated_at=long_ago)
        running = self.video(3, status=VideoStatus.PROCESSING, processing_stage="download")
        self.reel(running, status="rendering", updated_at=long_ago)
        self.reel(running, 1, start=9, status="rendering")
        items = self.get().json()["items"]
        self.assertEqual([(i["video"]["id"], i["video"]["status"]) for i in items],
                         [(dead, "failed"), (waiting, "processing"), (running, "processing")])
        self.assertEqual([(r["status"], r["error_code"]) for r in items[2]["reels"]],
                         [("failed", "JOB_TIMED_OUT"), ("rendering", None)])
        for statement in self.statements:
            self.assertNotIn("FOR UPDATE", str(statement.compile(dialect=postgresql.dialect())))
        self.assertFalse(self.session.dirty)

    def test_rate_limit(self):
        for _ in range(50):
            self.assertEqual(self.get().status_code, 200)
        self.assertEqual(self.get().status_code, 429)


class LibrarySqlTests(unittest.IsolatedAsyncioTestCase):
    async def test_postgres_statements(self):
        db = Mock(execute=AsyncMock(return_value=Mock(scalar_one=Mock(return_value=0), scalars=Mock(
            return_value=Mock(all=Mock(return_value=[]))))))
        await VideoRepository(db).list_unexpired_by_user(ME, now=NOW, limit=7, offset=3)
        count, page = [str(call.args[0].compile(dialect=postgresql.dialect())) for call in db.execute.await_args_list]
        self.assertIn("count(*)", count)
        for sql in (count, page):
            self.assertIn("videos.user_id = ", sql)
            self.assertIn("videos.expires_at > ", sql)
        self.assertIn("ORDER BY videos.created_at DESC, videos.id DESC", page)


if __name__ == "__main__":
    unittest.main()
