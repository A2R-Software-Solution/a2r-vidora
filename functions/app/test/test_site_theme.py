"""Site themes: choice of the live theme, validation, access control and the
public response. The database is mocked."""
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, Mock, patch

from app.models.site_theme_model import SiteTheme
from app.services import site_theme_service as service

NOW = datetime(2026, 12, 31, 12, tzinfo=timezone.utc)
HOUR = timedelta(hours=1)


def theme(**fields) -> SiteTheme:
    values = {"id": uuid.uuid4(), "name": "Secret plan", "opening": "new_year", "effect": "confetti",
              "message": "Happy New Year", "accent_color": None, "intensity": "medium",
              "starts_at": NOW - HOUR, "ends_at": NOW + HOUR, "active": True,
              "created_by": "boss@test.local", "created_at": NOW - 2 * HOUR, "updated_at": NOW, **fields}
    return SiteTheme(**values)


class PickCurrentTests(unittest.TestCase):
    def test_start_is_included_and_end_is_not(self):
        t = theme()
        self.assertIs(service.pick_current([t], t.starts_at), t)
        self.assertIsNone(service.pick_current([t], t.starts_at - timedelta(microseconds=1)))
        self.assertIs(service.pick_current([t], t.ends_at - timedelta(microseconds=1)), t)
        self.assertIsNone(service.pick_current([t], t.ends_at))

    def test_inactive_is_ignored_and_no_end_keeps_running(self):
        endless = theme(ends_at=None)
        self.assertIsNone(service.pick_current([theme(active=False)], NOW))
        self.assertIs(service.pick_current([endless], NOW + timedelta(days=900)), endless)
        self.assertIsNone(service.pick_current([], NOW))

    def test_latest_start_wins_then_latest_created(self):
        snow = theme(starts_at=NOW - 30 * HOUR, ends_at=NOW + 30 * HOUR)
        new_year = theme()
        newer = theme(created_at=NOW - HOUR)
        self.assertIs(service.pick_current([new_year, snow], NOW), new_year)
        self.assertIs(service.pick_current([snow, new_year], NOW + 2 * HOUR), snow)
        self.assertIs(service.pick_current([newer, new_year], NOW), newer)

    def test_status(self):
        live, under = theme(), theme(starts_at=NOW - 5 * HOUR)
        cases = ((live, "live"), (under, "overridden"), (theme(active=False), "off"),
                 (theme(ends_at=NOW), "expired"), (theme(starts_at=NOW + HOUR, ends_at=None), "scheduled"))
        for t, expected in cases:
            self.assertEqual(service.theme_status(t, live, NOW), expected)


class CurrentThemeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.live = theme(starts_at=datetime.now(timezone.utc) - HOUR, ends_at=None)
        self.db = Mock(execute=AsyncMock(return_value=Mock(scalars=Mock(return_value=[self.live]))))
        session = MagicMock()
        session.__aenter__ = AsyncMock(return_value=self.db)
        session.__aexit__ = AsyncMock(return_value=False)
        for name, value in (("AsyncSessionLocal", Mock(return_value=session)), ("_themes", []), ("_loaded_at", None)):
            patcher = patch.object(service, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    async def test_cached_until_invalidated(self):
        self.assertIs(await service.current_theme(), self.live)
        await service.current_theme()
        self.assertEqual(self.db.execute.await_count, 1)
        service.invalidate()
        await service.current_theme()
        self.assertEqual(self.db.execute.await_count, 2)

    async def test_database_failure_keeps_last_themes_or_returns_none(self):
        working = self.db.execute
        self.db.execute = AsyncMock(side_effect=OSError("down"))
        with patch.object(service.logger, "exception") as log:
            self.assertIsNone(await service.current_theme())
            self.assertIsNone(await service.current_theme())
            self.assertEqual(self.db.execute.await_count, 1)  # not retried on every request
            failing, self.db.execute = self.db.execute, working
            service.invalidate()
            self.assertIs(await service.current_theme(), self.live)
            self.db.execute = failing
            service.invalidate()
            self.assertIs(await service.current_theme(), self.live)
        self.assertEqual(log.call_count, 2)


class SiteThemeApiTests(unittest.TestCase):
    """Real routes, schemas and service on a fake session."""

    def setUp(self):
        from fastapi.testclient import TestClient
        from app.core.rate_limit import limiter
        from app.deps import get_current_user_id, get_db
        from app.main import app
        limiter.reset()
        self.addCleanup(limiter.reset)
        self.user = Mock(id=uuid.uuid4(), email="boss@test.local", is_admin=True)
        self.signed_in = True
        self.stored = None
        self.count = 0
        self.db = Mock(execute=AsyncMock(side_effect=self.execute), add=Mock(side_effect=self.add),
                       commit=AsyncMock(), rollback=AsyncMock(), refresh=AsyncMock())

        async def current():
            return self.user.id if self.signed_in else None

        async def db():
            yield self.db
        app.dependency_overrides[get_current_user_id] = current
        app.dependency_overrides[get_db] = db
        self.addCleanup(app.dependency_overrides.clear)
        for patcher in (patch("app.deps.UserRepository", Mock(return_value=Mock(get_by_id=AsyncMock(return_value=self.user)))),
                        patch.object(service, "_loaded_at", 1.0)):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    async def execute(self, _statement):
        rows = [self.stored] if self.stored else []
        return Mock(scalar_one=Mock(return_value=self.count), scalar_one_or_none=Mock(return_value=self.stored),
                    scalars=Mock(return_value=Mock(all=Mock(return_value=rows))), rowcount=len(rows))

    def add(self, row):
        row.created_at = row.updated_at = datetime.now(timezone.utc)
        self.stored = row

    def create(self, **fields):
        return self.client.post("/admin/themes", json={
            "name": "NY", "opening": "new_year", "effect": "confetti", **fields})

    def test_only_admins(self):
        path = f"/admin/themes/{uuid.uuid4()}"
        body = {"name": "NY", "opening": "new_year", "effect": "snow"}
        calls = (("GET", "/admin/themes", None), ("POST", "/admin/themes", body),
                 ("PATCH", path, {"active": False}), ("DELETE", path, None))
        for signed_in, code in ((False, 401), (True, 403)):
            self.signed_in, self.user.is_admin = signed_in, False
            for method, url, json in calls:
                self.assertEqual(self.client.request(method, url, json=json).status_code, code, (method, code))
        self.db.execute.assert_not_awaited()
        self.db.commit.assert_not_awaited()

    def test_create_uses_defaults_and_clears_the_cache(self):
        response = self.create()
        self.assertEqual(response.status_code, 201, response.text)
        data = response.json()
        self.assertEqual((data["status"], data["intensity"], data["active"], data["ends_at"], data["created_by"]),
                         ("live", "medium", True, None, "boss@test.local"))
        self.assertIsNone(service._loaded_at)
        self.assertEqual([t["id"] for t in self.client.get("/admin/themes").json()], [data["id"]])

    def test_invalid_themes_are_rejected(self):
        for fields in ({"opening": "none", "effect": "none"}, {"opening": "message"},
                       {"opening": "message", "message": " \u200b\u200d "}, {"opening": "<script>"},
                       {"effect": "lava"}, {"intensity": "max"}, {"name": "  "}, {"name": "x" * 61},
                       {"message": "x" * 81}, {"accent_color": "red;}"}, {"accent_color": "#ff0000\n"},
                       {"accent_color": "#fff"}, {"starts_at": "2026-12-31T00:00:00"},
                       {"starts_at": "9999-12-31T23:59:59-10:00"}, {"starts_at": "0001-01-01T00:00:00+10:00"},
                       {"starts_at": "2026-12-31T00:00:00Z", "ends_at": "2026-12-31T00:00:00Z"},
                       {"starts_at": "2026-12-31T00:00:00Z", "ends_at": "2026-12-31T05:00:00+05:30"},
                       {"created_by": "x@y.z"}, {"active": None}):
            self.assertEqual(self.create(**fields).status_code, 422, fields)
        self.count = service.MAX_THEMES
        self.assertEqual(self.create().status_code, 422)
        self.db.commit.assert_not_awaited()

    def test_message_is_plain_text(self):
        # Bidi override, null and newline go; the joiners in Hindi and emoji stay.
        text = "\u0936\u0941\u092d \u0928\u0935 \u0935\u0930\u094d\u200d\u0937 \U0001F468\u200d\U0001F469"
        self.assertEqual(self.create(message=f" \u202e{text}\x00\n").json()["message"], text)
        self.assertIsNone(self.create(message="").json()["message"])

    def test_patch_checks_the_merged_theme(self):
        self.stored = theme(effect="none")
        url = f"/admin/themes/{self.stored.id}"
        for body in ({"opening": "none"}, {"opening": "message", "message": None},
                     {"ends_at": (NOW - 2 * HOUR).isoformat()}, {"starts_at": (NOW + 2 * HOUR).isoformat()},
                     {"starts_at": None}, {"name": None}, {"id": str(uuid.uuid4())}):
            original, self.stored = self.stored, theme(effect="none", id=self.stored.id)
            self.assertEqual(self.client.patch(url, json=body).status_code, 422, body)
            self.stored = original
        self.db.commit.assert_not_awaited()
        response = self.client.patch(url, json={"active": False})
        self.assertEqual((response.status_code, response.json()["status"]), (200, "off"))
        self.assertEqual(response.json()["message"], "Happy New Year")
        self.assertIsNone(service._loaded_at)

    def test_missing_theme_and_delete(self):
        url = f"/admin/themes/{uuid.uuid4()}"
        self.assertEqual(self.client.patch(url, json={"active": False}).status_code, 404)
        self.assertEqual(self.client.delete(url).status_code, 404)
        self.assertEqual(self.client.delete("/admin/themes/abc").status_code, 422)
        self.stored = theme()
        response = self.client.delete(f"/admin/themes/{self.stored.id}")
        self.assertEqual((response.status_code, response.content), (204, b""))
        self.assertIsNone(service._loaded_at)

    def test_public_response_hides_admin_fields(self):
        self.signed_in = False
        with patch.object(service, "current_theme", AsyncMock(return_value=theme())):
            response = self.client.get("/site-theme")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "public, max-age=60")
        self.assertEqual(set(response.json()["theme"]),
                         {"id", "opening", "effect", "message", "accent_color", "intensity", "ends_at"})
        self.assertNotIn("boss@test.local", response.text)
        with patch.object(service, "current_theme", AsyncMock(return_value=None)):
            self.assertEqual(self.client.get("/site-theme").json(), {"theme": None})


if __name__ == "__main__":
    unittest.main()
