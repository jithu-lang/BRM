"""Rename the starter roles to the requested business roles.

Revision ID: 0007_rbac_named_roles
Revises: 0006_tmb_hdfc_tables
"""
from alembic import op

revision = "0007_rbac_named_roles"
down_revision = "0006_tmb_hdfc_tables"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE users SET role = 'manager' WHERE role = 'accountant'")
    op.execute("UPDATE users SET role = 'salesperson' WHERE role = 'viewer'")
    op.execute("UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'role_migration' WHERE revoked_at IS NULL")


def downgrade() -> None:
    op.execute("UPDATE users SET role = 'accountant' WHERE role = 'manager'")
    op.execute("UPDATE users SET role = 'viewer' WHERE role = 'salesperson'")
