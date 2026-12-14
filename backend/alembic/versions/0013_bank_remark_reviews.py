"""bank_remark_reviews: manual reviews of bank lines with repeated Remarks (Same Remarks module),
each with a unique review id.

Revision ID: 0013_bank_remark_reviews
Revises: 0012_merge_tally_counts
"""
import sqlalchemy as sa
from alembic import op

revision = "0013_bank_remark_reviews"
down_revision = "0012_merge_tally_counts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "bank_remark_reviews" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "bank_remark_reviews",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("review_uid", sa.String(40), nullable=False),
        sa.Column("bank_role", sa.String(40), nullable=False),
        sa.Column("bank_row_id", sa.Integer(), nullable=False),
        sa.Column("upload_id", sa.String(64), nullable=True),
        sa.Column("line_date", sa.Date(), nullable=True),
        sa.Column("remarks", sa.Text(), nullable=True),
        sa.Column("amount", sa.Numeric(18, 2), nullable=True),
        sa.Column("mapped_type", sa.String(20), nullable=False),
        sa.Column("mapped_ref", sa.String(255), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("reviewed_by", sa.Integer(), nullable=True),
        sa.Column("reviewed_by_name", sa.String(150), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("bank_role", "bank_row_id", name="uq_bank_remark_review_line"),
    )
    op.create_index("ix_bank_remark_reviews_review_uid", "bank_remark_reviews", ["review_uid"], unique=True)
    op.create_index("ix_bank_remark_reviews_line_date", "bank_remark_reviews", ["line_date"])


def downgrade() -> None:
    op.drop_index("ix_bank_remark_reviews_line_date", table_name="bank_remark_reviews")
    op.drop_index("ix_bank_remark_reviews_review_uid", table_name="bank_remark_reviews")
    op.drop_table("bank_remark_reviews")
