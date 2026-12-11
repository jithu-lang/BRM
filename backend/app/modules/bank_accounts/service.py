"""TMB / HDFC account documents: the rows of one bank's Statement of Account (receipts) or bank
statement for a business date, with every column as uploaded. Statement of Account rows also carry
a match status against the same bank's bank statement (rules in matching.py)."""
from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal

from app.modules.bank_accounts import matching
from app.modules.sources.repository import rows_for_report_date
from app.modules.uploads.models import UploadedSheet
from app.modules.uploads.models import UploadedFile
from app.modules.uploads.parsing.roles import ROLE_LABELS
from app.modules.uploads.service import latest_uploads_for_date
from app.modules.uploads import location as upload_locations

BANKS = ("tmb", "hdfc")
KINDS = {"receipt": "receipt", "statement": "bank_statement"}  # kind in the URL -> role suffix


def role_for(bank: str, kind: str) -> str:
    return f"{bank}_{KINDS[kind]}"


def _total(rows: list, field: str) -> float:
    return float(sum((getattr(row, field, None) or Decimal("0")) for row in rows))


def _num(value) -> float:
    return float(value or 0)


def _as_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    return value if isinstance(value, date) else None


def _bank_rows_around(db, bank: str, day: date, location: str | None = None) -> list[matching.BankEntry]:
    """The bank's statement rows for every day in the matching window around `day`."""
    role = role_for(bank, "statement")
    seen: dict[int, matching.BankEntry] = {}
    start = day - timedelta(days=matching.WINDOW_DAYS_BEFORE)
    for offset in range(matching.WINDOW_DAYS_BEFORE + matching.WINDOW_DAYS_AFTER + 1):
        current = start + timedelta(days=offset)
        upload = latest_uploads_for_date(db, current).get(role)
        if not upload:
            continue
        if location:
            uploaded_file = db.query(UploadedFile).filter(UploadedFile.upload_id == upload["upload_id"]).first()
            if not uploaded_file or upload_locations.statement_location(uploaded_file) != location:
                continue
        for row in rows_for_report_date(db, role, upload["upload_id"], current):
            if row.id in seen:
                continue
            row_day = row.statement_day or _as_date(row.statement_date) or _as_date(row.value_date) or current
            seen[row.id] = matching.BankEntry(
                id=row.id, day=row_day, chq_no=row.chq_no, remarks=row.remarks,
                debit=_num(row.debit), credit=_num(row.credit),
                extra={"particulars": row.particulars, "row_number": row.row_number},
            )
    return list(seen.values())


def _match_status(db, bank: str, day: date, rows: list, location: str | None = None) -> tuple[dict[int, dict], dict]:
    soa = [
        matching.SoaEntry(
            id=row.id, voucher_number=row.voucher_number, voucher_date=_as_date(row.voucher_date) or day,
            debit=_num(row.debit), credit=_num(row.credit),
            instrument_number=row.instrument_number, remarks=row.remarks,
        )
        for row in rows
    ]
    bank_rows = _bank_rows_around(db, bank, day, location) if soa else []
    results = matching.match_entries(soa, bank_rows) if bank_rows else {
        entry.id: {"status": matching.NOT_MATCHED, "rule": matching.rule_for(entry.voucher_number)[1]["label"],
                   "reference": matching.reference_of(entry) or None, "compared_with": None,
                   "reason": "No bank statement of this bank uploaded for these dates.", "bank": None}
        for entry in soa
    }
    summary = {status: 0 for status in (matching.MATCHED, matching.AMOUNT_ONLY, matching.NOT_MATCHED)}
    for result in results.values():
        summary[result["status"]] += 1
    summary["bank_rows_searched"] = len(bank_rows)
    return results, summary


def entries(db, day: date, bank: str, kind: str, location: str | None = None) -> dict:
    """Rows of the newest upload of this document whose rows belong to `day` (same rule as the
    other modules), in sheet order."""
    role = role_for(bank, kind)
    upload = latest_uploads_for_date(db, day).get(role)
    rows = rows_for_report_date(db, role, upload["upload_id"], day) if upload else []
    if location:
        if kind == "statement":
            uploaded_file = db.query(UploadedFile).filter(UploadedFile.upload_id == upload["upload_id"]).first() if upload else None
            if not uploaded_file or upload_locations.statement_location(uploaded_file) != location:
                rows = []
        else:
            rows = [row for row in rows
                    if upload_locations.location_from_text(row.ou_name) == location
                    or upload_locations.location_of(row.ou_name) == location]

    columns: list[str] = []
    for row in rows:  # header order as uploaded, across every header block read
        for name in (row.raw_json or {}):
            if name not in columns:
                columns.append(name)
    if not columns and upload:
        sheet = db.query(UploadedSheet).filter(UploadedSheet.upload_id == upload["upload_id"]).first()
        columns = list(sheet.columns_json or []) if sheet else []

    matches, match_summary = _match_status(db, bank, day, rows, location) if kind == "receipt" else ({}, None)

    return {
        "date": day.isoformat(),
        "bank": bank,
        "kind": kind,
        "role": role,
        "role_label": ROLE_LABELS[role],
        "upload": upload,
        "columns": columns,
        "row_count": len(rows),
        "totals": {"debit": round(_total(rows, "debit"), 2), "credit": round(_total(rows, "credit"), 2)},
        "match_summary": match_summary,
        "rows": [
            {"id": row.id, "row_number": row.row_number, "sheet_name": row.sheet_name, "values": row.raw_json or {},
             "match": matches.get(row.id)}
            for row in rows
        ],
    }
