"""TMB / HDFC Statement of Account (receipts) and TMB / HDFC bank statement tables.

Revision ID: 0006_tmb_hdfc_tables
Revises: 0005_food_receipt_tables
"""
from alembic import op

from app.core.database import Base
from app.models import *  # noqa: F401,F403  (registers the new tables on Base.metadata)

revision = "0006_tmb_hdfc_tables"
down_revision = "0005_food_receipt_tables"
branch_labels = None
depends_on = None

NEW_TABLES = ["tmb_receipt_rows", "hdfc_receipt_rows", "tmb_bank_statement_rows", "hdfc_bank_statement_rows"]


def upgrade() -> None:
    bind = op.get_bind()
    for name in NEW_TABLES:  # creates each table with its indexes; skipped if it already exists
        Base.metadata.tables[name].create(bind=bind, checkfirst=True)


def downgrade() -> None:
    for name in reversed(NEW_TABLES):
        op.execute(f"DROP TABLE IF EXISTS {name}")
