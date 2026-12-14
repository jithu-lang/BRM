"""Users, sessions, audit logs, carry forward matches, upload dates and report links.

Revision ID: 0002_auth_audit_links
Revises: 0001_baseline
Create Date: 2026-12-05
"""
import sqlalchemy as sa
from alembic import op

from app.core.database import Base
from app.models import *  # noqa: F401,F403

revision = "0002_auth_audit_links"
down_revision = "0001_baseline"
branch_labels = None
depends_on = None

NEW_TABLES = ["users", "user_sessions", "audit_logs", "carry_forward_matches", "upload_dates", "report_uploads"]


def _ensure_columns(bind, table: str, columns: dict[str, str]) -> None:
    existing = {c["name"] for c in sa.inspect(bind).get_columns(table)}
    for name, sql_type in columns.items():
        if name not in existing:
            op.execute(f"ALTER TABLE {table} ADD COLUMN {name} {sql_type}")


def upgrade() -> None:
    bind = op.get_bind()
    for name in NEW_TABLES:  # checkfirst: carry_forward_matches may exist from the earlier release
        Base.metadata.tables[name].create(bind=bind, checkfirst=True)
    _ensure_columns(bind, "uploaded_files", {"uploaded_by": "INTEGER"})
    _ensure_columns(bind, "reconciliation_reports", {"reconciled_by": "INTEGER"})
    _ensure_columns(bind, "carry_forward_matches", {"matched_by": "INTEGER"})


def downgrade() -> None:
    for name in reversed(NEW_TABLES):
        op.execute(f"DROP TABLE IF EXISTS {name}")
    op.execute("ALTER TABLE uploaded_files DROP COLUMN IF EXISTS uploaded_by")
    op.execute("ALTER TABLE reconciliation_reports DROP COLUMN IF EXISTS reconciled_by")
