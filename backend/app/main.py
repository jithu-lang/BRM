"""Application factory: settings, logging, middleware, routers. No business logic here.

Run:  uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers
  or  python -m app.main
"""
from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import get_settings
from app.core.database import SessionLocal, check_database_connection, run_migrations
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging
from app.core.middleware import RequestContextMiddleware
from app.modules.audit.router import router as audit_router
from app.modules.auth.router import router as auth_router
from app.modules.auth.service import bootstrap_admin, cleanup_sessions
from app.modules.bank_accounts.router import router as bank_accounts_router
from app.modules.same_remarks.router import router as same_remarks_router
from app.modules.manual_matches.router import router as manual_matches_router
from app.modules.carry_forward.router import router as carry_forward_router
from app.modules.reports.router import router as reports_router
from app.modules.reports.service import backfill_report_uploads
from app.modules.uploads.router import router as uploads_router
from app.modules.tally.router import router as tally_router
from app.modules.uploads.service import backfill_upload_metadata

configure_logging(os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger("brm")
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting %s", settings.app_name)
    check_database_connection()
    if settings.auto_migrate:
        run_migrations()
    db = SessionLocal()
    try:
        backfill_upload_metadata(db)   # data saved by older versions
        backfill_report_uploads(db)
        bootstrap_admin(db)
        cleanup_sessions(db)
    finally:
        db.close()
    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    logger.info("CORS allowed origins: %s", ", ".join(settings.cors_origins))
    yield
    logger.info("Shutting down %s", settings.app_name)


def create_app() -> FastAPI:
    app = FastAPI(title=settings.app_name, lifespan=lifespan)
    register_exception_handlers(app)

    app.add_middleware(RequestContextMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=settings.cors_origin_regex or None,
        allow_credentials="*" not in settings.cors_origins,  # the refresh cookie needs credentials
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["Content-Disposition", "ETag", "Retry-After", "X-Request-ID", "X-Cache"],
        max_age=600,
    )
    if settings.allowed_hosts:
        from starlette.middleware.trustedhost import TrustedHostMiddleware

        app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts)

    @app.get("/api/health", tags=["Health"])
    def health():
        return {"status": "API is running"}

    @app.get("/api/health/database", tags=["Health"])
    def database_health():
        try:
            check_database_connection()
            return {"status": "healthy", "database": "connected"}
        except Exception as exc:
            logger.exception("Database health check failed")
            raise HTTPException(status_code=503, detail="Database connection failed") from exc

    for router in (tally_router, auth_router, uploads_router, reports_router, carry_forward_router, audit_router,
                   bank_accounts_router, same_remarks_router, manual_matches_router):
        app.include_router(router)
    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8000")),
        proxy_headers=True,
        forwarded_allow_ips=os.getenv("FORWARDED_ALLOW_IPS", "*"),
        workers=max(1, int(os.getenv("WEB_WORKERS", "1"))),
    )