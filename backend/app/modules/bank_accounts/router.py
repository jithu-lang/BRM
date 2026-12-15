"""/api/bank-reconciliation/bank-entries  TMB / HDFC Statement of Account and bank statement rows."""
from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter, Depends, Request

from app.common.dates import parse_report_date
from app.core.cache import cached_json
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import any_user
from app.modules.auth.service import CurrentUser
from app.modules.bank_accounts import service

router = APIRouter(prefix="/api/bank-reconciliation", tags=["TMB / HDFC accounts"])


@router.get("/bank-entries")
def bank_entries(
    request: Request,
    bank: Literal["tmb", "hdfc"],
    kind: Literal["receipt", "statement"],
    date: Optional[str] = None,
    location: Optional[str] = None,
    _: CurrentUser = Depends(any_user),
    __=Depends(rate_limit("read")),
    db=Depends(get_db),
):
    """kind=receipt: Statement of Account (receipts); kind=statement: bank statement."""
    day = parse_report_date(date)
    location = (location or "").strip()
    key = f"bank-entries:v2:{bank}:{kind}:{day}:{location or 'all'}"
    return cached_json(request, key, lambda: service.entries(db, day, bank, kind, location or None))


@router.get("/bank-entries/carry")
def bank_entries_carry(
    request: Request,
    bank: Literal["tmb", "hdfc"],
    location: Optional[str] = None,
    _: CurrentUser = Depends(any_user),
    __=Depends(rate_limit("read")),
    db=Depends(get_db),
):
    """Open Statement of Account entries (Not matched / Amount matched) of every business date."""
    location = (location or "").strip()
    return cached_json(request, f"bank-carry:v1:{bank}:{location or 'all'}",
                       lambda: service.carry_entries(db, bank, location or None))
