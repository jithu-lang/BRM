"""Imported document tables: one row per spreadsheet row of each upload.

Column names must match ROLE_HEADERS in app/modules/uploads/parsing/roles.py.
Indexes follow the queries in sources/repository.py (upload + business date, ordered by id) and the
matching lookups (cheque / instrument numbers).
"""
from sqlalchemy import JSON, Column, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text

from app.core.database import Base


def _upload_fk():
    return Column(String(100), ForeignKey("uploaded_files.upload_id"), nullable=False, index=True)


def _str(length=255):
    return Column(String(length), nullable=True)


def _text():
    return Column(Text, nullable=True)


def _num():
    return Column(Numeric(18, 2), nullable=True)


def _dt():
    return Column(DateTime, nullable=True)


class BankStatementRow(Base):
    __tablename__ = "bank_statement_rows"
    __table_args__ = (
        Index("ix_bank_rows_upload_id_id", "upload_id", "id"),
        Index("ix_bank_rows_upload_day", "upload_id", "statement_day"),
    )

    id = Column(Integer, primary_key=True, index=True)
    upload_id = _upload_fk()
    sheet_name = Column(String(255), nullable=False)
    row_number = Column(Integer, nullable=False)
    statement_date = _dt()
    value_date = _dt()
    chq_no = _str()
    remarks = _text()
    py_no = _str()
    particulars = _text()
    debit = _num()
    credit = _num()
    balance = _num()
    extra_column = _text()
    # Every column of the uploaded sheet exactly as it appeared (header -> value).
    raw_json = Column(JSON, nullable=True)
    statement_day = Column(Date, nullable=True, index=True)  # the day this row is shown under


class FoodCollectionRow(Base):
    __tablename__ = "food_collection_rows"
    __table_args__ = (
        Index("ix_collection_rows_upload_id_id", "upload_id", "id"),
        Index("ix_collection_rows_upload_date", "upload_id", "collection_date"),
        Index("ix_collection_rows_cheque_no", "cheque_no"),
    )

    id = Column(Integer, primary_key=True, index=True)
    upload_id = _upload_fk()
    sheet_name = Column(String(255), nullable=False)
    row_number = Column(Integer, nullable=False)
    collection_date = _dt()
    collection_number = _str()
    collection_source = _str()
    collection_salesman_user = _str()
    customer_code = _str()
    customer_name = _str(500)
    beat = _str()
    salesman_code = _str()
    salesman_name = _str()
    salesman_type = _str()
    doc_date = _dt()
    doc_type = _str()
    doc_number = _str()
    manual_series_no = _str()
    payment_mode = _str()
    cash_invoice = _str()
    doc_amount = _num()
    discount_amount = _num()
    collected_amount = _num()
    collection_mode = _str()
    retail_finance_provider = _str()
    utr_number = _str()
    total_collection_in_collection_no = _num()
    status = _str()
    cheque_no = _str()
    cheque_date = _dt()
    bank = _str()
    branch = _str()
    deposited_bank = _str()
    bank_transfer_no = _str()
    transfer_type = _str()
    transfer_amount = _num()
    transfer_date = _dt()
    transfer_bank = _str()
    transfer_remarks = _text()
    collection_creation_date = _dt()


# Keep the existing Python import name for matching and carry-forward integrations.
CollectionRow = FoodCollectionRow


class ChallanRow(Base):
    __tablename__ = "challan_rows"
    __table_args__ = (
        Index("ix_challan_rows_upload_id_id", "upload_id", "id"),
        Index("ix_challan_rows_upload_date", "upload_id", "cheque_date"),
        Index("ix_challan_rows_cheque_no", "cheque_no"),
    )

    id = Column(Integer, primary_key=True, index=True)
    upload_id = _upload_fk()
    sheet_name = Column(String(255), nullable=False)
    row_number = Column(Integer, nullable=False)
    serial_no = _str()
    cheque_no = _str()
    cheque_date = _dt()
    bank = _str()
    cheque_amount = _num()


class ReceiptRow(Base):
    __tablename__ = "receipt_rows"
    __table_args__ = (
        Index("ix_cig_rows_upload_id_id", "upload_id", "id"),
        Index("ix_cig_rows_upload_date", "upload_id", "vr_date"),
        Index("ix_cig_rows_ins_no", "ins_no"),
    )

    id = Column(Integer, primary_key=True, index=True)
    upload_id = _upload_fk()
    sheet_name = Column(String(255), nullable=False)
    row_number = Column(Integer, nullable=False)
    vr_no = _str()
    vr_date = _dt()
    voucher_type = _str()
    ref_no = _str()
    ref_date = _dt()
    code = _str()
    name = _str(500)
    debit = _num()
    credit = _num()
    vr_narration = _text()
    detail_narration = _text()
    ins_no = _str()
    ins_date = _dt()
    ins_amount = _num()


# Keep the existing Python import name for matching and carry-forward integrations.
CigaretteReceiptRow = ReceiptRow
