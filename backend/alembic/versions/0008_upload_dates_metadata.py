"""Ensure upload_dates has the columns expected by the ORM.

Revision ID: 0008_upload_dates_metadata
Revises: 0007_upload_dates_primary_key
"""
import sqlalchemy as sa
from alembic import op


revision = "0008_upload_dates_metadata"
down_revision = "0007_upload_dates_primary_key"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("upload_dates")}

    if "report_date" not in columns:
        op.add_column("upload_dates", sa.Column("report_date", sa.Date(), nullable=True))
        op.execute("""
            UPDATE upload_dates AS ud
               SET report_date = uf.report_date
              FROM uploaded_files AS uf
             WHERE uf.upload_id = ud.upload_id
               AND ud.report_date IS NULL
        """)
        # Orphaned links have no usable date and cannot be queried by the app.
        op.execute("DELETE FROM upload_dates WHERE report_date IS NULL")
        op.alter_column("upload_dates", "report_date", nullable=False)

    if "role" not in columns:
        op.add_column("upload_dates", sa.Column("role", sa.String(length=50), nullable=True))
        op.execute("""
            UPDATE upload_dates AS ud
               SET role = uf.role
              FROM uploaded_files AS uf
             WHERE uf.upload_id = ud.upload_id
               AND ud.role IS NULL
        """)
        op.execute("DELETE FROM upload_dates WHERE role IS NULL")
        op.alter_column("upload_dates", "role", nullable=False)

    inspector = sa.inspect(bind)
    unique_constraints = {constraint.get("name") for constraint in inspector.get_unique_constraints("upload_dates")}
    if "uq_upload_dates_upload_date" not in unique_constraints:
        op.create_unique_constraint("uq_upload_dates_upload_date", "upload_dates", ["upload_id", "report_date"])


def downgrade() -> None:
    # The migration repairs installations whose original table shape varies.
    # Keeping these compatible columns on downgrade avoids dropping data that
    # may have existed before this migration on another installation.
    pass
