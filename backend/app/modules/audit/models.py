"""Append-only audit trail. Rows are inserted, never updated or deleted by the application."""
from datetime import datetime, timezone

from sqlalchemy import JSON, BigInteger, Column, Date, DateTime, Index, Integer, String

from app.core.database import Base


class AuditLog(Base):
    __tablename__ = "audit_logs"
    __table_args__ = (
        Index("ix_audit_logs_at", "at"),
        Index("ix_audit_logs_user_at", "user_id", "at"),
        Index("ix_audit_logs_action_at", "action", "at"),
        Index("ix_audit_logs_entity", "entity_type", "entity_id"),
        Index("ix_audit_logs_report_date", "report_date"),
    )

    id = Column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True)
    at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    user_id = Column(Integer, nullable=True)
    username = Column(String(80), nullable=True)
    role = Column(String(20), nullable=True)
    session_id = Column(String(36), nullable=True)
    action = Column(String(60), nullable=False)          # e.g. upload.create, carry.edit, http.request
    status = Column(String(20), nullable=False, default="success")  # success | failure
    entity_type = Column(String(40), nullable=True)
    entity_id = Column(String(100), nullable=True)
    report_date = Column(Date, nullable=True)
    before = Column(JSON, nullable=True)
    after = Column(JSON, nullable=True)
    meta = Column(JSON, nullable=True)
    ip = Column(String(64), nullable=True)
    user_agent = Column(String(400), nullable=True)
    request_id = Column(String(64), nullable=True)
