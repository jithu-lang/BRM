"""Sign-in, refresh-token rotation, sign-out and user management."""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import func

from app.core import security
from app.core.cache import AUTH_TAG, cache, get_or_set_value
from app.core.config import get_settings
from app.modules.audit import service as audit
from app.modules.audit.service import Actor
from app.modules.auth.models import ROLES, User, UserSession

logger = logging.getLogger("brm.auth")
REUSE_GRACE_SECONDS = 60  # a just-rotated refresh token is still accepted this long (parallel tabs)


@dataclass(frozen=True)
class CurrentUser:
    id: int
    username: str
    role: str
    session_id: str

    @property
    def actor(self) -> Actor:
        return Actor(user_id=self.id, username=self.username, role=self.role, session_id=self.session_id)


@dataclass
class IssuedTokens:
    access_token: str
    expires_in: int
    refresh_token: str
    user: User
    session_id: str


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def find_user(db, username: str) -> User | None:
    return db.query(User).filter(func.lower(User.username) == username.strip().lower()).first()


def _issue(db, user: User, session: UserSession) -> IssuedTokens:
    refresh = security.new_refresh_token()
    session.previous_token_hash = session.refresh_token_hash if session.refresh_token_hash else None
    session.refresh_token_hash = security.hash_token(refresh)
    session.last_used_at = _now()
    session.expires_at = _now() + timedelta(days=get_settings().refresh_token_days)  # sliding expiry
    access, expires_in = security.create_access_token(user.id, user.role, session.id, user.username)
    return IssuedTokens(access, expires_in, refresh, user, session.id)


def login(db, username: str, password: str, role: str, ip: str | None, user_agent: str | None) -> IssuedTokens:
    user = find_user(db, username)
    ok = security.verify_password(password, user.password_hash if user else security.DUMMY_PASSWORD_HASH)
    if not user or not ok or not user.is_active or user.role != role:
        audit.record(db, Actor(user_id=user.id if user else None, username=username.strip()[:80]),
                     "auth.login_failed", status="failure", entity_type="user",
                     entity_id=str(user.id) if user else None,
                     meta={"reason": "inactive" if user and ok else "bad_credentials"}, ip=ip, user_agent=user_agent)
        db.commit()
        raise HTTPException(status_code=401, detail="Incorrect username or password.")
    session = UserSession(id=str(uuid.uuid4()), user_id=user.id, refresh_token_hash="",
                          expires_at=_now(), ip=ip, user_agent=(user_agent or "")[:400] or None)
    db.add(session)
    tokens = _issue(db, user, session)
    session.previous_token_hash = None
    user.last_login_at = _now()
    audit.record(db, Actor(user.id, user.username, user.role, session.id), "auth.login",
                 entity_type="user", entity_id=str(user.id), ip=ip, user_agent=user_agent)
    db.commit()
    return tokens


def refresh(db, refresh_token: str | None, ip: str | None, user_agent: str | None) -> IssuedTokens:
    if not refresh_token:
        raise HTTPException(status_code=401, detail="Not signed in.")
    token_hash = security.hash_token(refresh_token)
    session = db.query(UserSession).filter(UserSession.refresh_token_hash == token_hash).first()
    if session is None:
        reused = db.query(UserSession).filter(UserSession.previous_token_hash == token_hash).first()
        if reused is not None and reused.revoked_at is None and \
                _now() - _aware(reused.last_used_at) < timedelta(seconds=REUSE_GRACE_SECONDS):
            # Two tabs renewed at the same moment: the slower one sent the token just rotated out.
            # Renew again for the same session instead of treating it as a copied token.
            user = db.get(User, reused.user_id)
            if user and user.is_active:
                tokens = _issue(db, user, reused)
                db.commit()
                return tokens
        if reused is not None:
            # A token that was already rotated came back: it was copied. End every session of the user.
            revoked = revoke_all(db, reused.user_id, reason="refresh_reuse")
            audit.record(db, Actor(user_id=reused.user_id, session_id=reused.id), "auth.refresh_reuse_detected",
                         status="failure", entity_type="user", entity_id=str(reused.user_id),
                         meta={"sessions_revoked": revoked}, ip=ip, user_agent=user_agent)
            db.commit()
        raise HTTPException(status_code=401, detail="Your session has ended. Sign in again.")
    user = db.get(User, session.user_id)
    if session.revoked_at is not None or _aware(session.expires_at) < _now() or not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Your session has ended. Sign in again.")
    tokens = _issue(db, user, session)
    if ip:
        session.ip = ip
    db.commit()
    return tokens


def logout(db, refresh_token: str | None, actor: Actor | None, ip: str | None, user_agent: str | None) -> None:
    session = None
    if refresh_token:
        session = db.query(UserSession).filter(UserSession.refresh_token_hash == security.hash_token(refresh_token)).first()
    if session is None and actor and actor.session_id:
        session = db.get(UserSession, actor.session_id)
    if session is not None and session.revoked_at is None:
        session.revoked_at, session.revoked_reason = _now(), "logout"
        cache.delete(f"session:{session.id}")
        audit.record(db, actor or Actor(user_id=session.user_id, session_id=session.id), "auth.logout",
                     entity_type="session", entity_id=session.id, ip=ip, user_agent=user_agent)
        db.commit()


def revoke_all(db, user_id: int, reason: str, except_session: str | None = None) -> int:
    query = db.query(UserSession).filter(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
    if except_session:
        query = query.filter(UserSession.id != except_session)
    sessions = query.all()
    for session in sessions:
        session.revoked_at, session.revoked_reason = _now(), reason
        cache.delete(f"session:{session.id}")
    return len(sessions)


def session_active(db, session_id: str) -> bool:
    """Checked on every request; cached for 30 s (revoking also clears the cache entry)."""
    def load() -> bool:
        session = db.get(UserSession, session_id)
        return bool(session and session.revoked_at is None and _aware(session.expires_at) > _now())
    return bool(get_or_set_value(f"session:{session_id}", 30, load, [AUTH_TAG]))


def list_sessions(db, user_id: int) -> list[UserSession]:
    return (
        db.query(UserSession)
        .filter(UserSession.user_id == user_id, UserSession.revoked_at.is_(None), UserSession.expires_at > _now())
        .order_by(UserSession.last_used_at.desc())
        .all()
    )


def revoke_session(db, user: CurrentUser, session_id: str) -> None:
    session = db.get(UserSession, session_id)
    if session is None or (session.user_id != user.id and user.role != "admin"):
        raise HTTPException(status_code=404, detail="Session not found.")
    if session.revoked_at is None:
        session.revoked_at, session.revoked_reason = _now(), "revoked"
        cache.delete(f"session:{session.id}")
        audit.record(db, user.actor, "session.revoke", entity_type="session", entity_id=session.id,
                     meta={"owner_user_id": session.user_id})
        db.commit()


# ---------------------------------------------------------------------------
# Users
# ---------------------------------------------------------------------------
def _check_password(password: str) -> None:
    problem = security.validate_password_strength(password)
    if problem:
        raise HTTPException(status_code=400, detail=problem)


def create_user(db, actor: Actor | None, username: str, password: str, role: str = "salesperson",
                full_name: str | None = None) -> User:
    if role not in ROLES:
        raise HTTPException(status_code=400, detail="Unknown role.")
    if find_user(db, username):
        raise HTTPException(status_code=409, detail="That username is already taken.")
    _check_password(password)
    user = User(username=username.strip(), full_name=(full_name or "").strip() or None,
                password_hash=security.hash_password(password), role=role, is_active=True,
                password_changed_at=_now())
    db.add(user)
    db.flush()
    audit.record(db, actor, "user.create", entity_type="user", entity_id=str(user.id),
                 after={"username": user.username, "role": role, "full_name": user.full_name})
    db.commit()
    return user


def update_user(db, actor: CurrentUser, user_id: int, changes: dict) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    if user.id == actor.id and (changes.get("role") not in (None, user.role) or changes.get("is_active") is False):
        raise HTTPException(status_code=400, detail="You cannot change your own role or deactivate yourself.")
    loses_admin = user.role == "admin" and (
        (changes.get("role") not in (None, "admin")) or changes.get("is_active") is False
    )
    if loses_admin:
        other_admins = db.query(User).filter(User.role == "admin", User.is_active.is_(True), User.id != user.id).count()
        if not other_admins:
            raise HTTPException(status_code=400, detail="At least one active admin must remain.")
    before = {"role": user.role, "is_active": user.is_active, "full_name": user.full_name}
    if changes.get("full_name") is not None:
        user.full_name = changes["full_name"].strip() or None
    if changes.get("role"):
        user.role = changes["role"]
    if changes.get("is_active") is not None:
        user.is_active = changes["is_active"]
    password_reset = bool(changes.get("password"))
    if password_reset:
        _check_password(changes["password"])
        user.password_hash = security.hash_password(changes["password"])
        user.password_changed_at = _now()
    if password_reset or changes.get("is_active") is False or (changes.get("role") and changes["role"] != before["role"]):
        revoke_all(db, user.id, reason="account_changed")  # new role / password takes effect at once
    after = {"role": user.role, "is_active": user.is_active, "full_name": user.full_name}
    audit.record(db, actor.actor, "user.update", entity_type="user", entity_id=str(user.id),
                 before=before, after=after, meta={"password_reset": password_reset})
    db.commit()
    return user


def change_own_password(db, actor: CurrentUser, current_password: str, new_password: str) -> None:
    user = db.get(User, actor.id)
    if user is None or not security.verify_password(current_password, user.password_hash):
        raise HTTPException(status_code=400, detail="The current password is not correct.")
    _check_password(new_password)
    user.password_hash = security.hash_password(new_password)
    user.password_changed_at = _now()
    revoke_all(db, user.id, reason="password_changed", except_session=actor.session_id)
    audit.record(db, actor.actor, "user.password_change", entity_type="user", entity_id=str(user.id))
    db.commit()


def bootstrap_admin(db) -> None:
    """Create configured starter accounts if their usernames are not already present."""
    settings = get_settings()
    if db.query(User.id).first() is None and settings.bootstrap_admin_username and settings.bootstrap_admin_password:
        create_user(db, Actor(username="system"), settings.bootstrap_admin_username,
                    settings.bootstrap_admin_password, role="admin", full_name="Administrator")
        logger.info("Created the first admin user '%s'", settings.bootstrap_admin_username)
    elif db.query(User.id).first() is None:
        logger.warning("No users exist yet. Set BOOTSTRAP_ADMIN_USERNAME and BOOTSTRAP_ADMIN_PASSWORD in .env, "
                       "or run: python -m scripts.create_admin")
    if not settings.bootstrap_role_password:
        return
    configured = (
        (settings.bootstrap_manager_username, "manager", "Manager"),
        (settings.bootstrap_salesperson_username, "salesperson", "Salesperson"),
    )
    for username, role, full_name in configured:
        if username and find_user(db, username) is None:
            create_user(db, Actor(username="system"), username, settings.bootstrap_role_password,
                        role=role, full_name=full_name)
            logger.info("Created the starter %s account '%s'", role, username)


def cleanup_sessions(db) -> int:
    """Delete sessions that expired or were revoked more than 30 days ago."""
    cutoff = _now() - timedelta(days=30)
    count = db.query(UserSession).filter(
        (UserSession.expires_at < cutoff) | (UserSession.revoked_at < cutoff)
    ).delete(synchronize_session=False)
    db.commit()
    return count
