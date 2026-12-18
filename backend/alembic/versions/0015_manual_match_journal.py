"""manual_matches: journal entries. A reviewer edits a mismatched book entry in the match bar and
saves it as a new entry (like reversing a journal): the original stays, marked reversed with a note,
and the new entry is matched to the bank line.

Revision ID: 0015_manual_match_journal
Revises: 0014_manual_matches
"""
import sqlalchemy as sa
from alembic import op

revision = "0015_manual_match_journal"
down_revision = "0014_manual_matches"
branch_labels = None
depends_on = None

COLUMNS = (
    ("kind", lambda: sa.Column("kind", sa.String(10), nullable=False, server_default="match")),
    ("new_date", lambda: sa.Column("new_date", sa.Date(), nullable=True)),
    ("new_party", lambda: sa.Column("new_party", sa.String(255), nullable=True)),
    ("new_ref", lambda: sa.Column("new_ref", sa.String(255), nullable=True)),
    ("new_amount", lambda: sa.Column("new_amount", sa.Numeric(18, 2), nullable=True)),
)


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("manual_matches")}
    for name, column in COLUMNS:
        if name not in have:
            op.add_column("manual_matches", column())


def downgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("manual_matches")}
    for name, _ in reversed(COLUMNS):
        if name in have:
            op.drop_column("manual_matches", name)
