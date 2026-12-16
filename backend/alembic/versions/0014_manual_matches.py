"""manual_matches: book entries matched to bank statement lines by hand (compare review), each with a
unique match id.

Revision ID: 0014_manual_matches
Revises: 0013_bank_remark_reviews
"""
import sqlalchemy as sa
from alembic import op

revision = "0014_manual_matches"
down_revision = "0013_bank_remark_reviews"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "manual_matches" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "manual_matches",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("match_uid", sa.String(40), nullable=False),
        sa.Column("book_source", sa.String(20), nullable=False),
        sa.Column("book_key", sa.String(160), nullable=False),
        sa.Column("book_date", sa.Date(), nullable=True),
        sa.Column("book_party", sa.String(255), nullable=True),
        sa.Column("book_ref", sa.String(255), nullable=True),
        sa.Column("book_amount", sa.Numeric(18, 2), nullable=True),
        sa.Column("bank_source", sa.String(20), nullable=False),
        sa.Column("bank_row_id", sa.Integer(), nullable=False),
        sa.Column("bank_date", sa.Date(), nullable=True),
        sa.Column("bank_remarks", sa.Text(), nullable=True),
        sa.Column("bank_chq_no", sa.String(100), nullable=True),
        sa.Column("bank_amount", sa.Numeric(18, 2), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("matched_by", sa.Integer(), nullable=True),
        sa.Column("matched_by_name", sa.String(150), nullable=True),
        sa.Column("matched_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_manual_matches_match_uid", "manual_matches", ["match_uid"], unique=True)
    op.create_index("ix_manual_matches_book_key", "manual_matches", ["book_key"], unique=True)
    op.create_index("ix_manual_matches_book_date", "manual_matches", ["book_date"])
    op.create_index("ix_manual_matches_bank_date", "manual_matches", ["bank_date"])
    op.create_index("ix_manual_matches_bank_row_id", "manual_matches", ["bank_row_id"])


def downgrade() -> None:
    for name in ("bank_row_id", "bank_date", "book_date", "book_key", "match_uid"):
        op.drop_index(f"ix_manual_matches_{name}", table_name="manual_matches")
    op.drop_table("manual_matches")
