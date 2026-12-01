from __future__ import annotations

import json
import time
from dataclasses import dataclass
from urllib.parse import urlsplit

from google.api_core import exceptions as gcp_exceptions
from google.cloud import secretmanager

from app.core.config import settings
from app.middleware.logging import logger

# Keep this short (about a minute). When YouTube rotates a session, only the
# instance that saw the rotation updates its own copy; other instances keep
# the old cookie until their copy expires, and YouTube can end a session whose
# rotated-out cookie is used again.
_CACHE_TTL_SECONDS = settings.cookie_cache_ttl_seconds


@dataclass
class _CacheEntry:
    content: str
    fetched_at: float


_cache: dict[str, _CacheEntry] = {}
# Accounts YouTube just refused, skipped until this time (monotonic seconds).
_cooling: dict[str, float] = {}
_COOLDOWN_SECONDS = 600
# A broken proxy is not YouTube's verdict on the account, so it is skipped only briefly.
_PROXY_COOLDOWN_SECONDS = 120
_PROXY_SCHEMES = {"http", "https", "socks4", "socks5", "socks5h"}
_client: secretmanager.SecretManagerServiceClient | None = None


def _get_client() -> secretmanager.SecretManagerServiceClient:
    global _client
    if _client is None:
        _client = secretmanager.SecretManagerServiceClient()
    return _client


def _fetch_secret(secret_id: str) -> str:
    """Fetches the 'latest' version of a secret's payload as text."""
    name = f"projects/{settings.gcp_project_id}/secrets/{secret_id}/versions/latest"
    response = _get_client().access_secret_version(name=name)
    return response.payload.data.decode("utf-8")


def _get_cached_secret(secret_id: str) -> str:
    cached = _cache.get(secret_id)
    now = time.time()

    if cached is not None and (now - cached.fetched_at) < _CACHE_TTL_SECONDS:
        return cached.content

    logger.info(f"Fetching secret from Secret Manager: {secret_id}")
    content = _fetch_secret(secret_id)
    _cache[secret_id] = _CacheEntry(content=content, fetched_at=now)
    return content


def get_youtube_cookie(exclude: tuple[str, ...] | set[str] = ()) -> tuple[str, str]:
    """
    Returns (secret_id, cookie_content) for the first configured YouTube
    account that is not cooling down: the first account is the primary and
    the rest are fallbacks, used only while it is refused. Content is cached
    in-memory per secret_id for _CACHE_TTL_SECONDS to avoid a Secret
    Manager round-trip on every download.

    Callers that pass the cookiefile to yt-dlp should hang onto
    secret_id and pass it to update_youtube_cookie() afterwards, so
    any session refresh yt-dlp wrote to the file gets persisted back.
    """
    now = time.monotonic()
    ids = [s for s in settings.youtube_cookie_secret_ids if s not in exclude]
    if not ids:
        raise LookupError("No YouTube cookie account left to try.")
    # Prefer accounts YouTube has not refused recently; if all were, try them anyway.
    ready = [s for s in ids if _cooling.get(s, 0) <= now]
    secret_id = (ready or ids)[0]
    return secret_id, _get_cached_secret(secret_id)


def report_bad_youtube_cookie(secret_id: str) -> None:
    """YouTube refused this account's session: skip it for a while and drop the
    in-memory copy, so a freshly rotated secret is picked up on the next use."""
    _cooling[secret_id] = time.monotonic() + _COOLDOWN_SECONDS
    _cache.pop(secret_id, None)
    logger.warning(f"YouTube refused cookies of {secret_id}; skipping it for {_COOLDOWN_SECONDS}s")


def cookie_lines(content: str) -> frozenset[str]:
    """The cookies in a Netscape cookies.txt, whatever their order. Comments and
    blank lines are left out, but `#HttpOnly_` lines are cookies, not comments."""
    lines = (line.strip() for line in content.splitlines())
    return frozenset(line for line in lines
                     if line and (not line.startswith("#") or line.startswith("#HttpOnly_")))


def cookies_changed(old: str, new: str) -> bool:
    """True when a cookie was added, removed or given a new value or expiry. A
    rewritten header or a new line order alone is not worth a new version."""
    return cookie_lines(old) != cookie_lines(new)


# Destroys per call, so a long backlog never holds up a download; the rest goes
# on later calls, or at once with scripts/prune_cookie_versions.py.
_PRUNE_LIMIT = 20


def old_versions(secret_id: str, keep: int | None = None) -> list:
    """Enabled versions of `secret_id` beyond the newest `keep`, oldest first.
    Disabled versions are left alone: someone disabled them on purpose."""
    keep = keep or settings.cookie_versions_kept
    parent = f"projects/{settings.gcp_project_id}/secrets/{secret_id}"
    versions = list(_get_client().list_secret_versions(
        request={"parent": parent, "filter": "state:ENABLED"}))
    versions.sort(key=lambda version: version.create_time, reverse=True)
    return list(reversed(versions[keep:]))


def destroy_versions(versions, limit: int | None = None) -> int:
    """Destroys `versions` (at most `limit`) and returns how many were destroyed.
    One another instance already destroyed is skipped; any other refusal, such
    as a missing permission, stops the run."""
    destroyed = 0
    for version in versions[:limit]:
        try:
            _get_client().destroy_secret_version(request={"name": version.name})
            destroyed += 1
        except (gcp_exceptions.NotFound, gcp_exceptions.FailedPrecondition):
            continue
    return destroyed


def prune_youtube_cookie_versions(secret_id: str) -> None:
    """Best-effort: keeps the newest `cookie_versions_kept` enabled versions of
    the secret (the older ones are there to roll back a bad rotation by hand)
    and destroys the rest. Every enabled or disabled version is billed monthly."""
    try:
        destroyed = destroy_versions(old_versions(secret_id), _PRUNE_LIMIT)
        if destroyed:
            logger.info(f"Destroyed {destroyed} old cookie versions of {secret_id}")
    except Exception as exc:  # noqa: BLE001 — cleanup must never break the pipeline
        logger.warning(f"Failed to prune old cookie versions of {secret_id}: {exc}")


class ProxyConfigError(Exception):
    """The proxy secret could not be read or is not valid JSON."""


def _proxy_accounts() -> dict[str, str]:
    """Account secret id -> proxy URL, from the proxy secret. The secret is JSON:
    {"accounts": {"<cookie secret id>": "http://user:pass@host:port"}}. An entry
    that is not a proxy URL is skipped (its value is never logged: it holds a password)."""
    secret_id = settings.youtube_proxy_secret_id
    if not secret_id:
        return {}
    try:
        accounts = json.loads(_get_cached_secret(secret_id)).get("accounts") or {}
    except Exception as exc:  # noqa: BLE001 — the reason may quote the secret, so only its type is kept
        raise ProxyConfigError(f"Proxy secret {secret_id} could not be read ({type(exc).__name__}).") from None
    valid = {}
    for account, url in accounts.items():
        parts = urlsplit(url) if isinstance(url, str) else None
        if parts is None or parts.scheme not in _PROXY_SCHEMES or not parts.hostname:
            logger.warning(f"Ignoring the proxy of {account}: not a proxy URL")
            continue
        valid[account] = url
    return valid


def youtube_proxies() -> dict[str, str]:
    """Every account's proxy URL from the proxy secret, whether or not proxies are
    switched on. For scripts that test the proxies; the URLs hold passwords, so
    never print them. Raises ProxyConfigError when the secret is unreadable."""
    return _proxy_accounts()


def get_youtube_proxy(account_id: str) -> str | None:
    """The proxy URL this cookie account must use, or None when proxies are off or
    this account has none. Raises ProxyConfigError when the proxy secret is unreadable."""
    if not settings.youtube_proxy_enabled:
        return None
    return _proxy_accounts().get(account_id)


def proxy_hosts() -> dict[str, str]:
    """Account secret id -> "host:port" of its proxy, for the admin panel. Never the
    user name or password. Empty when no proxy secret is set or it cannot be read."""
    try:
        accounts = _proxy_accounts()
    except ProxyConfigError:
        return {}
    hosts = {}
    for account, url in accounts.items():
        parts = urlsplit(url)
        hosts[account] = f"{parts.hostname}:{parts.port}" if parts.port else parts.hostname
    return hosts


def report_bad_youtube_proxy(secret_id: str) -> None:
    """This account's proxy failed: skip the account briefly, and re-read the proxy
    secret next time so a corrected one is picked up."""
    _cooling[secret_id] = time.monotonic() + _PROXY_COOLDOWN_SECONDS
    if settings.youtube_proxy_secret_id:
        _cache.pop(settings.youtube_proxy_secret_id, None)
    logger.warning(f"Proxy of {secret_id} failed; skipping the account for {_PROXY_COOLDOWN_SECONDS}s")


def update_youtube_cookie(secret_id: str, new_content: str) -> None:
    """
    Adds a new Secret Manager version for `secret_id` with the given
    cookie content, and updates the in-memory cache to match — so a
    session refresh yt-dlp performs mid-download doesn't just live in
    a local temp file that gets deleted, but gets persisted for the
    next call too. Best-effort: logs and swallows failures rather than
    breaking the pipeline over a refresh-persistence issue.
    """
    try:
        parent = f"projects/{settings.gcp_project_id}/secrets/{secret_id}"
        _get_client().add_secret_version(
            parent=parent, payload={"data": new_content.encode("utf-8")}
        )
        _cache[secret_id] = _CacheEntry(content=new_content, fetched_at=time.time())
        logger.info(f"Persisted refreshed cookies for {secret_id}")
    except Exception as exc:  # noqa: BLE001 — never let a refresh-save failure break the pipeline
        logger.warning(f"Failed to persist refreshed cookies for {secret_id}: {exc}")
        return
    prune_youtube_cookie_versions(secret_id)
