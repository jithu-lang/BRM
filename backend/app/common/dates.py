"""Date helpers shared by every module."""
from __future__ import annotations

from datetime import date, datetime
from typing import Any, Optional

import pandas as pd

# The business date of a stored row, per document type: first non-empty field wins.
ROLE_DATE_FIELDS = {
    "bank_statement": ("statement_day", "statement_date", "value_date"),  # the row's own date first
    "collection_sheet": ("collection_date",),
    "challan_statement": ("cheque_date",),
    "cig_receipt_sheet": ("vr_date", "ref_date", "ins_date"),
    # TMB / HDFC account documents (displayed only; matching not defined yet)
    "tmb_receipt": ("voucher_date", "ref_date", "instrument_date"),
    "hdfc_receipt": ("voucher_date", "ref_date", "instrument_date"),
    "tmb_bank_statement": ("statement_day", "statement_date", "value_date"),
    "hdfc_bank_statement": ("statement_day", "statement_date", "value_date"),
}


def as_date(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return None


def row_date(row: Any, role: str) -> date | None:
    """Business date of an ORM row or an import record (dict)."""
    for field in ROLE_DATE_FIELDS.get(role, ()):
        value = row.get(field) if isinstance(row, dict) else getattr(row, field, None)
        day = as_date(value)
        if day is not None:
            return day
    return None


def parse_report_date(value: Optional[str], default_today: bool = True) -> Optional[date]:
    """Parse YYYY-MM-DD. Empty -> today (or None). Invalid -> HTTP 400."""
    from fastapi import HTTPException  # imported here so the pure helpers above need no web framework

    if value is None or not str(value).strip():
        return date.today() if default_today else None
    try:
        return date.fromisoformat(str(value).strip())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date. Use the YYYY-MM-DD format.") from None


def fmt_date(value: Any) -> str | None:
    """dd/mm/yyyy for display."""
    if not value:
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=True)
    return str(value) if pd.isna(parsed) else pd.Timestamp(parsed).strftime("%d/%m/%Y")


def day_month(value: Any) -> tuple[int, int] | None:
    """(day, month) of a date value, or None."""
    if not value:
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=True)
    return None if pd.isna(parsed) else (parsed.day, parsed.month)


def ymd(value: Any) -> str | None:
    if not value:
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=True)
    return None if pd.isna(parsed) else parsed.date().isoformat()