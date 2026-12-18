"""Persist configurable tracker locations.

Revision ID: 0015_configured_locations
Revises: 0014_merge_locations_remarks
"""
import sqlalchemy as sa
from alembic import op

revision = "0015_configured_locations"
down_revision = "0014_merge_locations_remarks"
branch_labels = None
depends_on = None

DEFAULTS = (("Coimbatore", "1UE"), ("Irugur", "3LF"), ("Mettupalayam", "1P6"), ("Sulur", "38I"), ("Tirupur", "1UF"))


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if "configured_locations" not in inspector.get_table_names():
        op.create_table(
            "configured_locations",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("name", sa.String(length=100), nullable=False, unique=True),
            sa.Column("code", sa.String(length=3), nullable=False, unique=True),
        )
        op.create_index("ix_configured_locations_name", "configured_locations", ["name"], unique=False)
        op.create_index("ix_configured_locations_code", "configured_locations", ["code"], unique=False)
    bind = op.get_bind()
    existing = {row[0].casefold() for row in bind.execute(sa.text("SELECT name FROM configured_locations"))}
    existing_codes = {row[0].upper() for row in bind.execute(sa.text("SELECT code FROM configured_locations"))}
    for name, code in DEFAULTS:
        if name.casefold() not in existing and code not in existing_codes:
            bind.execute(sa.text("INSERT INTO configured_locations (name, code) VALUES (:name, :code)"),
                         {"name": name, "code": code})
            existing.add(name.casefold())
            existing_codes.add(code)


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if "configured_locations" not in inspector.get_table_names():
        return
    indexes = {item["name"] for item in inspector.get_indexes("configured_locations")}
    if "ix_configured_locations_code" in indexes:
        op.drop_index("ix_configured_locations_code", table_name="configured_locations")
    if "ix_configured_locations_name" in indexes:
        op.drop_index("ix_configured_locations_name", table_name="configured_locations")
    op.drop_table("configured_locations")
