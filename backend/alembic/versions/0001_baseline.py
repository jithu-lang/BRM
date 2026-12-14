"""Baseline: the schema of the current application (idempotent).

On a fresh database this creates the original tables. On the existing database it only adds what
older versions added at start-up (the old _ensure_columns / legacy report columns), so it is safe to
run against the database you already have: no `alembic stamp` is needed.

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-05
"""
import sqlalchemy as sa
from alembic import op

from app.core.database import Base
from app.models import *  # noqa: F401,F403

revision = "0001_baseline"
down_revision = None
branch_labels = None
depends_on = None

LEGACY_TABLES = [
    "uploaded_files", "uploaded_sheets", "sheet_columns",
    "bank_statement_rows", "collection_rows", "challan_rows", "cigarette_receipt_rows",
    "reconciliation_reports",
]

# These tables were renamed in 0005. On a fresh database, create the current
# model table names directly; on an older database, leave the legacy table for
# 0005 to rename so its existing rows are preserved.
CURRENT_TABLE_NAMES = {
    "collection_rows": "food_collection_rows",
    "cigarette_receipt_rows": "receipt_rows",
}


def _columns(bind, table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(bind).get_columns(table)}


def _ensure_columns(bind, table: str, columns: dict[str, str]) -> None:
    existing = _columns(bind, table)
    for name, sql_type in columns.items():
        if name not in existing:
            op.execute(f"ALTER TABLE {table} ADD COLUMN {name} {sql_type}")


def upgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())
    for legacy_name in LEGACY_TABLES:
        table_name = CURRENT_TABLE_NAMES.get(legacy_name, legacy_name)
        if legacy_name not in existing and table_name not in existing:
            table = Base.metadata.tables.get(table_name)
            if table is None:
                raise RuntimeError(f"Model metadata does not define required table {table_name!r}.")
            table.create(bind=bind, checkfirst=True)

    # Columns that older releases added at start-up.
    _ensure_columns(bind, "reconciliation_reports", {
        "report_date": "DATE", "payload": "JSON", "reconciled_at": "TIMESTAMP WITH TIME ZONE",
    })
    columns = _columns(bind, "reconciliation_reports")
    assignments = []
    if "reconciliation_date" in columns:
        assignments.append("report_date = COALESCE(report_date, reconciliation_date)")
    if "report_json" in columns:
        assignments.append("payload = COALESCE(payload, report_json)")
    if "generated_at" in columns:
        assignments.append("reconciled_at = COALESCE(reconciled_at, generated_at)")
    if assignments:
        op.execute("UPDATE reconciliation_reports SET " + ", ".join(assignments))
    for legacy in ("reconciliation_date", "report_json", "generated_at"):
        if legacy in columns:
            op.execute(f"ALTER TABLE reconciliation_reports ALTER COLUMN {legacy} DROP NOT NULL")

    _ensure_columns(bind, "bank_statement_rows", {
        "statement_date": "TIMESTAMP", "value_date": "TIMESTAMP", "chq_no": "VARCHAR(255)",
        "remarks": "TEXT", "py_no": "VARCHAR(255)", "particulars": "TEXT",
        "debit": "NUMERIC(18, 2)", "credit": "NUMERIC(18, 2)", "balance": "NUMERIC(18, 2)",
        "extra_column": "TEXT", "raw_json": "JSON", "statement_day": "DATE",
    })
    op.execute(
        "UPDATE bank_statement_rows SET statement_day = CAST(COALESCE(statement_date, value_date) AS DATE) "
        "WHERE statement_day IS NULL"
    )
    _ensure_columns(bind, "uploaded_files", {"role": "VARCHAR(50)", "report_date": "DATE"})
    if "reconciliation_date" in _columns(bind, "uploaded_files"):
        op.execute("ALTER TABLE uploaded_files ALTER COLUMN reconciliation_date DROP NOT NULL")


def downgrade() -> None:
    raise NotImplementedError("The baseline cannot be downgraded.")
