"""Phase 1: per-account residential proxies for every YouTube request."""
import json
import re
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import yt_dlp

from app.integration import secret_manager_client as secrets
from app.pipeline import media_downloader, short_renderer
from app.pipeline import youtube_downloader as downloader

PROXY_A = "http://userA:p%40ssA@proxy-a.example.net:8080"
PROXY_B = "socks5h://userB:secretB@proxy-b.example.net:1080"
CONFIG = json.dumps({"accounts": {"a": PROXY_A, "b": PROXY_B, "bad": "not a proxy"}})
PASSWORDS = ("p%40ssA", "secretB", "userA", "userB")


def settings_patches(testcase, *, enabled=1, fallback=0, accounts=("a", "b")):
    for target, value in (("youtube_cookie_secret_ids", list(accounts)),
                          ("youtube_proxy_secret_id", "proxies"),
                          ("youtube_proxy_enabled", enabled),
                          ("youtube_proxy_direct_fallback", fallback)):
        patcher = patch.object(secrets.settings, target, value)
        patcher.start()
        testcase.addCleanup(patcher.stop)
    secrets._cooling.clear()
    secrets._cache.clear()
    testcase.addCleanup(secrets._cooling.clear)
    testcase.addCleanup(secrets._cache.clear)


class ProxyConfigTests(unittest.TestCase):
    def setUp(self):
        settings_patches(self)
        patcher = patch.object(secrets, "_get_cached_secret", return_value=CONFIG)
        self.read = patcher.start()
        self.addCleanup(patcher.stop)

    def test_an_account_gets_its_own_proxy(self):
        self.assertEqual(secrets.get_youtube_proxy("a"), PROXY_A)
        self.assertEqual(secrets.get_youtube_proxy("b"), PROXY_B)

    def test_an_account_without_a_proxy_goes_direct(self):
        self.assertIsNone(secrets.get_youtube_proxy("c"))

    def test_an_entry_that_is_not_a_proxy_url_is_ignored(self):
        self.assertIsNone(secrets.get_youtube_proxy("bad"))

    def test_switched_off_never_reads_the_secret(self):
        with patch.object(secrets.settings, "youtube_proxy_enabled", 0):
            self.assertIsNone(secrets.get_youtube_proxy("a"))
        self.read.assert_not_called()

    def test_without_a_secret_id_nothing_is_read(self):
        with patch.object(secrets.settings, "youtube_proxy_secret_id", None):
            self.assertIsNone(secrets.get_youtube_proxy("a"))
        self.read.assert_not_called()

    def test_an_unreadable_secret_raises_without_quoting_it(self):
        self.read.side_effect = ValueError(f"bad json near {PROXY_A}")
        with self.assertRaises(secrets.ProxyConfigError) as caught:
            secrets.get_youtube_proxy("a")
        self.assertFalse(any(word in str(caught.exception) for word in PASSWORDS))

    def test_hosts_for_the_admin_panel_carry_no_credentials(self):
        hosts = secrets.proxy_hosts()
        self.assertEqual(hosts, {"a": "proxy-a.example.net:8080", "b": "proxy-b.example.net:1080"})
        self.assertFalse(any(word in str(hosts) for word in PASSWORDS))

    def test_hosts_are_empty_when_the_secret_is_unreadable(self):
        self.read.side_effect = RuntimeError("down")
        self.assertEqual(secrets.proxy_hosts(), {})


class SessionTests(unittest.TestCase):
    def setUp(self):
        for patcher in (patch.object(downloader.settings, "pot_provider_url", None),
                        patch.object(downloader, "_resolve_js_runtime", return_value={"deno": {}})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_the_python_api_gets_the_proxy_only_when_there_is_one(self):
        with_proxy = downloader.YouTubeSession("a", "c.txt", PROXY_A, "p.conf")
        self.assertEqual(with_proxy.ydl_options()["proxy"], PROXY_A)
        self.assertEqual(with_proxy.ydl_options()["cookiefile"], "c.txt")
        self.assertNotIn("proxy", downloader.YouTubeSession("a", "c.txt").ydl_options())

    def test_the_command_line_never_carries_the_password(self):
        args = downloader.YouTubeSession("a", "c.txt", PROXY_A, "p.conf").cli_args()
        self.assertEqual(args[:2], ["--cookies", "c.txt"])
        self.assertIn("--js-runtimes", args)
        self.assertEqual(args[args.index("--config-locations") + 1], "p.conf")
        self.assertFalse(any(word in " ".join(args) for word in PASSWORDS))
        self.assertNotIn("--config-locations", downloader.YouTubeSession("a", "c.txt").cli_args())

    def test_printing_a_session_does_not_leak_the_proxy(self):
        text = repr(downloader.YouTubeSession("a", "c.txt", PROXY_A, "p.conf"))
        self.assertFalse(any(word in text for word in PASSWORDS))


class FailoverWithProxyTests(unittest.TestCase):
    def setUp(self):
        settings_patches(self)
        cookies = {"proxies": CONFIG, "a": "cookies-a", "b": "cookies-b"}
        for patcher in (patch.object(secrets, "_get_cached_secret", side_effect=lambda s: cookies[s]),
                        patch.object(secrets, "update_youtube_cookie")):
            patcher.start()
            self.addCleanup(patcher.stop)
        recorder = patch.object(downloader.youtube_account_health, "record")
        self.record = recorder.start()
        self.addCleanup(recorder.stop)

    def run_failover(self, body):
        """(result or the error raised, the names left in the directory afterwards)."""
        with tempfile.TemporaryDirectory() as directory:
            try:
                result = downloader.with_cookie_failover(directory, body)
            except downloader.YouTubeBotChallengeError as exc:
                result = exc
            return result, sorted(path.name for path in Path(directory).iterdir())

    def events(self):
        return [call.args for call in self.record.call_args_list]

    def test_the_session_carries_the_accounts_proxy_and_its_file_is_removed(self):
        seen = {}

        def body(session):
            seen["session"] = session
            seen["config"] = Path(session.proxy_config_file).read_text()
            return "ok"

        result, left_behind = self.run_failover(body)
        self.assertEqual(result, "ok")
        self.assertEqual((seen["session"].account, seen["session"].proxy), ("a", PROXY_A))
        self.assertEqual(seen["config"], f"--proxy {PROXY_A}\n")
        self.assertEqual(left_behind, [])

    def test_a_proxy_with_special_characters_is_quoted_for_the_config_file(self):
        tricky = "http://us er:pa#ss'w@host.example.net:80"
        with patch.object(secrets, "get_youtube_proxy", return_value=tricky):
            seen = {}

            def body(session):
                import shlex
                seen["parsed"] = shlex.split(Path(session.proxy_config_file).read_text(), comments=True)
                return "ok"

            self.run_failover(body)
        self.assertEqual(seen["parsed"], ["--proxy", tricky])

    def test_an_account_without_a_proxy_has_no_config_file(self):
        with patch.object(secrets, "get_youtube_proxy", return_value=None):
            result, _ = self.run_failover(lambda s: (s.proxy, s.proxy_config_file))
        self.assertEqual(result, (None, None))

    def test_a_failed_proxy_moves_to_the_next_account_and_only_briefly_sets_it_aside(self):
        used = []

        def body(session):
            used.append(session.account)
            if session.account == "a":
                raise downloader.YouTubeProxyError("proxy down")
            return "ok"

        result, _ = self.run_failover(body)
        self.assertEqual((result, used), ("ok", ["a", "b"]))
        self.assertEqual(self.events(), [("a", "proxy_error"), ("b", "success")])
        wait = secrets._cooling["a"] - time.monotonic()
        self.assertTrue(0 < wait <= secrets._PROXY_COOLDOWN_SECONDS)
        self.assertLess(secrets._PROXY_COOLDOWN_SECONDS, secrets._COOLDOWN_SECONDS)

    def test_a_failed_proxy_does_not_drop_the_accounts_cookies_from_the_cache(self):
        secrets._cache["a"] = secrets._CacheEntry("cookies-a", time.time())

        def body(session):
            if session.account == "a":
                raise downloader.YouTubeProxyError("proxy down")
            return "ok"

        self.run_failover(body)
        self.assertIn("a", secrets._cache)

    def test_when_every_proxy_fails_the_error_reaches_the_caller_as_a_youtube_block(self):
        def body(session):
            raise downloader.YouTubeProxyError("proxy down")

        result, _ = self.run_failover(body)
        self.assertIsInstance(result, downloader.YouTubeProxyError)
        self.assertIsInstance(result, downloader.YouTubeBotChallengeError)
        self.assertEqual([event for _, event in self.events()], ["proxy_error", "proxy_error"])

    def test_direct_fallback_retries_the_same_account_once_without_its_proxy(self):
        used = []

        def body(session):
            used.append((session.account, session.proxy is not None))
            if session.proxy:
                raise downloader.YouTubeProxyError("proxy down")
            return "ok"

        with patch.object(secrets.settings, "youtube_proxy_direct_fallback", 1):
            result, _ = self.run_failover(body)
        self.assertEqual((result, used), ("ok", [("a", True), ("a", False)]))
        self.assertNotIn("a", secrets._cooling)

    def test_without_direct_fallback_an_account_is_never_used_without_its_proxy(self):
        used = []

        def body(session):
            used.append((session.account, session.proxy is not None))
            if session.proxy:
                raise downloader.YouTubeProxyError("proxy down")
            return "ok"

        result, _ = self.run_failover(body)
        self.assertIsInstance(result, downloader.YouTubeProxyError)
        self.assertTrue(all(has_proxy for _, has_proxy in used))

    def test_an_unreadable_proxy_secret_stops_the_call_instead_of_going_direct(self):
        cookies = {"a": "cookies-a", "b": "cookies-b"}

        def read(secret):
            if secret == "proxies":
                raise RuntimeError("secret manager down")
            return cookies[secret]

        called = []
        with patch.object(secrets, "_get_cached_secret", side_effect=read):
            result, _ = self.run_failover(lambda s: called.append(s) or "ok")
        self.assertIsInstance(result, downloader.YouTubeProxyError)
        self.assertEqual(called, [])

    def test_an_unreadable_proxy_secret_goes_direct_only_when_allowed(self):
        cookies = {"a": "cookies-a", "b": "cookies-b"}

        def read(secret):
            if secret == "proxies":
                raise RuntimeError("secret manager down")
            return cookies[secret]

        with patch.object(secrets, "_get_cached_secret", side_effect=read), \
                patch.object(secrets.settings, "youtube_proxy_direct_fallback", 1):
            result, _ = self.run_failover(lambda s: s.proxy)
        self.assertIsNone(result)

    def test_the_size_of_what_was_downloaded_is_counted_for_the_account(self):
        def body(session):
            Path(session.cookiefile).with_name("clip.mp4").write_bytes(b"x" * 1234)
            return "ok"

        self.run_failover(body)
        self.assertEqual(self.record.call_args.args, ("a", "success"))
        self.assertEqual(self.record.call_args.kwargs, {"downloaded_bytes": 1234})


class FailureClassificationTests(unittest.TestCase):
    def kind(self, message):
        failure = downloader.youtube_failure(message)
        return type(failure).__name__ if failure else None

    def test_proxy_problems_are_told_apart_from_youtube_refusals(self):
        for message in ("ProxyError('Unable to connect to proxy', OSError('Tunnel connection failed: 407 Proxy "
                        "Authentication Required'))",
                        "ERROR: Unable to download webpage: Cannot connect to proxy.",
                        "SocksError: general SOCKS server failure"):
            with self.subTest(message=message):
                self.assertEqual(self.kind(message), "YouTubeProxyError")
        self.assertEqual(self.kind("Sign in to confirm you\u2019re not a bot"), "YouTubeBotChallengeError")
        self.assertEqual(self.kind("[youtube] x: The page needs to be reloaded."), "YouTubeBotChallengeError")

    def test_video_problems_are_not_the_sessions_fault(self):
        for message in ("Video unavailable", "This video is private", "Sign in to confirm your age"):
            with self.subTest(message=message):
                self.assertIsNone(self.kind(message))

    def test_media_downloader_maps_a_proxy_failure_and_hides_credentials(self):
        proxy_error = yt_dlp.utils.DownloadError("Unable to connect to proxy")
        self.assertIsInstance(media_downloader._to_download_error("u", proxy_error), downloader.YouTubeProxyError)
        other = yt_dlp.utils.DownloadError("failed via http://user:hunter2@host:8080 for the video")
        error = media_downloader._to_download_error("u", other)
        self.assertIs(type(error), downloader.DownloadError)
        self.assertNotIn("hunter2", str(error))


class RedactionTests(unittest.TestCase):
    def test_credentials_in_proxy_urls_are_hidden(self):
        for text, expected in (
            ("http://user:pass@host:8080", "http://***@host:8080"),
            ("tried socks5h://u:p%40ss@h:1080/ twice", "tried socks5h://***@h:1080/ twice"),
            ("http://user:p@ss@host:80/x", "http://***@host:80/x"),
            ("https://www.youtube.com/watch?v=abc", "https://www.youtube.com/watch?v=abc"),
            ("see https://example.com/a?mail=x@y.z", "see https://example.com/a?mail=x@y.z"),
        ):
            with self.subTest(text=text):
                self.assertEqual(downloader.redact(text), expected)

    def test_yt_dlp_log_lines_are_redacted(self):
        with patch.object(downloader, "logger") as log:
            ytdlp_logger = downloader._YtDlpLogger()
            for method in (ytdlp_logger.debug, ytdlp_logger.info, ytdlp_logger.warning, ytdlp_logger.error):
                method("[debug] Using proxy http://user:hunter2@host:8080")
        text = " ".join(str(call) for call in log.mock_calls)
        self.assertNotIn("hunter2", text)
        self.assertIn("***@host:8080", text)

    def test_command_output_is_redacted_before_it_is_logged_and_returned(self):
        with tempfile.TemporaryFile() as stderr, patch.object(short_renderer, "logger") as log:
            stderr.write(b"ERROR: proxy http://user:hunter2@host:8080 refused")
            returned = short_renderer._log_stderr(stderr, "exit code 1")
        self.assertNotIn("hunter2", returned)
        self.assertNotIn("hunter2", " ".join(str(call) for call in log.mock_calls))

    def test_a_command_that_cannot_reach_its_proxy_raises_a_proxy_error(self):
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(downloader.YouTubeProxyError):
            short_renderer._run([sys.executable, "-c",
                                 "import sys; sys.stderr.write('Unable to connect to proxy'); sys.exit(1)"],
                                directory, 30)


class EveryCallSiteUsesTheSessionTests(unittest.TestCase):
    def test_no_pipeline_module_builds_its_own_cookie_arguments(self):
        """A call that took the cookie file by itself could reach YouTube with an
        account's cookies from the wrong IP, so only the session may do it."""
        pipeline = Path(downloader.__file__).parent
        offenders = []
        for path in pipeline.glob("*.py"):
            if path.name == "youtube_downloader.py":
                continue
            source = path.read_text(encoding="utf-8")
            if re.search(r'"cookiefile"|"--cookies"|"--proxy"|\bproxy\s*=', source):
                offenders.append(path.name)
        self.assertEqual(offenders, [])

    def test_every_module_that_runs_yt_dlp_takes_its_options_from_the_session(self):
        pipeline = Path(downloader.__file__).parent
        for name, marker in (("media_downloader.py", "session.ydl_options()"),
                             ("short_renderer.py", "session.cli_args()"),
                             ("audio_merger.py", "session.cli_args()")):
            with self.subTest(module=name):
                self.assertIn(marker, (pipeline / name).read_text(encoding="utf-8"))


class ProxySettingsTests(unittest.TestCase):
    def test_the_switches_are_off_by_default_and_editable_as_zero_or_one(self):
        from app.services import runtime_settings
        for key in ("youtube_proxy_enabled", "youtube_proxy_direct_fallback"):
            with self.subTest(key=key):
                self.assertEqual(runtime_settings.DEFAULTS[key], 0)
                spec = runtime_settings.EDITABLE[key]
                self.assertEqual((spec.minimum, spec.maximum), (0, 1))
                runtime_settings.validated({key: 1})
                with self.assertRaises(runtime_settings.InvalidSettingError):
                    runtime_settings.validated({key: 2})


if __name__ == "__main__":
    unittest.main()
