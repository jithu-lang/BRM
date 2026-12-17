"""Merge configured locations and bank remark review migration branches.

Revision ID: 0014_merge_locations_remarks
Revises: 0013_configured_locations, 0013_bank_remark_reviews
"""

revision = "0014_merge_locations_remarks"
down_revision = ("0013_configured_locations", "0013_bank_remark_reviews")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
