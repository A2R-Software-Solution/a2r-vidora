import unicodedata
import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AwareDatetime, AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, field_validator

Opening = Literal["christmas", "new_year", "message", "none"]
Effect = Literal["snow", "confetti", "sparkles", "none"]
Intensity = Literal["low", "medium", "high"]

# Zero-width (non-)joiners: hidden, but Hindi conjuncts and many emoji need them.
JOINERS = "\u200c\u200d"


def plain_text(value):
    """Drops control and hidden characters and extra spaces. Text with nothing
    visible left becomes empty."""
    if not isinstance(value, str):
        return value
    text = "".join(c for c in " ".join(value.split())
                   if c in JOINERS or unicodedata.category(c) not in ("Cc", "Cf", "Cs"))
    text = " ".join(text.split())
    return text if text.strip(JOINERS + " ") else ""


def sensible_date(value: datetime) -> datetime:
    # Also keeps the conversion to UTC from overflowing.
    if not 2000 <= value.year <= 2100:
        raise ValueError("date must be between the years 2000 and 2100")
    return value


Name = Annotated[str, BeforeValidator(plain_text), Field(min_length=1, max_length=60)]
Message = Annotated[str, BeforeValidator(plain_text), Field(max_length=80)]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
Date = Annotated[AwareDatetime, AfterValidator(sensible_date)]


class SiteThemeUpdate(BaseModel):
    """Fields left out stay as they are."""
    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    opening: Opening | None = None
    effect: Effect | None = None
    # None or empty: no text.
    message: Message | None = None
    # None: the animation's own colours.
    accent_color: Color | None = None
    intensity: Intensity | None = None
    starts_at: Date | None = None
    # None: runs until turned off.
    ends_at: Date | None = None
    active: bool | None = None

    @field_validator("name", "opening", "effect", "intensity", "starts_at", "active")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("must not be null")
        return v

    @field_validator("message")
    @classmethod
    def empty_is_none(cls, v: str | None) -> str | None:
        return v or None


class SiteThemeCreate(SiteThemeUpdate):
    name: Name
    opening: Opening
    effect: Effect
    intensity: Intensity = "medium"
    active: bool = True
    # Left out: starts now.


class AdminSiteTheme(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    opening: str
    effect: str
    message: str | None
    accent_color: str | None
    intensity: str
    starts_at: datetime
    ends_at: datetime | None
    active: bool
    created_by: str
    created_at: datetime
    updated_at: datetime
    # overridden: running, but another theme is shown instead.
    status: Literal["live", "scheduled", "expired", "off", "overridden"]


class PublicSiteTheme(BaseModel):
    """What every visitor can see: no name, admin email or future schedule."""
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    opening: str
    effect: str
    message: str | None
    accent_color: str | None
    intensity: str
    ends_at: datetime | None


class SiteThemeResponse(BaseModel):
    theme: PublicSiteTheme | None
