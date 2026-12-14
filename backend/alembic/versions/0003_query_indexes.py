"""Indexes for the queries the application runs.

On PostgreSQL they are built CONCURRENTLY (outside a transaction) so the live tables are not locked
while large tables are indexed. IF NOT EXISTS makes the migration safe to re-run.

Revision ID: 0003_query_indexes
Revises: 0002_auth_audit_links
Create Date: 2026-12-05
"""
import sqlalchemy as sa
from alembic import op

revision = "0003_query_indexes"
down_revision = "0002_auth_audit_links"
branch_labels = None
depends_on = None

# (index name, table, columns)
INDEXES = [
    # imported rows: one upload's rows in id order, and one business date of an upload
    ("ix_bank_rows_upload_id_id", "bank_statement_rows", "upload_id, id"),
    ("ix_bank_rows_upload_day", "bank_statement_rows", "upload_id, statement_day"),
    ("ix_collection_rows_upload_id_id", "collection_rows", "upload_id, id"),
    ("ix_collection_rows_upload_date", "collection_rows", "upload_id, collection_date"),
    ("ix_collection_rows_cheque_no", "collection_rows", "cheque_no"),
    ("ix_challan_rows_upload_id_id", "challan_rows", "upload_id, id"),
    ("ix_challan_rows_upload_date", "challan_rows", "upload_id, cheque_date"),
    ("ix_challan_rows_cheque_no", "challan_rows", "cheque_no"),
    ("ix_cig_rows_upload_id_id", "cigarette_receipt_rows", "upload_id, id"),
    ("ix_cig_rows_upload_date", "cigarette_receipt_rows", "upload_id, vr_date"),
    ("ix_cig_rows_ins_no", "cigarette_receipt_rows", "ins_no"),
    # newest upload per document type
    ("ix_uploaded_files_role_uploaded", "uploaded_files", "role, uploaded_at, id"),
    # the indexes older releases created at start-up
    ("ix_bank_statement_rows_statement_day", "bank_statement_rows", "statement_day"),
    ("ix_uploaded_files_role", "uploaded_files", "role"),
    ("ix_uploaded_files_report_date", "uploaded_files", "report_date"),
    ("ix_reconciliation_reports_report_date", "reconciliation_reports", "report_date"),
]


def upgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())
    # 0005 renamed these tables. 0003 runs before 0005 on legacy databases,
    # but fresh databases already have the current names from the baseline.
    table_names = {
        "collection_rows": "food_collection_rows" if "food_collection_rows" in existing else "collection_rows",
        "cigarette_receipt_rows": "receipt_rows" if "receipt_rows" in existing else "cigarette_receipt_rows",
    }
    concurrent = "CONCURRENTLY " if bind.dialect.name == "postgresql" else ""
    if concurrent:
        with op.get_context().autocommit_block():
            for name, table, columns in INDEXES:
                table = table_names.get(table, table)
                op.execute(f"CREATE INDEX {concurrent}IF NOT EXISTS {name} ON {table} ({columns})")
    else:
        for name, table, columns in INDEXES:
            table = table_names.get(table, table)
            op.execute(f"CREATE INDEX IF NOT EXISTS {name} ON {table} ({columns})")


def downgrade() -> None:
    for name, _, _ in INDEXES[:12]:
        op.execute(f"DROP INDEX IF EXISTS {name}")
