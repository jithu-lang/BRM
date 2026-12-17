"""Merge configured locations and manual matches.

Revision ID: 0016_merge_locations_manual
Revises: 0015_configured_locations, 0014_manual_matches
"""

revision = "0016_merge_locations_manual"
down_revision = ("0015_configured_locations", "0014_manual_matches")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
