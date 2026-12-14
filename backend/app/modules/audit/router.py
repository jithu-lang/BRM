"""/api/audit-logs  (admin only)."""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Query

from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.audit import service
from app.modules.auth.dependencies import admin_only

router = APIRouter(prefix="/api/audit-logs", tags=["Audit"],
                   dependencies=[Depends(admin_only), Depends(rate_limit("read"))])


@router.get("")
def list_audit_logs(
    user_id: Optional[int] = None,
    username: Optional[str] = None,
    action: Optional[str] = Query(None, description="Prefix, e.g. 'carry.' or 'upload.create'"),
    status: Optional[str] = Query(None, pattern="^(success|failure)$"),
    entity_type: Optional[str] = None,
    entity_id: Optional[str] = None,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    include_requests: bool = False,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    db=Depends(get_db),
):
    return service.search(db, user_id=user_id, username=username, action=action, status=status,
                          entity_type=entity_type, entity_id=entity_id, date_from=date_from, date_to=date_to,
                          include_requests=include_requests, page=page, page_size=page_size)


@router.get("/actions")
def list_actions(db=Depends(get_db)):
    return {"actions": service.actions(db)}
