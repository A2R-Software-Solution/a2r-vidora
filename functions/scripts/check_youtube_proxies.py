"""Checks the YouTube proxies before they are switched on (or after a provider change).

For every cookie account that has a proxy in the proxy secret it prints:
  * the proxy's host and port (never the user name or password),
  * the IP address the outside world sees through it (the exit IP),
  * the result of a metadata-only yt-dlp probe of a public video through it.

The probe does not use the account's cookies, so YouTube may still ask the
session to sign in; that is reported as "proxy works, YouTube asked to sign in"
and is not a proxy fault. Nothing is downloaded and no cookie is touched.

Run from functions, with the same environment as the server
(GCP_PROJECT_ID, YOUTUBE_COOKIE_SECRET_IDS, YOUTUBE_PROXY_SECRET_ID) and
credentials that may read the secrets:

    venv/Scripts/python.exe -m scripts.check_youtube_proxies
    venv/Scripts/python.exe -m scripts.check_youtube_proxies --exit-ip-only

It works while YOUTUBE_PROXY_ENABLED is still 0.
"""
import argparse
import sys
from urllib.parse import urlsplit

import yt_dlp

from app.core.config import settings
from app.integration import secret_manager_client as secrets
from app.pipeline import youtube_downloader as downloader

# The first video ever uploaded to YouTube: public and not going away.
DEFAULT_VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw"
EXIT_IP_URL = "https://api.ipify.org"


class _Quiet:
    def debug(self, message):
        pass

    info = warning = error = debug


def _options(proxy):
    return {"proxy": proxy, "quiet": True, "no_warnings": True, "logger": _Quiet(),
            "socket_timeout": settings.download_timeout_seconds, "retries": 0}


def exit_ip(proxy):
    with yt_dlp.YoutubeDL(_options(proxy)) as ydl:
        return ydl.urlopen(EXIT_IP_URL).read().decode("utf-8", "replace").strip()


def probe(proxy, url):
    options = _options(proxy) | {"extractor_args": downloader.pot_extractor_args(),
                                 "js_runtimes": downloader._resolve_js_runtime()}
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=False)
    return f"OK ({info.get('duration')}s, \"{(info.get('title') or '')[:40]}\")"


def short(error):
    return downloader.redact(str(error)).replace("\n", " ")[:160]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default=DEFAULT_VIDEO, help="public video to probe (default: %(default)s)")
    parser.add_argument("--exit-ip-only", action="store_true", help="skip the YouTube probe")
    args = parser.parse_args()
    if not settings.youtube_proxy_secret_id:
        parser.error("YOUTUBE_PROXY_SECRET_ID is empty: there is no proxy secret to check")

    try:
        proxies = secrets.youtube_proxies()
    except secrets.ProxyConfigError as exc:
        print(f"Proxy secret: {exc}")
        return 1
    if not proxies:
        print("The proxy secret has no valid proxy URLs.")
        return 1

    failed = 0
    for account in settings.youtube_cookie_secret_ids:
        proxy = proxies.get(account)
        if not proxy:
            print(f"{account}: no proxy (this account reaches YouTube directly)")
            continue
        parts = urlsplit(proxy)
        print(f"{account}: {parts.scheme}://{parts.hostname}:{parts.port}")
        try:
            print(f"    exit IP:  {exit_ip(proxy)}")
        except Exception as exc:  # noqa: BLE001 — any failure is the result being reported
            failed += 1
            print(f"    exit IP:  FAILED, {short(exc)}")
            continue
        if args.exit_ip_only:
            continue
        try:
            print(f"    YouTube:  {probe(proxy, args.url)}")
        except Exception as exc:  # noqa: BLE001
            failure = downloader.youtube_failure(str(exc))
            if isinstance(failure, downloader.YouTubeProxyError):
                failed += 1
                print(f"    YouTube:  PROXY FAILED, {short(exc)}")
            elif failure:
                print("    YouTube:  proxy works, YouTube asked to sign in (the account's cookies are not used here)")
            else:
                failed += 1
                print(f"    YouTube:  FAILED, {short(exc)}")

    configured = set(settings.youtube_cookie_secret_ids)
    for account in sorted(set(proxies) - configured):
        print(f"{account}: has a proxy but is not in YOUTUBE_COOKIE_SECRET_IDS (unused)")
    print("Everything above works." if not failed else f"{failed} check(s) failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
