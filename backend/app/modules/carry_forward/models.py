"""Carry forward entries matched by "Rerun all" against evidence of any date."""
from datetime import datetime, timezone

from sqlalchemy import JSON, Column, Date, DateTime, Index, Integer, String, Text, UniqueConstraint

from app.core.database import Base


class CarryForwardMatch(Base):
    """target: "collection" (collection_rows.id) or "cigarette" (cigarette_receipt_rows.id).
    source: "bank_statement" or "challan". evidence_key identifies the evidence row independent of
    which upload copy it came from, so a re-uploaded duplicate statement is never used twice."""
    __tablename__ = "carry_forward_matches"
    __table_args__ = (
        UniqueConstraint("target", "row_id", name="uq_carry_forward_target_row"),
        Index("ix_cf_matches_evidence_key", "evidence_key"),
    )

    id = Column(Integer, primary_key=True, index=True)
    target = Column(String(20), nullable=False)
    row_id = Column(Integer, nullable=False, index=True)
    row_upload_id = Column(String(100), nullable=True, index=True)
    report_date = Column(Date, nullable=True, index=True)
    source = Column(String(30), nullable=False)
    evidence_row_id = Column(Integer, nullable=True)
    evidence_upload_id = Column(String(100), nullable=True, index=True)
    evidence_key = Column(Text, nullable=True)
    evidence_date = Column(Date, nullable=True)
    info = Column(JSON, nullable=False, default=dict)
    matched_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    matched_by = Column(Integer, nullable=True)  # users.id
