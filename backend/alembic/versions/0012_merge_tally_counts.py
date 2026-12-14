"""Join the Tally uploads and saved report counts migration branches.

Revision ID: 0012_merge_tally_counts
Revises: c701f331c739, 0011_report_matched_counts
"""

revision = "0012_merge_tally_counts"
down_revision = ("c701f331c739", "0011_report_matched_counts")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
