"""Rename collection source tables to their new module names.

Revision ID: 0005_food_receipt_tables
Revises: 0004_carry_forward_import
"""
import sqlalchemy as sa
from alembic import op


revision = "0005_food_receipt_tables"
down_revision = "0004_carry_forward_import"
branch_labels = None
depends_on = None


def upgrade() -> None:
    names = set(sa.inspect(op.get_bind()).get_table_names())
    if "collection_rows" in names and "food_collection_rows" not in names:
        op.rename_table("collection_rows", "food_collection_rows")
    if "cigarette_receipt_rows" in names and "receipt_rows" not in names:
        op.rename_table("cigarette_receipt_rows", "receipt_rows")


def downgrade() -> None:
    names = set(sa.inspect(op.get_bind()).get_table_names())
    if "receipt_rows" in names and "cigarette_receipt_rows" not in names:
        op.rename_table("receipt_rows", "cigarette_receipt_rows")
    if "food_collection_rows" in names and "collection_rows" not in names:
        op.rename_table("food_collection_rows", "collection_rows")
