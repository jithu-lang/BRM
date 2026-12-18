from datetime import datetime, timezone

from sqlalchemy import Column, Date, DateTime, Integer, Numeric, String, Text

from app.core.database import Base


class ManualMatch(Base):
    """A book entry matched to a bank statement line by hand (Bank Statement ⇄ Mismatched review),
    with its unique match id (MM-yymmdd-XXXXXX). One book entry has at most one manual match; one bank
    line can settle several book entries (e.g. one deposit for a group of collections)."""

    __tablename__ = "manual_matches"

    id = Column(Integer, primary_key=True)
    match_uid = Column(String(40), nullable=False, unique=True, index=True)
    # Book side: food collection row / receipt register entry / TMB or HDFC Statement of Account row / Tally voucher
    book_source = Column(String(20), nullable=False)
    book_key = Column(String(160), nullable=False, unique=True, index=True)
    book_date = Column(Date, nullable=True, index=True)
    book_party = Column(String(255), nullable=True)
    book_ref = Column(String(255), nullable=True)
    book_amount = Column(Numeric(18, 2), nullable=True)
    # Bank side: bank_statement / tmb / hdfc and the statement row id
    bank_source = Column(String(20), nullable=False)
    bank_row_id = Column(Integer, nullable=False, index=True)
    bank_date = Column(Date, nullable=True, index=True)
    bank_remarks = Column(Text, nullable=True)
    bank_chq_no = Column(String(100), nullable=True)
    bank_amount = Column(Numeric(18, 2), nullable=True)
    # kind "journal": the reviewer corrected the entry in the match bar and saved it as a new entry
    # (like reversing a journal). The original stays, marked reversed with the note; the new entry
    # (new_*) is the one matched to the bank line.
    kind = Column(String(10), nullable=False, default="match", server_default="match")
    new_date = Column(Date, nullable=True)
    new_party = Column(String(255), nullable=True)
    new_ref = Column(String(255), nullable=True)
    new_amount = Column(Numeric(18, 2), nullable=True)
    note = Column(Text, nullable=True)
    matched_by = Column(Integer, nullable=True)
    matched_by_name = Column(String(150), nullable=True)
    matched_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))
