"""Application settings, read once from the environment (backend/.env)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parents[2]  # backend/
load_dotenv(BASE_DIR / ".env", override=True)


def _str(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _int(name: str, default: int, minimum: int | None = None) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError:
        value = default
    return max(minimum, value) if minimum is not None else value


def _bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _list(name: str) -> list[str]:
    return [item.strip().rstrip("/") for item in os.getenv(name, "").split(",") if item.strip()]


@dataclass(frozen=True)
class RateLimit:
    limit: int
    window_seconds: int


@dataclass(frozen=True)
class Settings:
    app_name: str = "Avensons Bank Reconciliation"
    environment: str = field(default_factory=lambda: _str("ENVIRONMENT", "production"))

    # Database
    database_url: str = field(default_factory=lambda: _str("DATABASE_URL"))
    db_pool_size: int = field(default_factory=lambda: _int("DB_POOL_SIZE", 5, 1))
    db_max_overflow: int = field(default_factory=lambda: _int("DB_MAX_OVERFLOW", 10, 0))
    db_pool_timeout: int = field(default_factory=lambda: _int("DB_POOL_TIMEOUT", 30, 1))
    db_pool_recycle: int = field(default_factory=lambda: _int("DB_POOL_RECYCLE", 1800, 60))
    auto_migrate: bool = field(default_factory=lambda: _bool("AUTO_MIGRATE", True))

    # Hosting / CORS
    public_host: str = field(default_factory=lambda: _str("PUBLIC_HOST", "115.240.211.197"))
    cors_origins_raw: list[str] = field(default_factory=lambda: _list("CORS_ORIGINS"))
    cors_origin_regex: str = field(default_factory=lambda: _str("CORS_ORIGIN_REGEX"))
    allowed_hosts: list[str] = field(default_factory=lambda: _list("ALLOWED_HOSTS"))

    # Uploads
    upload_dir_raw: str = field(default_factory=lambda: _str("UPLOAD_DIR", "uploads"))
    max_upload_mb: int = field(default_factory=lambda: _int("MAX_UPLOAD_MB", 50, 1))
    max_concurrent_uploads: int = field(default_factory=lambda: _int("MAX_CONCURRENT_UPLOADS", 4, 1))

    # Tokens and sessions
    jwt_secret: str = field(default_factory=lambda: _str("JWT_SECRET"))
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = field(default_factory=lambda: _int("ACCESS_TOKEN_MINUTES", 15, 1))
    refresh_token_days: int = field(default_factory=lambda: _int("REFRESH_TOKEN_DAYS", 30, 1))
    refresh_cookie_name: str = "brm_refresh"
    # The site is served over plain http today; set COOKIE_SECURE=true once it runs on https.
    cookie_secure: bool = field(default_factory=lambda: _bool("COOKIE_SECURE", False))
    bootstrap_admin_username: str = field(default_factory=lambda: _str("BOOTSTRAP_ADMIN_USERNAME"))
    bootstrap_admin_password: str = field(default_factory=lambda: _str("BOOTSTRAP_ADMIN_PASSWORD"))
    bootstrap_manager_username: str = field(default_factory=lambda: _str("BOOTSTRAP_MANAGER_USERNAME"))
    bootstrap_salesperson_username: str = field(default_factory=lambda: _str("BOOTSTRAP_SALESPERSON_USERNAME"))
    bootstrap_role_password: str = field(default_factory=lambda: _str("BOOTSTRAP_ROLE_PASSWORD"))

    # Cache / rate limiting (Redis is shared by all workers; without it each worker keeps its own)
    redis_url: str = field(default_factory=lambda: _str("REDIS_URL"))
    cache_ttl_seconds: int = field(default_factory=lambda: _int("CACHE_TTL_SECONDS", 300, 0))
    rate_limit_enabled: bool = field(default_factory=lambda: _bool("RATE_LIMIT_ENABLED", True))

    @property
    def upload_dir(self) -> Path:
        path = Path(self.upload_dir_raw)
        return path if path.is_absolute() else BASE_DIR / path

    @property
    def cors_origins(self) -> list[str]:
        if self.cors_origins_raw:
            return self.cors_origins_raw
        host = self.public_host
        return [
            f"http://{host}", f"http://{host}:80", f"https://{host}",
            f"http://{host}:8080", f"http://{host}:5173", f"http://{host}:4173",
            "http://127.0.0.1:5174",
            "http://localhost:5173", "http://127.0.0.1:5173",
            "http://localhost:4173", "http://127.0.0.1:4173",
        ]

    @property
    def rate_limits(self) -> dict[str, RateLimit]:
        return {
            "login_ip_user": RateLimit(_int("RATE_LOGIN_PER_MINUTE", 5, 1), 60),
            "login_ip": RateLimit(_int("RATE_LOGIN_PER_HOUR", 20, 1), 3600),
            # Token buckets: `limit` requests may arrive at once (a burst), then they refill evenly over
            # the window. A page opening fires many reads together, so the read bucket is generous;
            # the expensive endpoints keep tight limits.
            "refresh": RateLimit(_int("RATE_REFRESH_PER_MINUTE", 60, 1), 60),
            "upload": RateLimit(_int("RATE_UPLOAD_PER_MINUTE", 60, 1), 60),
            "reconcile": RateLimit(_int("RATE_RECONCILE_PER_MINUTE", 120, 1), 60),
            "rerun_all": RateLimit(_int("RATE_RERUN_ALL_PER_MINUTE", 2, 1), 60),
            "read": RateLimit(_int("RATE_READ_PER_MINUTE", 600, 1), 60),
            "admin": RateLimit(_int("RATE_ADMIN_PER_MINUTE", 60, 1), 60),
            "delete_upload": RateLimit(_int("RATE_DELETE_UPLOAD_PER_MINUTE", 120, 1), 60),
        }


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    if not settings.database_url:
        raise RuntimeError("DATABASE_URL missing in backend/.env")
    if len(settings.jwt_secret) < 32:
        raise RuntimeError("JWT_SECRET missing or shorter than 32 characters in backend/.env")
    return settings
