"""Reconcile / rerun one date, and read saved state (paths unchanged)."""
from __future__ import annotations

from typing import Dict, Optional

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field

from app.common.dates import parse_report_date
from app.core.cache import cached_json
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import admin_only, any_user, can_edit
from app.modules.auth.service import CurrentUser
from app.modules.reports import service

router = APIRouter(prefix="/api/bank-reconciliation", tags=["Reports"])
NO_STORE = "no-store, no-cache, must-revalidate, max-age=0"


class ReconcileRequest(BaseModel):
    upload_ids: Dict[str, str] = Field(..., min_length=1)  # any subset of the four roles
    report_date: Optional[str] = None  # YYYY-MM-DD business date to reconcile


def _run(payload: ReconcileRequest, response: Response, user: CurrentUser, db, rerun: bool) -> dict:
    response.headers["Cache-Control"] = NO_STORE
    day = parse_report_date(payload.report_date, default_today=False) or parse_report_date(None)
    return service.run_reconciliation(db, user.actor, dict(payload.upload_ids), day, rerun,
                                      audit_action="report.rerun" if rerun else "report.reconcile")


@router.post("/reconcile-four-files")
def reconcile_four_files(payload: ReconcileRequest, response: Response, user: CurrentUser = Depends(admin_only),
                         _=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    return _run(payload, response, user, db, rerun=False)


@router.post("/rerun-carry-forward")
def rerun_carry_forward(payload: ReconcileRequest, response: Response, user: CurrentUser = Depends(can_edit),
                        _=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    """Re-validate the carry forward (unmatched) entries of one date against its documents."""
    return _run(payload, response, user, db, rerun=True)


@router.get("/state")
def saved_state(request: Request, date: Optional[str] = None, _: CurrentUser = Depends(any_user),
                __=Depends(rate_limit("read")), db=Depends(get_db)):
    day = parse_report_date(date)
    # Bump this key when the response shape/filtering changes so old Redis entries don't mask fixes.
    return cached_json(request, f"state:v3:{day}", lambda: service.state(db, day))


@router.get("/dates")
def stored_dates(request: Request, _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")),
                 db=Depends(get_db)):
    return cached_json(request, "dates", lambda: {"dates": service.list_dates(db)})
