from __future__ import annotations

import re
import unicodedata
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, BeforeValidator, Field, StringConstraints, model_validator

from app.core.config import settings

_MAX_PAGES = 60  # the editor sends the pages nearest to the open one
_MAX_LINES = 6000
_MAX_CHARS = 300_000


class PdfEditLine(BaseModel):
    id: int = Field(ge=1, le=_MAX_LINES)
    text: str = Field(max_length=1000)
    # Its top left corner in percent of the page as shown.
    x: int = Field(ge=-100, le=200)
    y: int = Field(ge=-100, le=200)


class PdfEditPage(BaseModel):
    page: int = Field(ge=1, le=5000)
    lines: list[PdfEditLine] = Field(max_length=_MAX_LINES)


class PdfEditTurn(BaseModel):
    request: str = Field(max_length=settings.max_question_chars)
    reply: str = Field(max_length=1000)


class PdfEditRequest(BaseModel):
    request: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1,
                                              max_length=settings.max_question_chars)]
    page_count: int = Field(ge=1, le=5000)
    current_page: int = Field(ge=1, le=5000)
    selected: int | None = None
    pages: list[PdfEditPage] = Field(max_length=_MAX_PAGES)
    history: list[PdfEditTurn] = Field(default_factory=list, max_length=3)

    @model_validator(mode="after")
    def _consistent(self):
        lines = [line for page in self.pages for line in page.lines]
        if len(lines) > _MAX_LINES or sum(len(line.text) for line in lines) > _MAX_CHARS:
            raise ValueError("Too much text.")
        if len({line.id for line in lines}) != len(lines):
            raise ValueError("Line ids must be unique.")
        if max([self.current_page, *(page.page for page in self.pages)]) > self.page_count:
            raise ValueError("A page number is higher than page_count.")
        return self


def _clean(text: str) -> str:
    return "".join(char for char in text if char == "\n" or unicodedata.category(char) not in ("Cc", "Cs"))


# What the model may leave out or get wrong without spoiling the whole action.
def _color(value):
    return value.lower() if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value) else None


def _size(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and 4 <= value <= 144 else None


Text = Annotated[str, Field(max_length=1000), AfterValidator(_clean)]
Color = Annotated[str | None, BeforeValidator(_color)]
Size = Annotated[float | None, BeforeValidator(_size)]
Lines = Annotated[list[int], Field(min_length=1, max_length=200)]
Percent = Annotated[float, Field(ge=-100, le=100)]


class SetText(BaseModel):
    type: Literal["set_text"]
    line: int
    text: Text


class ReplaceAll(BaseModel):
    type: Literal["replace_all"]
    find: Annotated[Text, Field(min_length=1)]
    replace: Text


class Style(BaseModel):
    type: Literal["style"]
    line: int
    color: Color = None
    size: Size = None
    bold: bool | None = None
    italic: bool | None = None

    @model_validator(mode="after")
    def _something(self):
        if self.color is None and self.size is None and self.bold is None and self.italic is None:
            raise ValueError("Nothing to change.")
        return self


class Highlight(BaseModel):
    type: Literal["highlight"]
    line: int
    color: Color = None


class RemoveLines(BaseModel):
    """Unlike an empty set_text, the lines below move up."""
    type: Literal["remove_lines"]
    lines: Lines


class MoveLines(BaseModel):
    type: Literal["move_lines"]
    lines: Lines
    dx: Percent = 0  # percent of the page; positive is right and down
    dy: Percent = 0

    @model_validator(mode="after")
    def _somewhere(self):
        if not self.dx and not self.dy:
            raise ValueError("Nothing to move.")
        return self


class AlignLines(BaseModel):
    type: Literal["align_lines"]
    lines: Lines
    to: Literal["left", "center", "right"]
    like: int | None = None  # a line whose edge or middle to match, instead of the page's


class CopySection(BaseModel):
    """What stands under one heading takes the place of what stands under another, on any page.
    The browser finds where a section ends: models are bad at counting its lines."""
    type: Literal["copy_section"]
    heading: int
    to_heading: int

    @model_validator(mode="after")
    def _apart(self):
        if self.heading == self.to_heading:
            raise ValueError("The same section.")
        return self


class Tidy(BaseModel):
    type: Literal["tidy"]
    page: int


class AddText(BaseModel):
    type: Literal["add_text"]
    page: int
    x: float = Field(ge=0, le=100)
    y: float = Field(ge=0, le=100)
    text: Annotated[Text, Field(min_length=1)]
    color: Color = None
    size: Size = None
    bold: bool | None = None


class RotatePage(BaseModel):
    type: Literal["rotate_page"]
    page: int
    degrees: Literal[90, 180, 270]


class DeletePage(BaseModel):
    type: Literal["delete_page"]
    page: int


class MovePage(BaseModel):
    type: Literal["move_page"]
    page: int
    to: int


PdfAction = Annotated[
    SetText | ReplaceAll | RemoveLines | Style | Highlight | MoveLines | AlignLines | CopySection | Tidy | AddText
    | RotatePage | DeletePage | MovePage,
    Field(discriminator="type")]

