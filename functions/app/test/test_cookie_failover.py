import tempfile
import unittest
from unittest.mock import patch

from app.integration import secret_manager_client as secrets
from app.pipeline import youtube_downloader as downloader


class CookieFailoverTests(unittest.TestCase):
    def setUp(self):
        secrets._cooling.clear()
        secrets._cache.clear()
        self.accounts = patch.object(downloader.settings, "youtube_cookie_secret_ids", ["a", "b"])
        self.accounts.start()
        self.addCleanup(self.accounts.stop)
        self.addCleanup(secrets._cooling.clear)

    def run_body(self, body, stored):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(secrets, "_get_cached_secret", side_effect=lambda s: stored[s]), \
                patch.object(secrets, "update_youtube_cookie") as update:
            try:
                return downloader.with_cookie_failover(directory, body), update
            except downloader.YouTubeBotChallengeError as exc:
                return exc, update

    def test_refused_account_is_replaced_by_the_next(self):
        used = []

        def body(session):

            path = session.cookiefile
            used.append(open(path).read())
            if used[-1] == "bad":
                raise downloader.YouTubeBotChallengeError("refused")
            return "ok"

        result, update = self.run_body(body, {"a": "bad", "b": "good"})
        self.assertEqual(result, "ok")
        self.assertEqual(sorted(used), ["bad", "good"] if len(used) == 2 else ["good"])
        update.assert_not_called()

    def test_all_accounts_refused_raises_and_saves_nothing(self):
        def body(session):
            path = session.cookiefile
            with open(path, "w") as handle:
                handle.write("degraded")
            raise downloader.YouTubeBotChallengeError("refused")

        result, update = self.run_body(body, {"a": "x", "b": "y"})
        self.assertIsInstance(result, downloader.YouTubeBotChallengeError)
        update.assert_not_called()
        self.assertEqual(set(secrets._cooling), {"a", "b"})

    def test_refreshed_cookies_are_saved_after_success(self):
        def body(session):
            path = session.cookiefile
            with open(path, "w") as handle:
                handle.write("fresh")
            return "ok"

        result, update = self.run_body(body, {"a": "old", "b": "old"})
        self.assertEqual(result, "ok")
        update.assert_called_once()
        self.assertEqual(update.call_args.args[1], "fresh")

    def test_refused_account_is_skipped_and_its_cache_dropped(self):
        secrets._cache["a"] = secrets._CacheEntry("stale", 0)
        secrets.report_bad_youtube_cookie("a")
        self.assertNotIn("a", secrets._cache)
        with patch.object(secrets, "_get_cached_secret", return_value="c"):
            picks = {secrets.get_youtube_cookie()[0] for _ in range(20)}
        self.assertEqual(picks, {"b"})

    def test_first_account_is_primary_and_others_are_fallbacks(self):
        with patch.object(secrets, "_get_cached_secret", return_value="c"):
            self.assertEqual({secrets.get_youtube_cookie()[0] for _ in range(20)}, {"a"})
            secrets.report_bad_youtube_cookie("a")
            self.assertEqual(secrets.get_youtube_cookie()[0], "b")


if __name__ == "__main__":
    unittest.main()


class PotProviderArgsTests(unittest.TestCase):
    def test_disabled_without_url(self):
        with patch.object(downloader.settings, "pot_provider_url", None):
            self.assertEqual(downloader.pot_extractor_args(), {})
            self.assertEqual(downloader.pot_cli_args(), [])

    def test_url_is_passed_to_yt_dlp_in_both_forms(self):
        with patch.object(downloader.settings, "pot_provider_url", " https://pot.example.run.app "):
            self.assertEqual(downloader.pot_extractor_args(),
                             {"youtubepot-bgutilhttp": {"base_url": ["https://pot.example.run.app"]}})
            self.assertEqual(downloader.pot_cli_args(),
                             ["--extractor-args", "youtubepot-bgutilhttp:base_url=https://pot.example.run.app"])


class AccountHealthTests(unittest.TestCase):
    """Every account outcome is counted once, from the shared failover helper."""

    def setUp(self):
        secrets._cooling.clear()
        self.addCleanup(secrets._cooling.clear)
        for patcher in (patch.object(downloader.settings, "youtube_cookie_secret_ids", ["a", "b"]),
                        patch.object(secrets, "update_youtube_cookie")):
            patcher.start()
            self.addCleanup(patcher.stop)
        recorder = patch.object(downloader.youtube_account_health, "record")
        self.record = recorder.start()
        self.addCleanup(recorder.stop)

    def run_body(self, body, stored):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(secrets, "_get_cached_secret", side_effect=lambda s: stored[s]):
            try:
                return downloader.with_cookie_failover(directory, body)
            except downloader.YouTubeBotChallengeError as exc:
                return exc

    def events(self):
        return [c.args for c in self.record.call_args_list]

    def test_refusal_then_success_is_recorded_per_account(self):
        def body(session):
            path = session.cookiefile
            with open(path) as handle:
                if handle.read() == "bad":
                    raise downloader.YouTubeBotChallengeError("refused")
            return "ok"

        self.assertEqual(self.run_body(body, {"a": "bad", "b": "good"}), "ok")
        self.assertEqual(self.events(), [("a", "refused"), ("b", "success")])

    def test_rotated_session_is_recorded_with_the_success(self):
        def body(session):
            path = session.cookiefile
            with open(path, "w") as handle:
                handle.write("fresh")
            return "ok"

        self.run_body(body, {"a": "old", "b": "old"})
        self.assertEqual(self.events(), [("a", "rotated"), ("a", "success")])

    def test_a_video_error_is_not_counted_against_the_account(self):
        def body(session):
            path = session.cookiefile
            raise downloader.DownloadError("Video unavailable")

        with self.assertRaises(downloader.DownloadError):
            self.run_body(body, {"a": "x", "b": "y"})
        self.assertEqual(self.events(), [])


class AccountHealthRecordTests(unittest.TestCase):
    def test_without_a_database_nothing_is_written(self):
        from app.integration import youtube_account_health as health
        with patch.object(health.settings, "database_url", None), \
                patch.object(health, "_record") as write:
            health.record("a", "success")
        write.assert_not_called()

    def test_a_database_failure_does_not_break_the_download(self):
        from app.integration import youtube_account_health as health

        async def fail(*_):
            raise ConnectionError("db down")

        with patch.object(health.settings, "database_url", "postgresql+asyncpg://x"), \
                patch.object(health, "_record", side_effect=fail):
            health.record("a", "refused")

    def test_unknown_events_are_rejected(self):
        from app.integration import youtube_account_health as health
        with self.assertRaises(ValueError):
            health.record("a", "deleted")


class AccountHealthListTests(unittest.IsolatedAsyncioTestCase):
    async def test_configured_accounts_come_first_and_unused_ones_show_zero(self):
        from unittest.mock import AsyncMock, Mock
        from app.integration import youtube_account_health as health
        from app.models.youtube_account_model import YouTubeAccountHealth
        stored = [YouTubeAccountHealth(secret_id="old", success_count=4, refused_count=9, rotated_count=0),
                  YouTubeAccountHealth(secret_id="b", success_count=2, refused_count=1, rotated_count=3)]
        db = Mock(execute=AsyncMock(return_value=Mock(scalars=Mock(return_value=stored))))
        with patch.object(health.settings, "youtube_cookie_secret_ids", ["a", "b"]):
            rows = await health.list_accounts(db)
        self.assertEqual([(r["secret_id"], r["configured"], r["primary"]) for r in rows],
                         [("a", True, True), ("b", True, False), ("old", False, False)])
        self.assertEqual((rows[0]["success_count"], rows[1]["rotated_count"], rows[2]["refused_count"]), (0, 3, 9))


COOKIES = ("# Netscape HTTP Cookie File\n"
           ".youtube.com\tTRUE\t/\tTRUE\t1800000000\tSID\tone\n"
           "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1800000000\tHSID\ttwo\n")


class CookieComparisonTests(unittest.TestCase):
    def test_new_header_or_line_order_is_not_a_change(self):
        lines = COOKIES.splitlines()
        rewritten = "# Netscape HTTP Cookie File\n# This file is generated by yt-dlp.  Do not edit.\n\n" \
                    + "\n".join(reversed(lines[1:])) + "\n"
        self.assertFalse(secrets.cookies_changed(COOKIES, rewritten))

    def test_new_value_expiry_or_httponly_cookie_is_a_change(self):
        self.assertTrue(secrets.cookies_changed(COOKIES, COOKIES.replace("\tone", "\tthree")))
        self.assertTrue(secrets.cookies_changed(COOKIES, COOKIES.replace("1800000000\tSID", "1900000000\tSID")))
        self.assertTrue(secrets.cookies_changed(COOKIES, COOKIES.replace("\ttwo", "\tfour")))

    def test_header_only_rewrite_is_not_saved(self):
        def body(session):
            path = session.cookiefile
            with open(path, "w") as handle:
                handle.write("# This file is generated by yt-dlp.\n" + COOKIES)
            return "ok"

        with patch.object(downloader.settings, "youtube_cookie_secret_ids", ["a"]), \
                tempfile.TemporaryDirectory() as directory, \
                patch.object(secrets, "_get_cached_secret", return_value=COOKIES), \
                patch.object(secrets, "update_youtube_cookie") as update, \
                patch.object(downloader.youtube_account_health, "record"):
            self.assertEqual(downloader.with_cookie_failover(directory, body), "ok")
        update.assert_not_called()


class CookieVersionPruneTests(unittest.TestCase):
    def setUp(self):
        from types import SimpleNamespace
        from unittest.mock import Mock
        self.versions = [SimpleNamespace(name=f"v{n}", create_time=n) for n in (3, 1, 7, 5, 2, 6, 4)]
        self.client = Mock()
        self.client.list_secret_versions.return_value = self.versions
        for patcher in (patch.object(secrets, "_get_client", return_value=self.client),
                        patch.object(secrets.settings, "cookie_versions_kept", 3),
                        patch.object(secrets.settings, "gcp_project_id", "p")):
            patcher.start()
            self.addCleanup(patcher.stop)

    def destroyed(self):
        return [c.kwargs["request"]["name"] for c in self.client.destroy_secret_version.call_args_list]

    def test_newest_versions_are_kept_and_the_rest_destroyed_oldest_first(self):
        secrets.prune_youtube_cookie_versions("a")
        request = self.client.list_secret_versions.call_args.kwargs["request"]
        self.assertEqual(request, {"parent": "projects/p/secrets/a", "filter": "state:ENABLED"})
        self.assertEqual(self.destroyed(), ["v1", "v2", "v3", "v4"])

    def test_a_long_backlog_is_destroyed_a_few_at_a_time(self):
        from types import SimpleNamespace
        self.client.list_secret_versions.return_value = [
            SimpleNamespace(name=f"v{n}", create_time=n) for n in range(100)]
        secrets.prune_youtube_cookie_versions("a")
        self.assertEqual(len(self.destroyed()), secrets._PRUNE_LIMIT)
        self.assertEqual(self.destroyed()[0], "v0")

    def test_a_version_already_destroyed_elsewhere_is_skipped(self):
        from google.api_core import exceptions
        self.client.destroy_secret_version.side_effect = [exceptions.FailedPrecondition("gone"), None, None, None]
        self.assertEqual(secrets.destroy_versions(secrets.old_versions("a")), 3)

    def test_missing_permission_stops_quietly(self):
        from google.api_core import exceptions
        self.client.destroy_secret_version.side_effect = exceptions.PermissionDenied("no")
        secrets.prune_youtube_cookie_versions("a")
        self.assertEqual(self.client.destroy_secret_version.call_count, 1)

    def test_pruning_follows_a_saved_rotation_only(self):
        with patch.object(secrets, "prune_youtube_cookie_versions") as prune:
            secrets.update_youtube_cookie("a", COOKIES)
            prune.assert_called_once_with("a")
            prune.reset_mock()
            self.client.add_secret_version.side_effect = RuntimeError("down")
            secrets.update_youtube_cookie("a", COOKIES)
            prune.assert_not_called()
        secrets._cache.clear()
