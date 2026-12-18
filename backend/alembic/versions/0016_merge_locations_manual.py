"""Merge configured locations and manual matches.

Revision ID: 0016_merge_locations_manual
Revises: 0015_configured_locations, 0015_manual_match_journal
"""

revision = "0016_merge_locations_manual"
down_revision = ("0015_configured_locations", "0015_manual_match_journal")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
