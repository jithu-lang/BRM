"""Shared helpers: which entries are carry forward, and a stable key per evidence row so the same
bank / challan line from a re-uploaded file is recognised as the same line."""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from app.common.money import to_float
from app.modules.sources.models import BankStatementRow, ChallanRow


def is_collection_carry(row: dict) -> bool:
    """Unmatched (False) or Pending (None) collection rows stay in carry forward."""
    return (row.get("bank_particulars") or {}).get("matched") is not True


def is_cig_carry(entry: dict) -> bool:
    return not entry.get("bank_matched")


def txt(value: Any) -> str:
    return str(value if value is not None else "").strip().lower()


def amt(value: Any) -> str:
    number = to_float(value)
    return "" if number is None else f"{number:.2f}"


def as_day(value: Any) -> date | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return None


def bank_signature(row: BankStatementRow) -> str:
    day = row.statement_day or as_day(row.statement_date)
    return "|".join((
        txt(day), txt(as_day(row.value_date)), txt(row.remarks or row.particulars),
        txt(row.chq_no), amt(row.credit), amt(row.debit),
    ))


def challan_signature(row: ChallanRow) -> str:
    return "|".join((
        txt(row.cheque_no).lstrip("0"), txt(as_day(row.cheque_date)), amt(row.cheque_amount), txt(row.bank),
    ))


def evidence_keys(rows: list, signature) -> tuple[dict[str, Any], dict[int, str]]:
    """Give every evidence row a key that is the same for the same row in another upload copy.

    Repeats of one signature inside one upload stay distinct (#0, #1, ...), so genuine
    duplicate lines in a statement are kept, while a re-uploaded statement collapses onto
    the first copy. Returns (key -> representative row, row id -> key).
    """
    counts: dict[tuple[str, str], int] = {}
    keyed: dict[str, Any] = {}
    key_of: dict[int, str] = {}
    for row in sorted(rows, key=lambda r: (str(r.upload_id), r.id)):
        sig = signature(row)
        n = counts.get((row.upload_id, sig), 0)
        counts[(row.upload_id, sig)] = n + 1
        key = f"{sig}#{n}"
        key_of[row.id] = key
        keyed.setdefault(key, row)
    return keyed, key_of
