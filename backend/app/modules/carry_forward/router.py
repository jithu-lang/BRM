"""/api/bank-reconciliation/carry-forward/*  (paths unchanged; /all, /rerun-all and /auto-match added)."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel

from app.core.cache import cached_json
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import any_user, can_edit
from app.modules.auth.service import CurrentUser
from app.modules.carry_forward import service

router = APIRouter(prefix="/api/bank-reconciliation/carry-forward", tags=["Carry forward"])
NO_STORE = "no-store, no-cache, must-revalidate, max-age=0"


class CarryEditRequest(BaseModel):
    report_date: str
    target: Literal["collection", "cigarette"]  # collection row, or cigarette register row
    row_id: int
    cheque_no: str  # corrected cheque / instrument reference


class CarryDeleteRequest(BaseModel):
    report_date: str
    target: Literal["collection", "cigarette"]
    row_id: int


class UndoRequest(BaseModel):
    report_date: str


@router.post("/edit")
def edit_entry(payload: CarryEditRequest, response: Response, user: CurrentUser = Depends(can_edit),
               _=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    """Correct a typo in a carry forward entry, re-run the matching and save the report."""
    response.headers["Cache-Control"] = NO_STORE
    return service.edit_entry(db, user.actor, payload.report_date, payload.target, payload.row_id,
                              payload.cheque_no)


@router.post("/delete")
def delete_entry(payload: CarryDeleteRequest, response: Response, user: CurrentUser = Depends(can_edit),
                 _=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    """Delete one source row, then rebuild and save the report for its date."""
    response.headers["Cache-Control"] = NO_STORE
    return service.delete_entry(db, user.actor, payload.report_date, payload.target, payload.row_id)


@router.post("/undo")
def undo_edit(payload: UndoRequest, response: Response, user: CurrentUser = Depends(can_edit),
              _=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    response.headers["Cache-Control"] = NO_STORE
    return service.undo_edit(db, user.actor, payload.report_date)


@router.post("/redo")
def redo_edit(payload: UndoRequest, response: Response, user: CurrentUser = Depends(can_edit),
              _=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    response.headers["Cache-Control"] = NO_STORE
    return service.redo_edit(db, user.actor, payload.report_date)


@router.get("/all")
def all_carry_forward(request: Request, _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")),
                      db=Depends(get_db)):
    """Return carry forward entries for every saved report date."""
    return cached_json(request, "carry:all", lambda: service.list_all_carry_forward(db))


@router.post("/rerun-all")
def rerun_all(response: Response, user: CurrentUser = Depends(can_edit), _=Depends(rate_limit("rerun_all")),
              db=Depends(get_db)):
    """Match every date's carry forward entries against all uploaded bank statements and challans."""
    response.headers["Cache-Control"] = NO_STORE
    return service.rerun_all(db, user.actor)


@router.post("/auto-match")
def auto_match(response: Response, user: CurrentUser = Depends(can_edit), _=Depends(rate_limit("reconcile")),
               db=Depends(get_db)):
    """Run automatically after every upload batch (the page calls it once the dates are reconciled):
    the new entries and every older carry forward entry are matched against the bank statements and
    challans of all dates. Same work as Rerun all; it uses the reconcile limit so uploads are not
    held back by the Rerun all limit."""
    response.headers["Cache-Control"] = NO_STORE
    return service.rerun_all(db, user.actor, action="carry.auto_match")