"""Writing and reading the audit trail.

record(...) adds a row to the caller's session, so a business change and its audit row are
committed in the same transaction. record_request(...) writes the per-request row from the
middleware in its own short session.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from fastapi.encoders import jsonable_encoder
from starlette.requests import Request

from app.core.database import SessionLocal
from app.core.logging import request_id_var
from app.modules.audit.models import AuditLog

logger = logging.getLogger("brm.audit")


@dataclass(frozen=True)
class Actor:
    user_id: Optional[int] = None
    username: Optional[str] = None
    role: Optional[str] = None
    session_id: Optional[str] = None


def _safe(value: Any) -> Any:
    return None if value is None else jsonable_encoder(value)


def record(db, actor: Actor | None, action: str, *, status: str = "success", entity_type: str | None = None,
           entity_id: Any = None, report_date: date | None = None, before: Any = None, after: Any = None,
           meta: Any = None, ip: str | None = None, user_agent: str | None = None) -> AuditLog:
    actor = actor or Actor()
    row = AuditLog(
        at=datetime.now(timezone.utc),
        user_id=actor.user_id, username=actor.username, role=actor.role, session_id=actor.session_id,
        action=action, status=status, entity_type=entity_type,
        entity_id=None if entity_id is None else str(entity_id)[:100],
        report_date=report_date, before=_safe(before), after=_safe(after), meta=_safe(meta),
        ip=ip, user_agent=(user_agent or "")[:400] or None, request_id=request_id_var.get(),
    )
    db.add(row)
    return row


def actor_from_request(request: Request) -> Actor:
    user = getattr(request.state, "user", None)
    if user is None:
        return Actor()
    return Actor(user_id=user.id, username=user.username, role=user.role, session_id=user.session_id)


def record_request(request: Request, status_code: int, duration_ms: int) -> None:
    """One row per state-changing request (method, path, status, time), including failed ones."""
    db = SessionLocal()
    try:
        record(
            db, actor_from_request(request), "http.request",
            status="success" if status_code < 400 else "failure",
            entity_type="endpoint", entity_id=f"{request.method} {request.url.path}",
            meta={"method": request.method, "path": request.url.path, "status_code": status_code,
                  "duration_ms": duration_ms, "query": str(request.url.query) or None},
            ip=request.client.host if request.client else None,
            user_agent=request.headers.get("user-agent"),
        )
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Could not write the request audit row")
    finally:
        db.close()


def search(db, *, user_id: int | None = None, username: str | None = None, action: str | None = None,
           status: str | None = None, entity_type: str | None = None, entity_id: str | None = None,
           date_from: date | None = None, date_to: date | None = None, include_requests: bool = False,
           page: int = 1, page_size: int = 50) -> dict:
    query = db.query(AuditLog)
    if user_id is not None:
        query = query.filter(AuditLog.user_id == user_id)
    if username:
        query = query.filter(AuditLog.username.ilike(f"%{username.strip()}%"))
    if action:
        query = query.filter(AuditLog.action.like(f"{action.strip()}%"))
    elif not include_requests:
        query = query.filter(AuditLog.action != "http.request")
    if status:
        query = query.filter(AuditLog.status == status)
    if entity_type:
        query = query.filter(AuditLog.entity_type == entity_type)
    if entity_id:
        query = query.filter(AuditLog.entity_id == entity_id)
    if date_from:
        query = query.filter(AuditLog.at >= datetime.combine(date_from, datetime.min.time(), tzinfo=timezone.utc))
    if date_to:
        query = query.filter(AuditLog.at < datetime.combine(date_to + timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc))
    total = query.count()
    rows = query.order_by(AuditLog.at.desc(), AuditLog.id.desc()).offset((page - 1) * page_size).limit(page_size).all()
    return {
        "total": total, "page": page, "page_size": page_size,
        "items": [
            {
                "id": r.id, "at": r.at, "user_id": r.user_id, "username": r.username, "role": r.role,
                "session_id": r.session_id, "action": r.action, "status": r.status,
                "entity_type": r.entity_type, "entity_id": r.entity_id, "report_date": r.report_date,
                "before": r.before, "after": r.after, "meta": r.meta, "ip": r.ip,
                "user_agent": r.user_agent, "request_id": r.request_id,
            }
            for r in rows
        ],
    }


def actions(db) -> list[str]:
    return [a for (a,) in db.query(AuditLog.action).distinct().order_by(AuditLog.action).all()]
