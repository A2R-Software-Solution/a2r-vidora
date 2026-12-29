"""Cleaning and cutting the text of a PDF page, and page numbers in questions."""
from __future__ import annotations

import re
import unicodedata

from app.core.config import settings

# After a sentence (also the Hindi danda) or at a line break.
_BREAK = re.compile(r"(?<=[.!?।॥])\s+|\n+")

_PAGE_WORD = r"(?:pages?|pgs?|pp?|पेज|पृष्ठ|पन्ना|पन्ने)"
_PAGE_REFERENCE = re.compile(
    rf"(?<!\w){_PAGE_WORD}\.?\s*(?:number|no\.?|नंबर|संख्या)?\s*#?\s*(\d{{1,4}})(?!\w)"
    r"(?:\s*(?:-|–|to|se|से)\s*(\d{1,4})(?!\w))?", re.IGNORECASE)


def clean_text(text: str) -> str:
    """Without the characters a PDF may hold but PostgreSQL or UTF-8 cannot, and
    without stray control characters. Joiners stay: they are Hindi spelling."""
    text = "".join(
        char if char == "\n" or unicodedata.category(char) not in ("Cc", "Cs") else " " for char in text)
    text = re.sub(r"[^\S\n]+", " ", unicodedata.normalize("NFC", text))
    return re.sub(r" ?\n[ \n]*", "\n", text).strip()


def _split_long(piece: str, limit: int) -> list[str]:
    parts = []
    while len(piece) > limit:
        cut = piece.rfind(" ", 1, limit + 1)
        cut = cut if cut > 0 else limit
        parts.append(piece[:cut].strip())
        piece = piece[cut:].strip()
    return [*parts, piece] if piece else parts


def chunk_page(text: str, *, target: int = settings.target_chunk_chars,
               maximum: int = settings.max_chunk_chars) -> list[str]:
    """Cleaned page text as chunks of whole sentences, about `target` and never
    more than `maximum` characters."""
    chunks: list[str] = []
    current = ""
    for piece in _BREAK.split(text):
        for part in _split_long(piece.strip(), maximum):
            if current and len(current) + 1 + len(part) > maximum:
                chunks.append(current)
                current = ""
            current = f"{current} {part}" if current else part
            if len(current) >= target:
                chunks.append(current)
                current = ""
    return [*chunks, current] if current else chunks


def page_range(question: str, page_count: int) -> tuple[int, int] | None:
    """(first, last) page a question names, like "page 5" or "पेज 3 से 7".
    None for no page, several separate ones, or one the document does not have."""
    found = _PAGE_REFERENCE.findall(question)
    if len(found) != 1:
        return None
    first = int(found[0][0])
    last = int(found[0][1] or first)
    first, last = min(first, last), max(first, last)
    return (first, last) if 1 <= first and last <= page_count else None
