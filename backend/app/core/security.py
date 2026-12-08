"""Password hashing (scrypt/PBKDF2, standard library), access tokens and token hashing."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt

from app.core.config import get_settings

# scrypt parameters: ~16 MB memory per hash, a fraction of a second. Stored in the hash string,
# so they can be raised later without breaking existing passwords.
_SCRYPT_N, _SCRYPT_R, _SCRYPT_P = 2 ** 14, 8, 1
_PBKDF2_ITERATIONS = 600_000


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    if hasattr(hashlib, "scrypt"):
        digest = hashlib.scrypt(password.encode(), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=32)
        return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${_b64(salt)}${_b64(digest)}"
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ITERATIONS, dklen=32)
    return f"pbkdf2_sha256${_PBKDF2_ITERATIONS}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, stored: str | None) -> bool:
    try:
        parts = (stored or "").split("$")
        scheme = parts[0]
        if scheme == "scrypt":
            _, n, r, p, salt, digest = parts
            if not hasattr(hashlib, "scrypt"):
                return False
            expected = _unb64(digest)
            actual = hashlib.scrypt(password.encode(), salt=_unb64(salt), n=int(n), r=int(r), p=int(p), dklen=len(expected))
        elif scheme == "pbkdf2_sha256":
            _, iterations, salt, digest = parts
            expected = _unb64(digest)
            actual = hashlib.pbkdf2_hmac("sha256", password.encode(), _unb64(salt), int(iterations), dklen=len(expected))
        else:
            return False
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


# A fixed hash used when the username does not exist, so a wrong username takes as long as a
# wrong password (no user enumeration by timing).
DUMMY_PASSWORD_HASH = hash_password(secrets.token_urlsafe(16))


def validate_password_strength(password: str) -> str | None:
    if len(password) < 10:
        return "The password must be at least 10 characters long."
    if password.lower() == password or password.upper() == password or not any(c.isdigit() for c in password):
        return "Use upper-case letters, lower-case letters and at least one digit."
    return None


def create_access_token(user_id: int, role: str, session_id: str, username: str) -> tuple[str, int]:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    expires_in = settings.access_token_minutes * 60
    payload = {
        "sub": str(user_id),
        "role": role,
        "sid": session_id,
        "name": username,
        "iat": now,
        "exp": now + timedelta(seconds=expires_in),
        "jti": uuid.uuid4().hex,
        "typ": "access",
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm), expires_in


def decode_access_token(token: str) -> dict[str, Any]:
    """Raises jwt.PyJWTError when the token is invalid or expired."""
    settings = get_settings()
    claims = jwt.decode(
        token, settings.jwt_secret, algorithms=[settings.jwt_algorithm],
        options={"require": ["exp", "iat", "sub", "sid"]},
    )
    if claims.get("typ") != "access":
        raise jwt.InvalidTokenError("Not an access token")
    return claims


def new_refresh_token() -> str:
    return secrets.token_urlsafe(48)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
