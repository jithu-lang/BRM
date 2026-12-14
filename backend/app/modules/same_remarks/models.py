from datetime import datetime, timezone

from sqlalchemy import Column, Date, DateTime, Integer, Numeric, String, Text, UniqueConstraint

from app.core.database import Base


class BankRemarkReview(Base):
    """A manual review of one bank statement line from the Same Remarks module: what it was mapped
    to (a collection number, a BRT / receipt, or something else) and the unique id given to it."""

    __tablename__ = "bank_remark_reviews"
    __table_args__ = (UniqueConstraint("bank_role", "bank_row_id", name="uq_bank_remark_review_line"),)

    id = Column(Integer, primary_key=True)
    review_uid = Column(String(40), nullable=False, unique=True, index=True)
    bank_role = Column(String(40), nullable=False)      # tmb_bank_statement / hdfc_bank_statement / bank_statement
    bank_row_id = Column(Integer, nullable=False)
    upload_id = Column(String(64), nullable=True)
    line_date = Column(Date, nullable=True, index=True)
    remarks = Column(Text, nullable=True)
    amount = Column(Numeric(18, 2), nullable=True)
    mapped_type = Column(String(20), nullable=False)     # collection / receipt / other
    mapped_ref = Column(String(255), nullable=False)     # collection number, BRT / voucher no, or free text
    note = Column(Text, nullable=True)
    reviewed_by = Column(Integer, nullable=True)
    reviewed_by_name = Column(String(150), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
    updated_at = Column(DateTime(timezone=True), nullable=True)
