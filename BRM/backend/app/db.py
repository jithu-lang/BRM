import os
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import (
    Column, 
    Date, 
    DateTime, 
    ForeignKey, 
    Integer, 
    JSON, 
    Numeric, 
    String, 
    Text,
    create_engine, 
    func, 
    inspect, 
    text,
)
from sqlalchemy.orm import declarative_base, sessionmaker

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env", override=True)

DATABASE_URL = os.getenv("DATABASE_URL")

if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL missing in backend/.env")

# SQLAlchemy connection pooling. Tune these per deployment environment; when running
# multiple Uvicorn workers, each worker owns its own pool (pool_size * workers).
DB_POOL_SIZE = max(1, int(os.getenv("DB_POOL_SIZE", "5")))
DB_MAX_OVERFLOW = max(0, int(os.getenv("DB_MAX_OVERFLOW", "10")))
DB_POOL_TIMEOUT = max(1, int(os.getenv("DB_POOL_TIMEOUT", "30")))
DB_POOL_RECYCLE = max(60, int(os.getenv("DB_POOL_RECYCLE", "1800")))

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_size=DB_POOL_SIZE,
    max_overflow=DB_MAX_OVERFLOW,
    pool_timeout=DB_POOL_TIMEOUT,
    pool_recycle=DB_POOL_RECYCLE,
)

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)

Base = declarative_base()


class UploadedFile(Base):
    __tablename__ = "uploaded_files"

    id = Column(Integer, primary_key=True, index=True)
    upload_id = Column(String(100), unique=True, nullable=False, index=True)
    original_filename = Column(String(500), nullable=False)
    stored_filename = Column(String(500), nullable=False)
    file_type = Column(String(20), nullable=False)
    file_size = Column(Integer, nullable=False)
    uploaded_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    # Which of the four documents this is, and the business date it is stored under.
    role = Column(String(50), nullable=True, index=True)
    report_date = Column(Date, nullable=True, index=True)


class ReconciliationReport(Base):
    """Latest saved reconciliation report for a report date (one row per date)."""
    __tablename__ = "reconciliation_reports"

    id = Column(Integer, primary_key=True, index=True)
    report_date = Column(Date, nullable=False, unique=True, index=True)
    upload_ids = Column(JSON, nullable=False, default=dict)
    payload = Column(JSON, nullable=False)
    reconciled_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc))


class UploadedSheet(Base):
    __tablename__ = "uploaded_sheets"

    id = Column(Integer, primary_key=True, index=True)
    upload_id = Column(String(100), ForeignKey("uploaded_files.upload_id"), nullable=False, index=True)
    sheet_name = Column(String(255), nullable=False)
    sheet_index = Column(Integer, nullable=False)
    header_row = Column(Integer, nullable=True)
    columns_json = Column(JSON, nullable=False, default=list)


class SheetColumn(Base):
    __tablename__ = "sheet_columns"

    id = Column(Integer, primary_key=True, index=True)
    sheet_id = Column(Integer, ForeignKey("uploaded_sheets.id"), nullable=False, index=True)
    column_index = Column(Integer, nullable=False)
    column_name = Column(String(500), nullable=False)


# ---------------------------------------------------------------------------
# Role-specific row tables (one row per spreadsheet row of each upload).
# Column names must match ROLE_HEADERS in app/services/role_import.py.
# ---------------------------------------------------------------------------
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
    # Every column of the uploaded sheet exactly as it appeared (header -> value),
    # so the Bank Statement module can show the complete original sheet.
    raw_json = Column(JSON, nullable=True)
    value_date = _dt()
    statement_day = Column(Date, nullable=True, index=True)  # the day this row is shown under


class CollectionRow(Base):
    __tablename__ = "collection_rows"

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


class ChallanRow(Base):
    __tablename__ = "challan_rows"

    id = Column(Integer, primary_key=True, index=True)
    upload_id = _upload_fk()
    sheet_name = Column(String(255), nullable=False)
    row_number = Column(Integer, nullable=False)
    serial_no = _str()
    cheque_no = _str()
    cheque_date = _dt()
    bank = _str()
    cheque_amount = _num()


class CigaretteReceiptRow(Base):
    __tablename__ = "cigarette_receipt_rows"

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


def _ensure_columns(table: str, columns: dict[str, str]) -> None:
    """Additive migration: add any missing column (works on PostgreSQL and SQLite)."""
    with engine.begin() as conn:
        existing = {column["name"] for column in inspect(conn).get_columns(table)}
        for name, sql_type in columns.items():
            if name not in existing:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {sql_type}"))


def _backfill_upload_metadata() -> None:
    """Give uploads made before report dates existed a role and a date."""
    role_models = {
        "bank_statement": BankStatementRow,
        "collection_sheet": CollectionRow,
        "challan_statement": ChallanRow,
        "cig_receipt_sheet": CigaretteReceiptRow,
    }
    with SessionLocal() as session:
        pending = session.query(UploadedFile).filter(
            (UploadedFile.report_date.is_(None)) | (UploadedFile.role.is_(None))
        ).all()
        for upload in pending:
            if upload.role is None:
                upload.role = next(
                    (role for role, model in role_models.items()
                     if session.query(model.id).filter(model.upload_id == upload.upload_id).first()),
                    None,
                )
            if upload.report_date is None:
                day = None
                if upload.role == "bank_statement":
                    # Use the statement's own date, not the day it was uploaded.
                    day = session.query(func.min(BankStatementRow.statement_day)).filter(
                        BankStatementRow.upload_id == upload.upload_id
                    ).scalar()
                if day is None:
                    stamp = upload.uploaded_at or datetime.now(timezone.utc)
                    day = (stamp.astimezone() if stamp.tzinfo else stamp).date()
                upload.report_date = day
        if pending:
            session.commit()


def _migrate_reconciliation_reports() -> None:
    """Add the current report column names to databases created by older versions.

    Older releases stored these values as reconciliation_date, report_json and
    generated_at. SQLAlchemy's create_all() does not update an existing table.
    Keep the legacy columns and copy their data so saved reports remain intact.
    """
    _ensure_columns("reconciliation_reports", {
        "report_date": "DATE",
        "payload": "JSON",
        "reconciled_at": "TIMESTAMP WITH TIME ZONE",
    })
    columns = {column["name"] for column in inspect(engine).get_columns("reconciliation_reports")}
    assignments = []
    if "reconciliation_date" in columns:
        assignments.append("report_date = COALESCE(report_date, reconciliation_date)")
    if "report_json" in columns:
        assignments.append("payload = COALESCE(payload, report_json)")
    if "generated_at" in columns:
        assignments.append("reconciled_at = COALESCE(reconciled_at, generated_at)")
    if assignments:
        with engine.begin() as conn:
            conn.execute(text(
                "UPDATE reconciliation_reports SET " + ", ".join(assignments)
            ))
    with engine.begin() as conn:
        # New code writes the renamed columns. Old required columns must allow
        # NULL for newly saved reports after their existing data is copied.
        for legacy_column in ("reconciliation_date", "report_json", "generated_at"):
            if legacy_column in columns:
                conn.execute(text(
                    f"ALTER TABLE reconciliation_reports ALTER COLUMN {legacy_column} DROP NOT NULL"
                ))
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_reconciliation_reports_report_date "
            "ON reconciliation_reports (report_date)"
        ))


def create_tables():
    """Create tables and apply the small additive migrations older installations need."""
    Base.metadata.create_all(bind=engine)
    # create_all does not migrate existing tables.
    _migrate_reconciliation_reports()
    _ensure_columns("bank_statement_rows", {
        "statement_date": "TIMESTAMP",
        "value_date": "TIMESTAMP",
        "chq_no": "VARCHAR(255)",
        "remarks": "TEXT",
        "py_no": "VARCHAR(255)",
        "particulars": "TEXT",
        "debit": "NUMERIC(18, 2)",
        "credit": "NUMERIC(18, 2)",
        "balance": "NUMERIC(18, 2)",
        "extra_column": "TEXT",
        "raw_json": "JSON",
        "statement_day": "DATE",
    })
    _ensure_columns("uploaded_files", {"role": "VARCHAR(50)", "report_date": "DATE"})
    with engine.begin() as conn:
        conn.execute(text(
            "UPDATE bank_statement_rows "
            "SET statement_day = CAST(COALESCE(statement_date, value_date) AS DATE) "
            "WHERE statement_day IS NULL"
        ))
        conn.execute(text(
            "CREATE INDEX IF NOT EXISTS ix_bank_statement_rows_statement_day "
            "ON bank_statement_rows (statement_day)"
        ))
    uploaded_columns = {column["name"] for column in inspect(engine).get_columns("uploaded_files")}
    if "reconciliation_date" in uploaded_columns:
        with engine.begin() as conn:
            conn.execute(text(
                "ALTER TABLE uploaded_files ALTER COLUMN reconciliation_date DROP NOT NULL"
            ))
    with engine.begin() as conn:
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_uploaded_files_role ON uploaded_files (role)"))
        conn.execute(text("CREATE INDEX IF NOT EXISTS ix_uploaded_files_report_date ON uploaded_files (report_date)"))
    _backfill_upload_metadata()

def check_database_connection():
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
    return True