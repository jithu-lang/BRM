"""Repair upload_dates tables created by older releases without an id column.

Revision ID: 0007_upload_dates_primary_key
Revises: 0006_tmb_hdfc_tables
"""
import sqlalchemy as sa
from alembic import op


revision = "0007_upload_dates_primary_key"
down_revision = "0006_tmb_hdfc_tables"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("upload_dates")}
    if "id" not in columns:
        # Existing installations used upload_id/report_date as the row identity.
        # Keep all rows and assign each one a generated ORM-compatible primary key.
        op.execute("ALTER TABLE upload_dates ADD COLUMN id SERIAL")

    if not inspector.get_pk_constraint("upload_dates").get("constrained_columns"):
        op.create_primary_key("pk_upload_dates", "upload_dates", ["id"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("upload_dates")}
    if "id" in columns:
        pk_name = inspector.get_pk_constraint("upload_dates").get("name")
        if pk_name:
            op.drop_constraint(pk_name, "upload_dates", type_="primary")
        op.drop_column("upload_dates", "id")
