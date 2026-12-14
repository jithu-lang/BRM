"""Same Remarks routes (/api/bank-reconciliation/same-remarks)."""
from datetime import date, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.core.cache import cached_json, invalidate_data
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import admin_only, any_user, can_edit
from app.modules.auth.service import CurrentUser
from app.modules.same_remarks import service

router = APIRouter(prefix="/api/bank-reconciliation/same-remarks", tags=["Same remarks"])


def _day(value: Optional[str], name: str) -> Optional[date]:
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{name} must use YYYY-MM-DD format.") from None


@router.get("")
def same_remarks(request: Request, start: Optional[str] = None, end: Optional[str] = None,
                 one_day: Optional[str] = Query(None, alias="date"),
                 _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")), db=Depends(get_db)):
    """Groups of bank lines with the same Remarks, for one date (date=) or a range (start=, end=).
    Without dates: the 30 days up to today."""
    one = _day(one_day, "Date")
    first, last = (one, one) if one else (_day(start, "Start"), _day(end, "End"))
    last = last or first or date.today()
    first = first or last - timedelta(days=29)
    if first > last:
        first, last = last, first
    if (last - first).days > 120:
        raise HTTPException(status_code=400, detail="Choose a range of at most 120 days.")
    return cached_json(request, f"same-remarks:v1:{first}:{last}", lambda: service.same_remark_groups(db, first, last))


class ReviewIn(BaseModel):
    bank_role: str = Field(..., max_length=40)
    bank_row_id: int
    report_date: str
    mapped_type: str = Field(..., max_length=20)
    mapped_ref: str = Field(..., max_length=255)
    note: Optional[str] = Field(None, max_length=2000)


@router.post("/reviews")
def save_review(payload: ReviewIn, user: CurrentUser = Depends(can_edit), __=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    """Save the manual review / mapping of one line; the response carries its unique review id."""
    _day(payload.report_date, "Date")
    review = service.save_review(db, user, payload)
    invalidate_data()
    return review


@router.delete("/reviews/{review_uid}")
def delete_review(review_uid: str, user: CurrentUser = Depends(admin_only), __=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    result = service.delete_review(db, user, review_uid)
    invalidate_data()
    return result
