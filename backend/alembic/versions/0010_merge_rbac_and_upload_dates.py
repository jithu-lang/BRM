"""Join the RBAC and upload-date migration branches.

Revision ID: 0010_merge_rbac_and_upload_dates
Revises: 0007_rbac_named_roles, 0009_remove_legacy_business_date
"""

revision = "0010_merge_rbac_and_upload_dates"
down_revision = ("0007_rbac_named_roles", "0009_remove_legacy_business_date")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
