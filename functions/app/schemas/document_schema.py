from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

# Outer bounds only, to refuse absurd bodies early. The real limits are settings
# an admin can change; DocumentService checks those.
_MAX_PAGES = 1000
_MAX_PAGE_CHARS = 200_000


class DocumentPage(BaseModel):
    page: int = Field(ge=1, le=_MAX_PAGES)
    text: str = Field(max_length=_MAX_PAGE_CHARS)


class DocumentCreate(BaseModel):
    # Made by the client, so that a request sent again does not charge twice.
    id: uuid.UUID
    filename: str = Field(min_length=1, max_length=300)
    page_count: int = Field(ge=1, le=_MAX_PAGES)
    # Pages without text may be left out.
    pages: list[DocumentPage] = Field(max_length=_MAX_PAGES)

    @model_validator(mode="after")
    def _pages_in_order(self):
        numbers = [page.page for page in self.pages]
        if any(b <= a for a, b in zip(numbers, numbers[1:])):
            raise ValueError("Pages must be in order, each once.")
        if numbers and numbers[-1] > self.page_count:
            raise ValueError("A page number is higher than page_count.")
        return self


class DocumentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    page_count: int
    text_page_count: int
    credit_cost: int
    status: Literal["queued", "processing", "completed", "failed"]
    error_code: str | None
    chunk_count: int
    embedded_chunk_count: int
    summary: str | None
    created_at: datetime
    expires_at: datetime


class DocumentListResponse(BaseModel):
    items: list[DocumentResponse]
    total: int
    limit: int
    offset: int


class DocumentAnswer(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_id: uuid.UUID
    question: str
    answer: str
    created_at: datetime


class DocumentAnswerList(BaseModel):
    items: list[DocumentAnswer]
    total: int
    limit: int
    offset: int
