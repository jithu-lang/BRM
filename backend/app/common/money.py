"""Amount and header-text helpers shared by the parsers and the matching engine."""
from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any

import pandas as pd


def normalize_header(value: Any) -> str:
    s = str(value if value is not None else "").strip().lower()
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def money(value: Any) -> Decimal:
    if value is None or pd.isna(value):
        return Decimal("0")
    s = str(value).strip()
    if not s or s.lower() in {"nan", "none", "-", "—"}:
        return Decimal("0")
    neg = s.startswith("(") and s.endswith(")")
    s = s.replace(",", "")
    s = re.sub(r"[^0-9.\-+]", "", s)
    if s in {"", ".", "-", "+"}:
        return Decimal("0")
    try:
        d = Decimal(s)
    except InvalidOperation:
        return Decimal("0")
    return -d if neg else d


def to_float(value: Any) -> float | None:
    try:
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None


def alnum(value: Any) -> str:
    """Lower-case letters and digits only: '2322 GP 24/10' -> '2322gp2410'."""
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())
