"""Remove the obsolete upload_dates.business_date column.

Revision ID: 0009_remove_legacy_business_date
Revises: 0008_upload_dates_metadata
"""
import sqlalchemy as sa
from alembic import op


revision = "0009_remove_legacy_business_date"
down_revision = "0008_upload_dates_metadata"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("upload_dates")}
    if "business_date" in columns:
        # The current ORM stores this value in report_date. Leaving the legacy
        # NOT NULL column in place makes ORM inserts fail because it is omitted.
        op.drop_column("upload_dates", "business_date")


def downgrade() -> None:
    # Do not recreate an obsolete required column that would break inserts.
    pass
