"""Compatibility marker for databases stamped by the configured-locations branch.

Revision ID: 0013_configured_locations
Revises: 0012_merge_tally_counts

The deployed database records this revision, but the original migration file was
missing from this checkout. Keep this revision as a no-op so Alembic can load the
existing version state without attempting to recreate an already-applied schema.
"""

revision = "0013_configured_locations"
down_revision = "0012_merge_tally_counts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
