"""TMB / HDFC account documents: the rows of one bank's Statement of Account (receipts) or bank
statement for a business date, with every column as uploaded. Statement of Account rows also carry
a match status against the same bank's bank statement (rules in matching.py)."""
from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal

from app.modules.bank_accounts import matching
from app.modules.sources.repository import ROLE_MODELS, _date_expression, rows_for_report_date
from app.modules.uploads.models import UploadedSheet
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


def _amount(value) -> float:
    """Sheet value -> number ("1,200.00" -> 1200.0); anything else -> 0."""
    try:
        return float(str(value if value is not None else "").replace(",", "").strip() or 0)
    except ValueError:
        return 0.0


def _as_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    return value if isinstance(value, date) else None


def _bank_rows_of_day(db, role: str, current: date) -> list[matching.BankEntry]:
    upload = latest_uploads_for_date(db, current).get(role)
    if not upload:
        return []
    out = []
    # Bank statements are account-wide, so include them for every customer location.
    for row in rows_for_report_date(db, role, upload["upload_id"], current):
        row_day = row.statement_day or _as_date(row.statement_date) or _as_date(row.value_date) or current
        out.append(matching.BankEntry(
            id=row.id, day=row_day, chq_no=row.chq_no, remarks=row.remarks,
            debit=_num(row.debit), credit=_num(row.credit),
            extra={"particulars": row.particulars, "row_number": row.row_number},
        ))
    return out


def _bank_rows_around(db, bank: str, day: date, location: str | None = None, memo: dict | None = None) -> list[matching.BankEntry]:
    """The bank's statement rows for every day in the matching window around `day`.
    memo: {day: rows} shared by several calls (the all-dates carry forward reads each day once)."""
    role = role_for(bank, "statement")
    seen: dict[int, matching.BankEntry] = {}
    start = day - timedelta(days=matching.WINDOW_DAYS_BEFORE)
    for offset in range(matching.WINDOW_DAYS_BEFORE + matching.WINDOW_DAYS_AFTER + 1):
        current = start + timedelta(days=offset)
        if memo is not None and current in memo:
            day_rows = memo[current]
        else:
            day_rows = _bank_rows_of_day(db, role, current)
            if memo is not None:
                memo[current] = day_rows
        for entry in day_rows:
            seen.setdefault(entry.id, entry)
    return list(seen.values())


def _match_status(db, bank: str, day: date, rows: list, location: str | None = None, memo: dict | None = None) -> tuple[dict[int, dict], dict]:
    soa = [
        matching.SoaEntry(
            id=row.id, voucher_number=row.voucher_number, voucher_date=_as_date(row.voucher_date) or day,
            debit=_num(row.debit), credit=_num(row.credit),
            instrument_number=row.instrument_number, remarks=row.remarks,
        )
        for row in rows
    ]
    bank_rows = _bank_rows_around(db, bank, day, location, memo) if soa else []
    if bank_rows:
        results = matching.match_entries(soa, bank_rows)
    else:
        results = {}
        for entry in soa:
            rule = matching.rule_for(entry.voucher_number)[1]
            out = rule.get("out_of_scope")
            results[entry.id] = {
                "status": matching.OUT_OF_SCOPE if out else matching.NOT_MATCHED, "rule": rule["label"],
                "reference": None if out else (matching.reference_of(entry) or None), "compared_with": None,
                "reason": "RE vouchers are out of scope: not compared." if out
                else "No bank statement of this bank uploaded for these dates.", "bank": None}
    summary = {status: 0 for status in matching.STATUSES}
    for result in results.values():
        summary[result["status"]] += 1
    summary["bank_rows_searched"] = len(bank_rows)
    return results, summary


def entries(db, day: date, bank: str, kind: str, location: str | None = None, memo: dict | None = None) -> dict:
    """Rows of the newest upload of this document whose rows belong to `day` (same rule as the
    other modules), in sheet order."""
    role = role_for(bank, kind)
    upload = latest_uploads_for_date(db, day).get(role)
    rows = rows_for_report_date(db, role, upload["upload_id"], day) if upload else []
    if location and kind == "receipt":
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

    matches, match_summary = _match_status(db, bank, day, rows, location, memo) if kind == "receipt" else ({}, None)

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


CARRY_MAX_DATES = 60  # newest business dates read by the all-dates carry forward


def carry_entries(db, bank: str, location: str | None = None) -> dict:
    """Statement of Account entries of every business date (newest CARRY_MAX_DATES) that are still
    open: status Not matched or Amount matched (RE vouchers are out of scope and left out)."""
    role = role_for(bank, "receipt")
    model = ROLE_MODELS[role]
    day_expr = _date_expression(model, role)
    days = [value for (value,) in db.query(day_expr).filter(day_expr.isnot(None)).distinct()
            .order_by(day_expr.desc()).limit(CARRY_MAX_DATES)]
    memo: dict = {}
    columns: list[str] = []
    rows: list[dict] = []
    per_date: list[dict] = []
    seen: set[int] = set()
    for day in days:
        data = entries(db, day, bank, "receipt", location, memo)
        open_rows = [row for row in data["rows"] if row["id"] not in seen
                     and (row.get("match") or {}).get("status") not in (matching.MATCHED, matching.OUT_OF_SCOPE)]
        for name in data["columns"]:
            if name not in columns:
                columns.append(name)
        for row in open_rows:
            seen.add(row["id"])
            rows.append({**row, "report_date": day.isoformat()})
        if open_rows:
            per_date.append({"date": day.isoformat(), "count": len(open_rows)})
    return {
        "bank": bank, "role": role, "role_label": ROLE_LABELS[role], "columns": columns, "rows": rows,
        "dates": per_date, "dates_checked": len(days),
        "summary": {"entries": len(rows),
                    "amount": round(sum(_amount((row["values"] or {}).get("Debit")) + _amount((row["values"] or {}).get("Credit"))
                                        for row in rows), 2)},
    }
