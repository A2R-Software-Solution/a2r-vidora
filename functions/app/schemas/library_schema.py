from pydantic import BaseModel

from app.schemas.short_schema import ShortResponse
from app.schemas.video_schema import VideoResponse


class LibraryItem(BaseModel):
    video: VideoResponse
    reels: list[ShortResponse]


class LibraryResponse(BaseModel):
    items: list[LibraryItem]
    total: int
    limit: int
    offset: int
