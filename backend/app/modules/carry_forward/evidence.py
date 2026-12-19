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


def bank_txn_identity(row: Any) -> tuple | None:
    """The transaction a bank line records: its full UPI / NEFT id and its credit. Copies of one line
    (plain table and TMB / HDFC table, or a re-uploaded file) share it."""
    from app.common.money import alnum
    from app.modules.matching.references import txn_reference
    remarks = getattr(row, "remarks", None) or getattr(row, "particulars", None)
    txn = txn_reference(remarks) if remarks else None
    credit = to_float(getattr(row, "credit", None))
    if not txn or not credit:
        return None
    return (alnum(txn), round(credit, 2))


def challan_signature(row: ChallanRow) -> str:
    return "|".join((
        txt(row.cheque_no).lstrip("0"), txt(as_day(row.cheque_date)), amt(row.cheque_amount), txt(row.bank),
    ))


BANK_TABLE_ROLES = ("bank_statement", "tmb_bank_statement", "hdfc_bank_statement")
_BANK_FIELDS = ("upload_id", "sheet_name", "row_number", "statement_date", "value_date", "statement_day", "chq_no",
                "remarks", "py_no", "particulars", "debit", "credit", "balance", "raw_json")


class BankEvidence:
    """A bank statement line from any of the bank tables (plain / TMB / HDFC).

    Each table numbers its rows separately, so a row id alone is ambiguous once lines of several
    tables are pooled. `id` here is unique across the pool (the matchers key on it); `real_id` and
    `upload_id` point at the stored row."""
    __slots__ = ("id", "real_id", "role") + _BANK_FIELDS

    def __init__(self, pool_id: int, role: str, row: Any):
        self.id, self.real_id, self.role = pool_id, row.id, role
        for name in _BANK_FIELDS:
            setattr(self, name, getattr(row, name, None))


def bank_evidence(db) -> tuple[list[BankEvidence], dict[tuple[str, int], int]]:
    """Every stored bank statement line of every date and bank, plus (upload_id, row id) -> pool id.
    Bank total / balance rows are left out."""
    from app.modules.sources.repository import ROLE_MODELS
    from app.modules.uploads.parsing.roles import is_bank_total_row

    pool: list[BankEvidence] = []
    pool_id_of: dict[tuple[str, int], int] = {}
    for role in BANK_TABLE_ROLES:
        model = ROLE_MODELS[role]
        for row in db.query(model).order_by(model.upload_id, model.id).all():
            raw = row.raw_json if isinstance(getattr(row, "raw_json", None), dict) else {
                "remarks": row.remarks, "particulars": row.particulars, "py_no": row.py_no, "chq_no": row.chq_no}
            if is_bank_total_row(raw):
                continue
            item = BankEvidence(len(pool) + 1, role, row)
            pool.append(item)
            pool_id_of[(str(row.upload_id), row.id)] = item.id
    return pool, pool_id_of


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