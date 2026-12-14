"""Users and their sign-in sessions (one row per signed-in browser)."""
from datetime import datetime, timezone

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Index, Integer, String, func

from app.core.database import Base

ROLES = ("salesperson", "manager", "admin")


def _now():
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)
    username = Column(String(80), nullable=False)
    full_name = Column(String(200), nullable=True)
    password_hash = Column(String(255), nullable=False)
    role = Column(String(20), nullable=False, default="salesperson")
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=_now)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=_now, onupdate=_now)
    last_login_at = Column(DateTime(timezone=True), nullable=True)
    password_changed_at = Column(DateTime(timezone=True), nullable=True)


# Usernames are unique regardless of case ("Admin" == "admin").
Index("uq_users_username_lower", func.lower(User.username), unique=True)


class UserSession(Base):
    """A refresh-token session. Only SHA-256 hashes of refresh tokens are stored.

    previous_token_hash keeps the token that was just rotated out: if it is presented again the
    token was copied, and every session of the user is revoked (refresh-token reuse detection)."""
    __tablename__ = "user_sessions"
    __table_args__ = (
        Index("ix_user_sessions_user_active", "user_id", "revoked_at"),
        Index("ix_user_sessions_expires", "expires_at"),
        Index("ix_user_sessions_previous_hash", "previous_token_hash"),
    )

    id = Column(String(36), primary_key=True)  # uuid4, also the "sid" claim of access tokens
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    refresh_token_hash = Column(String(64), nullable=False, unique=True)
    previous_token_hash = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=_now)
    last_used_at = Column(DateTime(timezone=True), nullable=False, default=_now)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    revoked_at = Column(DateTime(timezone=True), nullable=True)
    revoked_reason = Column(String(60), nullable=True)
    ip = Column(String(64), nullable=True)
    user_agent = Column(String(400), nullable=True)
