"""Add cached matched / total document counts to saved reports.

Revision ID: 0011_report_matched_counts
Revises: 0010_merge_rbac_and_upload_dates
"""
import sqlalchemy as sa
from alembic import op

revision = "0011_report_matched_counts"
down_revision = "0010_merge_rbac_and_upload_dates"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("reconciliation_reports")}
    if "matched_counts" not in columns:
        op.add_column("reconciliation_reports", sa.Column("matched_counts", sa.JSON(), nullable=True))


def downgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("reconciliation_reports")}
    if "matched_counts" in columns:
        op.drop_column("reconciliation_reports", "matched_counts")
