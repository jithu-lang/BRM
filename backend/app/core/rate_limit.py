"""Fixed-window rate limiting. Redis when REDIS_URL is set (shared by all workers), otherwise memory.

Use as a route dependency:  dependencies=[Depends(rate_limit("upload"))]
The key is the signed-in user (set by get_current_user) or, for anonymous calls, the client IP.
Exceeding a limit returns 429 with a Retry-After header.
"""
from __future__ import annotations

import logging
import threading
import time

from fastapi import HTTPException, Request

from app.core.config import get_settings

logger = logging.getLogger("brm.rate_limit")


class MemoryCounter:
    def __init__(self) -> None:
        self._windows: dict[str, tuple[int, float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str, window: int) -> tuple[int, int]:
        now = time.monotonic()
        with self._lock:
            count, reset_at = self._windows.get(key, (0, now + window))
            if reset_at <= now:
                count, reset_at = 0, now + window
            count += 1
            self._windows[key] = (count, reset_at)
            if len(self._windows) > 20000:
                for k in [k for k, (_, r) in self._windows.items() if r <= now]:
                    self._windows.pop(k, None)
            return count, max(1, int(reset_at - now))

    def reset(self, key: str) -> None:
        with self._lock:
            self._windows.pop(key, None)


class RedisCounter:
    def __init__(self, url: str) -> None:
        import redis

        self._redis = redis.Redis.from_url(url, socket_timeout=2, socket_connect_timeout=2)
        self._redis.ping()

    def hit(self, key: str, window: int) -> tuple[int, int]:
        name = f"brm:rl:{key}"
        pipe = self._redis.pipeline()
        pipe.incr(name)
        pipe.expire(name, window, nx=True)
        pipe.ttl(name)
        count, _, ttl = pipe.execute()
        return int(count), max(1, int(ttl if ttl and ttl > 0 else window))

    def reset(self, key: str) -> None:
        self._redis.delete(f"brm:rl:{key}")


def _build_counter():
    url = get_settings().redis_url
    if url:
        try:
            return RedisCounter(url)
        except Exception:
            logger.warning("REDIS_URL is set but Redis is unreachable; rate limits are per worker", exc_info=True)
    return MemoryCounter()


counter = _build_counter()


def client_ip(request: Request) -> str:
    # Uvicorn runs with proxy_headers=True, so request.client is the real client behind the proxy.
    return request.client.host if request.client else "unknown"


def check_limit(bucket: str, key: str) -> None:
    """Count one hit for (bucket, key); raise 429 when the bucket's limit is exceeded."""
    settings = get_settings()
    if not settings.rate_limit_enabled:
        return
    rule = settings.rate_limits[bucket]
    try:
        count, retry_after = counter.hit(f"{bucket}:{key}", rule.window_seconds)
    except Exception:  # a broken limiter store must not take the API down
        logger.warning("Rate limiter unavailable", exc_info=True)
        return
    if count > rule.limit:
        raise HTTPException(
            status_code=429,
            detail=f"Too many requests. Try again in {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )


def reset_limit(bucket: str, key: str) -> None:
    try:
        counter.reset(f"{bucket}:{key}")
    except Exception:
        logger.warning("Rate limiter reset failed", exc_info=True)


def rate_limit(bucket: str):
    """Route dependency. List it after the auth dependency so the limit is per user."""
    def dependency(request: Request) -> None:
        user = getattr(request.state, "user", None)
        key = f"user:{user.id}" if user else f"ip:{client_ip(request)}"
        check_limit(bucket, key)
    return dependency
