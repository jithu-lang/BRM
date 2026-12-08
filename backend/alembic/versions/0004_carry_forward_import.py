"""Compatibility revision for databases that recorded the temporary 0004 revision.

Revision ID: 0004_carry_forward_import
Revises: 0003_query_indexes
Create Date: 2026-12-08

The legacy ``carry_forward_import`` table is owned by the legacy import process. Version1
does not create, alter, or delete it.
"""
revision = "0004_carry_forward_import"
down_revision = "0003_query_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    # Preserve the compatibility revision and any legacy table data.
    pass
