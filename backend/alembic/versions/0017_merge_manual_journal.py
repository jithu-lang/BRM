"""Merge manual-match journal and configured-location histories.

Revision ID: 0017_merge_manual_journal
Revises: 0016_merge_locations_manual, 0015_manual_match_journal
"""

revision = "0017_merge_manual_journal"
down_revision = ("0016_merge_locations_manual", "0015_manual_match_journal")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
