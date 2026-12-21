"""Counts what happens to each YouTube cookie account, shared across instances.

Downloads run in worker threads, so `record` is a plain function: it runs its
own short event loop (the engine uses NullPool, so it is safe on any loop).
Recording is best-effort and never breaks a download.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.core.config import settings
from app.db.session import AsyncSessionLocal
from app.integration import secret_manager_client
from app.middleware.logging import logger
from app.models.youtube_account_model import YouTubeAccountHealth

EVENTS = {"success", "refused", "rotated", "proxy_error"}


async def _record(secret_id: str, event: str, downloaded_bytes: int = 0) -> None:
    now = datetime.now(timezone.utc)
    count, last = f"{event}_count", f"last_{event}_at"
    table = YouTubeAccountHealth.__table__
    statement = insert(table).values(secret_id=secret_id, **{count: 1, last: now}, bytes_total=downloaded_bytes,
                                     updated_at=now)
    statement = statement.on_conflict_do_update(
        index_elements=[table.c.secret_id],
        set_={count: table.c[count] + 1, last: now, "bytes_total": table.c.bytes_total + downloaded_bytes,
              "updated_at": now})
    async with AsyncSessionLocal() as db:
        await db.execute(statement)
        await db.commit()


def record(secret_id: str, event: str, *, downloaded_bytes: int = 0) -> None:
    """Adds one `event` ("success", "refused", "rotated" or "proxy_error") to the
    account, and `downloaded_bytes` to its data total. Call it from a worker
    thread, not from inside a running event loop."""
    if event not in EVENTS:
        raise ValueError(f"Unknown event {event!r}")
    if not settings.database_url:
        return
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        pass
    else:
        logger.warning("youtube_account_health skipped: called inside an event loop")
        return
    try:
        asyncio.run(_record(secret_id, event, max(int(downloaded_bytes), 0)))
    except Exception as exc:  # noqa: BLE001 — health counts must never break a download
        logger.warning(f"youtube_account_health record failed for {secret_id}: {exc}")


async def list_accounts(db) -> list[dict]:
    """Every configured account, in failover order, with its counts. An account
    that has not been used yet is listed with zero counts."""
    rows = {row.secret_id: row for row in (await db.execute(select(YouTubeAccountHealth))).scalars()}
    # Host and port only, never the user name or password. The secret read blocks, so off the loop.
    proxies = await asyncio.to_thread(secret_manager_client.proxy_hosts)
    configured = list(settings.youtube_cookie_secret_ids)
    # Accounts removed from the config still show, after the configured ones.
    ordered = configured + sorted(set(rows) - set(configured))
    result = []
    for position, secret_id in enumerate(ordered):
        row = rows.get(secret_id)
        result.append({
            "secret_id": secret_id,
            "configured": secret_id in configured,
            "primary": position == 0 and secret_id in configured,
            "success_count": row.success_count if row else 0,
            "refused_count": row.refused_count if row else 0,
            "rotated_count": row.rotated_count if row else 0,
            "proxy_error_count": row.proxy_error_count if row else 0,
            "bytes_total": row.bytes_total if row else 0,
            "proxy": proxies.get(secret_id),
            "last_success_at": row.last_success_at if row else None,
            "last_refused_at": row.last_refused_at if row else None,
            "last_rotated_at": row.last_rotated_at if row else None,
            "last_proxy_error_at": row.last_proxy_error_at if row else None,
        })
    return result
