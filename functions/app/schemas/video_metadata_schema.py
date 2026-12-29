from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.short_schema import ShortRange

MetadataLanguage = Literal["auto", "en", "hi", "hinglish"]


class VideoMetadataRequest(BaseModel):
    """Both times for one reel, neither for the whole video."""
    model_config = ConfigDict(extra="forbid")

    start_time: int | None = Field(default=None, ge=0, strict=True)
    end_time: int | None = Field(default=None, gt=0, strict=True)
    language: MetadataLanguage = "auto"

    @model_validator(mode="after")
    def validate_range(self):
        if (self.start_time is None) != (self.end_time is None):
            raise ValueError("Send both start_time and end_time, or neither.")
        if self.start_time is not None:
            ShortRange(start_time=self.start_time, end_time=self.end_time)
        return self


class VideoMetadataResponse(BaseModel):
    titles: list[str]
    description: str
    hashtags: list[str]
