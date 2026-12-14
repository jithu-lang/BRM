"""Token-bucket rate limiting. Redis when REDIS_URL is set (shared by all workers), otherwise memory.

Use as a route dependency:  dependencies=[Depends(rate_limit("upload"))]
The key is the signed-in user (set by get_current_user) or, for anonymous calls, the client IP.

Each bucket holds `limit` tokens and refills at limit / window_seconds tokens per second, so a burst
of up to `limit` requests (a page opening and loading several panels) is accepted at once, and a
steady stream is held to the configured rate. The old fixed window rejected bursts that straddled
a window boundary and then blocked the user until the window reset; a bucket refills continuously,
so Retry-After is the time until one token is back (usually under a second for reads).

Exceeding a limit returns 429 with a Retry-After header (seconds); the frontend waits and retries.
"""
from __future__ import annotations

import logging
import math
import threading
import time

from fastapi import HTTPException, Request

from app.core.config import get_settings

logger = logging.getLogger("brm.rate_limit")


class MemoryCounter:
    """key -> (tokens, last refill time). Thread-safe; one per worker process."""

    def __init__(self) -> None:
        self._buckets: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def take(self, key: str, capacity: int, window: int) -> tuple[bool, float]:
        """Take one token. Returns (allowed, seconds until a token is available when refused)."""
        rate = capacity / window
        now = time.monotonic()
        with self._lock:
            tokens, last = self._buckets.get(key, (float(capacity), now))
            tokens = min(float(capacity), tokens + (now - last) * rate)
            allowed = tokens >= 1.0
            if allowed:
                tokens -= 1.0
            self._buckets[key] = (tokens, now)
            if len(self._buckets) > 20000:  # drop buckets that have refilled completely
                full = [k for k, (t, at) in self._buckets.items() if t + (now - at) * rate >= capacity]
                for k in full[:10000]:
                    self._buckets.pop(k, None)
            return allowed, 0.0 if allowed else (1.0 - tokens) / rate

    def reset(self, key: str) -> None:
        with self._lock:
            self._buckets.pop(key, None)


# Atomic token bucket in Redis: KEYS[1] = bucket, ARGV = capacity, rate per second, now (seconds).
_REDIS_BUCKET = """
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens = tonumber(state[1]) or capacity
local at = tonumber(state[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - at) * rate)
local allowed = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'at', now)
redis.call('EXPIRE', KEYS[1], math.ceil(capacity / rate) + 1)
return {allowed, tostring(tokens)}
"""


class RedisCounter:
    def __init__(self, url: str) -> None:
        import redis

        self._redis = redis.Redis.from_url(url, socket_timeout=2, socket_connect_timeout=2)
        self._redis.ping()
        self._script = self._redis.register_script(_REDIS_BUCKET)

    def take(self, key: str, capacity: int, window: int) -> tuple[bool, float]:
        rate = capacity / window
        allowed, tokens = self._script(keys=[f"brm:tb:{key}"], args=[capacity, rate, time.time()])
        tokens = float(tokens)
        return bool(int(allowed)), 0.0 if int(allowed) else (1.0 - tokens) / rate

    def reset(self, key: str) -> None:
        self._redis.delete(f"brm:tb:{key}")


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
    """Take one token from (bucket, key); raise 429 when the bucket is empty."""
    settings = get_settings()
    if not settings.rate_limit_enabled:
        return
    rule = settings.rate_limits[bucket]
    try:
        allowed, wait = counter.take(f"{bucket}:{key}", rule.limit, rule.window_seconds)
    except Exception:  # a broken limiter store must not take the API down
        logger.warning("Rate limiter unavailable", exc_info=True)
        return
    if not allowed:
        retry_after = max(1, math.ceil(wait))
        raise HTTPException(
            status_code=429,
            detail=f"Too many requests. Try again in {retry_after} second{'s' if retry_after != 1 else ''}.",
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