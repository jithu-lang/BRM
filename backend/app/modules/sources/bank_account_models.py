"""TMB and HDFC account documents: one row per spreadsheet row of each upload.

* Statement of Account (receipts booked to the bank account in the accounts software):
  tmb_receipt_rows, hdfc_receipt_rows
* Bank statement (same header format as the existing Bank Statement):
  tmb_bank_statement_rows, hdfc_bank_statement_rows

Every row keeps raw_json (header -> value) so the screens can show the sheet exactly as uploaded.
Matching against these tables is not defined yet.
"""
from sqlalchemy import JSON, Column, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text
from sqlalchemy.orm import declared_attr

from app.core.database import Base


class _UploadColumns:
    id = Column(Integer, primary_key=True, index=True)
    sheet_name = Column(String(255), nullable=False)
    row_number = Column(Integer, nullable=False)
    raw_json = Column(JSON, nullable=True)  # every column of the sheet as uploaded

    @declared_attr
    def upload_id(cls):
        return Column(String(100), ForeignKey("uploaded_files.upload_id"), nullable=False, index=True)


class _StatementOfAccountColumns(_UploadColumns):
    """Header: Account, OUName, Voucher Date, Voucher Number, Type, Ref.No, Ref.Dt, Remarks,
    Particulars, Opening, Debit, Credit, Closing, Allocation, Allocation Type, InstrumentNumber,
    InstrumentDate."""
    account = Column(String(255), nullable=True)
    ou_name = Column(String(255), nullable=True)
    voucher_date = Column(DateTime, nullable=True)
    voucher_number = Column(String(255), nullable=True)
    voucher_type = Column(String(255), nullable=True)
    ref_no = Column(String(255), nullable=True)
    ref_date = Column(DateTime, nullable=True)
    remarks = Column(Text, nullable=True)
    particulars = Column(Text, nullable=True)
    opening = Column(Numeric(18, 2), nullable=True)
    debit = Column(Numeric(18, 2), nullable=True)
    credit = Column(Numeric(18, 2), nullable=True)
    closing = Column(Numeric(18, 2), nullable=True)
    allocation = Column(String(255), nullable=True)
    allocation_type = Column(String(255), nullable=True)
    instrument_number = Column(String(255), nullable=True)
    instrument_date = Column(DateTime, nullable=True)


class _BankStatementColumns(_UploadColumns):
    """Same columns as bank_statement_rows."""
    statement_date = Column(DateTime, nullable=True)
    value_date = Column(DateTime, nullable=True)
    chq_no = Column(String(255), nullable=True)
    remarks = Column(Text, nullable=True)
    py_no = Column(String(255), nullable=True)
    particulars = Column(Text, nullable=True)
    debit = Column(Numeric(18, 2), nullable=True)
    credit = Column(Numeric(18, 2), nullable=True)
    balance = Column(Numeric(18, 2), nullable=True)
    extra_column = Column(Text, nullable=True)
    statement_day = Column(Date, nullable=True, index=True)  # the day this row is shown under


class TmbReceiptRow(_StatementOfAccountColumns, Base):
    __tablename__ = "tmb_receipt_rows"
    __table_args__ = (
        Index("ix_tmb_receipt_rows_upload_id_id", "upload_id", "id"),
        Index("ix_tmb_receipt_rows_upload_date", "upload_id", "voucher_date"),
        Index("ix_tmb_receipt_rows_instrument", "instrument_number"),
    )


class HdfcReceiptRow(_StatementOfAccountColumns, Base):
    __tablename__ = "hdfc_receipt_rows"
    __table_args__ = (
        Index("ix_hdfc_receipt_rows_upload_id_id", "upload_id", "id"),
        Index("ix_hdfc_receipt_rows_upload_date", "upload_id", "voucher_date"),
        Index("ix_hdfc_receipt_rows_instrument", "instrument_number"),
    )


class TmbBankStatementRow(_BankStatementColumns, Base):
    __tablename__ = "tmb_bank_statement_rows"
    __table_args__ = (
        Index("ix_tmb_bank_rows_upload_id_id", "upload_id", "id"),
        Index("ix_tmb_bank_rows_upload_day", "upload_id", "statement_day"),
    )


class HdfcBankStatementRow(_BankStatementColumns, Base):
    __tablename__ = "hdfc_bank_statement_rows"
    __table_args__ = (
        Index("ix_hdfc_bank_rows_upload_id_id", "upload_id", "id"),
        Index("ix_hdfc_bank_rows_upload_day", "upload_id", "statement_day"),
    )