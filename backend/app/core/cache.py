"""Response cache with tag invalidation. Redis when REDIS_URL is set, otherwise in-process memory.

Cached GET responses are stored as JSON bytes together with an ETag, so a browser that already has
the same response receives 304 Not Modified.

Invalidation is by tag: every report / upload response carries the tag "data", and every service
that changes stored data calls cache.invalidate("data") after its commit. Writes are rare and reads
frequent, so clearing all report data on a write is cheap and can never leave a stale page behind.
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
from collections.abc import Callable
from typing import Any

from fastapi import Request, Response
from fastapi.encoders import jsonable_encoder

from app.core.config import get_settings

logger = logging.getLogger("brm.cache")

DATA_TAG = "data"  # everything built from uploads / reports
AUTH_TAG = "auth"  # session-active checks


class MemoryCache:
    def __init__(self) -> None:
        self._items: dict[str, tuple[float, bytes]] = {}
        self._tags: dict[str, set[str]] = {}
        self._lock = threading.Lock()

    def get(self, key: str) -> bytes | None:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                return None
            if item[0] < time.monotonic():
                self._items.pop(key, None)
                return None
            return item[1]

    def set(self, key: str, value: bytes, ttl: int, tags: list[str]) -> None:
        with self._lock:
            if len(self._items) > 5000:  # crude bound: drop expired entries, then the oldest
                now = time.monotonic()
                for k in [k for k, (exp, _) in self._items.items() if exp < now] or list(self._items)[:1000]:
                    self._items.pop(k, None)
            self._items[key] = (time.monotonic() + ttl, value)
            for tag in tags:
                self._tags.setdefault(tag, set()).add(key)

    def delete(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)

    def invalidate(self, *tags: str) -> None:
        with self._lock:
            for tag in tags:
                for key in self._tags.pop(tag, set()):
                    self._items.pop(key, None)


class RedisCache:
    def __init__(self, url: str) -> None:
        import redis

        self._redis = redis.Redis.from_url(url, socket_timeout=2, socket_connect_timeout=2)
        self._prefix = "brm:cache:"

    def get(self, key: str) -> bytes | None:
        try:
            return self._redis.get(self._prefix + key)
        except Exception:  # the cache must never break a request
            logger.warning("Redis get failed", exc_info=True)
            return None

    def set(self, key: str, value: bytes, ttl: int, tags: list[str]) -> None:
        try:
            pipe = self._redis.pipeline()
            pipe.set(self._prefix + key, value, ex=ttl)
            for tag in tags:
                pipe.sadd(f"{self._prefix}tag:{tag}", self._prefix + key)
                pipe.expire(f"{self._prefix}tag:{tag}", max(ttl, 3600))
            pipe.execute()
        except Exception:
            logger.warning("Redis set failed", exc_info=True)

    def delete(self, key: str) -> None:
        try:
            self._redis.delete(self._prefix + key)
        except Exception:
            logger.warning("Redis delete failed", exc_info=True)

    def invalidate(self, *tags: str) -> None:
        try:
            for tag in tags:
                tag_key = f"{self._prefix}tag:{tag}"
                keys = self._redis.smembers(tag_key)
                if keys:
                    self._redis.delete(*keys)
                self._redis.delete(tag_key)
        except Exception:
            logger.warning("Redis invalidate failed", exc_info=True)


def _build_backend():
    url = get_settings().redis_url
    if url:
        try:
            backend = RedisCache(url)
            backend._redis.ping()
            logger.info("Response cache: Redis")
            return backend
        except Exception:
            logger.warning("REDIS_URL is set but Redis is unreachable; using the in-memory cache", exc_info=True)
    logger.info("Response cache: in-memory (per worker)")
    return MemoryCache()


cache = _build_backend()


def invalidate_data() -> None:
    cache.invalidate(DATA_TAG)


def _encode(payload: Any) -> bytes:
    return json.dumps(jsonable_encoder(payload), separators=(",", ":"), ensure_ascii=False).encode()


def cached_json(request: Request, key: str, loader: Callable[[], Any], ttl: int | None = None,
                tags: list[str] | None = None) -> Response:
    """Serve a GET response from the cache (or build and store it), with ETag / 304 support."""
    settings = get_settings()
    ttl = settings.cache_ttl_seconds if ttl is None else ttl
    body = cache.get(key) if ttl > 0 else None
    status = "HIT"
    if body is None:
        body = _encode(loader())
        status = "MISS"
        if ttl > 0:
            cache.set(key, body, ttl, tags or [DATA_TAG])
    etag = '"' + hashlib.sha1(body).hexdigest() + '"'
    headers = {
        "ETag": etag,
        # private: per-browser only; no-cache: always revalidate (cheap 304) so data is never stale
        "Cache-Control": "private, no-cache",
        "X-Cache": status,
    }
    if etag in [tag.strip() for tag in request.headers.get("if-none-match", "").split(",")]:
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json", headers=headers)


def get_or_set_value(key: str, ttl: int, loader: Callable[[], Any], tags: list[str]) -> Any:
    """Small JSON values (for example the session-active flag)."""
    raw = cache.get(key)
    if raw is not None:
        return json.loads(raw)
    value = loader()
    cache.set(key, _encode(value), ttl, tags)
    return value
