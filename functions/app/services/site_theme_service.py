"""Festival themes: which one the site shows now, and their management.

Visitors read from a per-instance copy of the themes that is at most
REFRESH_SECONDS old. Which of them is live is worked out on every read, so a
theme already in the copy starts and ends on time.
"""
from __future__ import annotations

import time
import uuid
from collections.abc import Iterable
from datetime import datetime, timezone

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import AsyncSessionLocal
from app.middleware.logging import logger
from app.models.site_theme_model import SiteTheme

REFRESH_SECONDS = 30
MAX_THEMES = 50

_themes: list[SiteTheme] = []
_loaded_at: float | None = None


class SiteThemeError(ValueError):
    """The theme cannot be saved. The message is safe to show the admin."""


def _running(theme: SiteTheme, now: datetime) -> bool:
    return theme.active and theme.starts_at <= now and (theme.ends_at is None or theme.ends_at > now)


def pick_current(themes: Iterable[SiteTheme], now: datetime) -> SiteTheme | None:
    """The running theme that started last; if equal, the one created last."""
    return max((t for t in themes if _running(t, now)),
               key=lambda t: (t.starts_at, t.created_at), default=None)


def theme_status(theme: SiteTheme, current: SiteTheme | None, now: datetime) -> str:
    if not theme.active:
        return "off"
    if theme.ends_at is not None and theme.ends_at <= now:
        return "expired"
    if theme.starts_at > now:
        return "scheduled"
    return "live" if current is not None and current.id == theme.id else "overridden"


def theme_problem(theme: SiteTheme) -> str | None:
    """Why the theme cannot be saved, or None when it can."""
    if theme.opening == "none" and theme.effect == "none":
        return "Choose an opening, an effect, or both."
    if theme.opening == "message" and not theme.message:
        return "Write the message for the opening."
    if theme.ends_at is not None and theme.ends_at <= theme.starts_at:
        return "The end must be after the start."
    return None


def invalidate() -> None:
    """Makes the next visitor read reload the themes."""
    global _loaded_at
    _loaded_at = None


async def current_theme() -> SiteTheme | None:
    """The theme to show now. A failed load is only logged: the last loaded
    themes stay in use, so a database problem never breaks the site."""
    global _themes, _loaded_at
    tick = time.monotonic()
    if _loaded_at is None or tick - _loaded_at >= REFRESH_SECONDS:
        _loaded_at = tick  # also after a failure, so a broken table is not queried on every request
        try:
            async with AsyncSessionLocal() as db:
                _themes = list((await db.execute(select(SiteTheme).where(
                    SiteTheme.active,
                    or_(SiteTheme.ends_at.is_(None), SiteTheme.ends_at > datetime.now(timezone.utc)),
                ))).scalars())
        except Exception:
            logger.exception("site_themes_refresh_failed")
    return pick_current(_themes, datetime.now(timezone.utc))


class SiteThemeService:
    """Admin panel."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def list(self) -> list[dict]:
        themes = (await self.db.execute(
            select(SiteTheme).order_by(SiteTheme.starts_at.desc(), SiteTheme.created_at.desc()))).scalars().all()
        now = datetime.now(timezone.utc)
        current = pick_current(themes, now)
        return [self._row(t, theme_status(t, current, now)) for t in themes]

    async def create(self, data: dict, *, admin_email: str) -> dict:
        data = {**data, "starts_at": data.get("starts_at") or datetime.now(timezone.utc)}
        theme = SiteTheme(id=uuid.uuid4(), created_by=admin_email, **data)
        problem = theme_problem(theme)
        if problem:
            raise SiteThemeError(problem)
        count = (await self.db.execute(select(func.count()).select_from(SiteTheme))).scalar_one()
        if count >= MAX_THEMES:
            raise SiteThemeError(f"There are already {MAX_THEMES} themes. Delete an old one first.")
        self.db.add(theme)
        return await self._saved(theme, "created", admin_email)

    async def update(self, theme_id: uuid.UUID, data: dict, *, admin_email: str) -> dict:
        # Locked, so two edits at once cannot together produce an invalid theme.
        theme = (await self.db.execute(
            select(SiteTheme).where(SiteTheme.id == theme_id).with_for_update())).scalar_one_or_none()
        if theme is None:
            raise LookupError(theme_id)
        for key, value in data.items():
            setattr(theme, key, value)
        problem = theme_problem(theme)
        if problem:
            await self.db.rollback()
            raise SiteThemeError(problem)
        return await self._saved(theme, "updated", admin_email)

    async def delete(self, theme_id: uuid.UUID, *, admin_email: str) -> bool:
        result = await self.db.execute(delete(SiteTheme).where(SiteTheme.id == theme_id))
        await self.db.commit()
        if not result.rowcount:
            return False
        invalidate()
        logger.info("site_theme_deleted id=%s admin=%s", theme_id, admin_email)
        return True

    async def _saved(self, theme: SiteTheme, action: str, admin_email: str) -> dict:
        await self.db.commit()
        invalidate()
        logger.info("site_theme_%s id=%s admin=%s", action, theme.id, admin_email)
        await self.db.refresh(theme)
        return next((row for row in await self.list() if row["id"] == theme.id),
                    self._row(theme, "off"))  # deleted by another admin just now

    @staticmethod
    def _row(t: SiteTheme, status: str) -> dict:
        return {"id": t.id, "name": t.name, "opening": t.opening, "effect": t.effect, "message": t.message,
                "accent_color": t.accent_color, "intensity": t.intensity, "starts_at": t.starts_at,
                "ends_at": t.ends_at, "active": t.active, "created_by": t.created_by,
                "created_at": t.created_at, "updated_at": t.updated_at, "status": status}
