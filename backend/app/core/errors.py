"""One error format for the whole API: {"detail": "...", "request_id": "..."}.

The frontend reads `detail`, exactly as before; `request_id` lets an error be found in the logs.
"""
from __future__ import annotations

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

logger = logging.getLogger("brm.errors")


def _request_id(request: Request) -> str:
    return getattr(request.state, "request_id", "-")


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        detail = exc.detail
        if exc.status_code >= 500:
            detail = "The server could not complete the request. Contact support with the reference ID."
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": detail, "request_id": _request_id(request)},
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        logger.info("Request validation failed for %s %s (reference %s)",
                    request.method, request.url.path, _request_id(request))
        return JSONResponse(status_code=422, content={
            "detail": "Invalid request. Check the required fields and formats.",
            "request_id": _request_id(request),
        })

    @app.exception_handler(Exception)
    async def unhandled_error(request: Request, exc: Exception):
        logger.exception("Unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse(status_code=500, content={
            "detail": "Something went wrong on the server. Quote this reference to support.",
            "request_id": _request_id(request),
        })
