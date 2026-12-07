"""Engine, session factory, declarative Base and the request-scoped session dependency."""
from __future__ import annotations

import logging
from collections.abc import Iterator

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, declarative_base, sessionmaker

from app.core.config import BASE_DIR, get_settings

logger = logging.getLogger("brm.database")
settings = get_settings()

# Each Uvicorn worker owns its own pool (pool_size * workers connections in total).
engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    pool_timeout=settings.db_pool_timeout,
    pool_recycle=settings.db_pool_recycle,
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
Base = declarative_base()


def get_db() -> Iterator[Session]:
    """One session per request; rolled back on error, always closed."""
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def check_database_connection() -> bool:
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
    return True


MIGRATION_LOCK_ID = 726_455_901  # arbitrary constant: one migrator at a time across workers


def run_migrations() -> None:
    """alembic upgrade head, guarded by a PostgreSQL advisory lock so several workers starting
    together do not migrate at the same time."""
    from alembic import command
    from alembic.config import Config

    config = Config(str(BASE_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BASE_DIR / "alembic"))
    config.attributes["skip_logging"] = True  # keep the application's log format
    is_postgres = engine.dialect.name == "postgresql"
    with engine.connect() as lock_conn:
        if is_postgres:
            lock_conn.execute(text("SELECT pg_advisory_lock(:id)"), {"id": MIGRATION_LOCK_ID})
        try:
            command.upgrade(config, "head")
        finally:
            if is_postgres:
                lock_conn.execute(text("SELECT pg_advisory_unlock(:id)"), {"id": MIGRATION_LOCK_ID})
                lock_conn.commit()
