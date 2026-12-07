"""Request context: request id, timing header, and an audit row for every state-changing request."""
from __future__ import annotations

import logging
import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from app.core.logging import request_id_var

logger = logging.getLogger("brm.request")

MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
NOT_AUDITED = {"/api/auth/refresh"}  # routine token renewal every few minutes; business events cover the rest


class RequestContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        incoming = request.headers.get("x-request-id", "")
        request_id = incoming if 8 <= len(incoming) <= 64 and incoming.replace("-", "").isalnum() else uuid.uuid4().hex
        request.state.request_id = request_id
        token = request_id_var.set(request_id)
        started = time.perf_counter()
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
            response.headers["X-Request-ID"] = request_id
            response.headers["X-Response-Time-ms"] = f"{(time.perf_counter() - started) * 1000:.0f}"
            return response
        finally:
            duration_ms = int((time.perf_counter() - started) * 1000)
            if request.method in MUTATING_METHODS and request.url.path.startswith("/api/") \
                    and request.url.path not in NOT_AUDITED:
                try:
                    from app.modules.audit.service import record_request

                    record_request(request, status_code, duration_ms)
                except Exception:  # auditing must never turn a good response into an error
                    logger.exception("Could not write the request audit row")
            logger.info("%s %s -> %s (%d ms)", request.method, request.url.path, status_code, duration_ms)
            request_id_var.reset(token)
