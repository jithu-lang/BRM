"""Saved reconciliation reports (one per business date) and which uploads each was built from."""
from datetime import datetime, timezone

from sqlalchemy import JSON, Column, Date, DateTime, Index, Integer, String

from app.core.database import Base


class ReconciliationReport(Base):
    __tablename__ = "reconciliation_reports"

    id = Column(Integer, primary_key=True, index=True)
    report_date = Column(Date, nullable=False, unique=True, index=True)
    upload_ids = Column(JSON, nullable=False, default=dict)
    payload = Column(JSON, nullable=False)
    reconciled_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    reconciled_by = Column(Integer, nullable=True)  # users.id
    # {"matched": n, "total": n} documents (Upload page history); null = not computed yet.
    matched_counts = Column(JSON, nullable=True)


class ReportUpload(Base):
    """report_date <-> upload_id link, so "reports built from this upload" is one indexed lookup."""
    __tablename__ = "report_uploads"
    __table_args__ = (Index("ix_report_uploads_upload_id", "upload_id"),)

    report_date = Column(Date, primary_key=True)
    upload_id = Column(String(100), primary_key=True)
    role = Column(String(50), nullable=False)