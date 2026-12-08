"""Rename collection source tables to their new module names.

Revision ID: 0005_food_collection_receipt_tables
Revises: 0004_carry_forward_import
"""
from alembic import op


revision = "0005_food_collection_receipt_tables"
down_revision = "0004_carry_forward_import"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.rename_table("collection_rows", "food_collection_rows")
    op.rename_table("cigarette_receipt_rows", "receipt_rows")


def downgrade() -> None:
    op.rename_table("receipt_rows", "cigarette_receipt_rows")
    op.rename_table("food_collection_rows", "collection_rows")
