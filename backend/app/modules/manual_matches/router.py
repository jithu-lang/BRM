"""Manual matches (/api/bank-reconciliation/manual-matches): list, create, delete."""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.core.cache import cached_json, invalidate_data
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import any_user, can_edit
from app.modules.auth.service import CurrentUser
from app.modules.manual_matches import service

router = APIRouter(prefix="/api/bank-reconciliation/manual-matches", tags=["Manual matches"])


def _day(value: Optional[str], name: str) -> Optional[date]:
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{name} must use YYYY-MM-DD format.") from None


@router.get("")
def list_manual_matches(request: Request, start: Optional[str] = None, end: Optional[str] = None,
                        _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")), db=Depends(get_db)):
    """Manual matches whose book entry or bank line is dated in start..end (all of them without dates)."""
    first, last = _day(start, "Start"), _day(end, "End")
    if (first is None) != (last is None):
        raise HTTPException(status_code=400, detail="Give both start and end, or neither.")
    if first and last and first > last:
        first, last = last, first
    if first and last and (last - first).days > service.MAX_DAYS:
        raise HTTPException(status_code=400, detail=f"Choose a range of at most {service.MAX_DAYS} days.")
    return cached_json(request, f"manual-matches:v2:{first}:{last}", lambda: service.list_matches(db, first, last))


class JournalIn(BaseModel):
    """The corrected entry (match bar edited, "Create new entry")."""
    date: Optional[str] = None
    party: Optional[str] = Field(None, max_length=255)
    ref: Optional[str] = Field(None, max_length=255)
    amount: Optional[float] = None


class MatchIn(BaseModel):
    book_source: str = Field(..., max_length=20)
    book_key: str = Field(..., min_length=1, max_length=160)
    book_date: Optional[str] = None
    book_party: Optional[str] = Field(None, max_length=255)
    book_ref: Optional[str] = Field(None, max_length=255)
    book_amount: Optional[float] = None
    bank_source: str = Field(..., max_length=20)
    bank_row_id: int
    bank_date: str
    note: Optional[str] = Field(None, max_length=2000)
    journal: Optional[JournalIn] = None


@router.post("")
def create_manual_match(payload: MatchIn, user: CurrentUser = Depends(can_edit), __=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    _day(payload.bank_date, "Bank date")
    _day(payload.book_date, "Book date")
    if payload.journal is not None:
        _day(payload.journal.date, "New entry date")
    match = service.create_match(db, user, payload)
    invalidate_data()
    return match


@router.delete("/{match_uid}")
def delete_manual_match(match_uid: str, user: CurrentUser = Depends(can_edit), __=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    result = service.delete_match(db, user, match_uid)
    invalidate_data()
    return result
