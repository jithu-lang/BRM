"""Current bank statement lines over a date range, and what each line was matched to.

Used by the Same Remarks module and by the Tally ↔ bank matching.

bank_lines(db, start, end)
    every line of the current (latest) TMB / HDFC / plain bank statement upload of each date,
    once each, with its date, reference numbers and amounts.
report_links(db, days)
    (date, upload_id, bank_row_id) -> {collection_number, brt, match_status} from the saved
    reconciliation reports, i.e. the collection number / BRT a bank line was matched to.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from app.modules.reports.models import ReconciliationReport
from app.modules.sources.repository import rows_for_report_date
from app.modules.uploads.service import latest_uploads_for_date

BANK_ROLES = {"tmb_bank_statement": "TMB", "hdfc_bank_statement": "HDFC", "bank_statement": "Bank"}
MAX_DAYS = 120  # one request never walks more than this many dates


def _as_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    return value if isinstance(value, date) else None


def _num(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def days_between(start: date, end: date) -> list[date]:
    if end < start:
        start, end = end, start
    count = min((end - start).days, MAX_DAYS - 1)
    return [start + timedelta(days=i) for i in range(count + 1)]


def bank_lines(db, start: date, end: date) -> list[dict]:
    lines: dict[tuple, dict] = {}
    for day in days_between(start, end):
        uploads = latest_uploads_for_date(db, day)
        for role, bank in BANK_ROLES.items():
            upload = uploads.get(role)
            if not upload or (role == "bank_statement" and upload.get("source_role")):
                continue  # "bank_statement" aliasing a TMB/HDFC upload is read under its own role
            for row in rows_for_report_date(db, role, upload["upload_id"], day):
                key = (role, row.id)
                if key in lines:
                    continue
                lines[key] = {
                    "role": role, "bank": bank, "id": row.id, "upload_id": upload["upload_id"],
                    "file_name": upload.get("file_name"),
                    "date": (row.statement_day or _as_date(row.statement_date) or _as_date(row.value_date) or day),
                    "report_date": day,
                    "remarks": row.remarks or row.particulars or "",
                    "chq_no": row.chq_no or "", "py_no": row.py_no or "",
                    "credit": _num(row.credit), "debit": _num(row.debit),
                    "row_number": row.row_number,
                }
    return list(lines.values())


def report_links(db, days: set[date]) -> dict[tuple, dict]:
    if not days:
        return {}
    links: dict[tuple, dict] = {}
    reports = db.query(ReconciliationReport.report_date, ReconciliationReport.payload).filter(
        ReconciliationReport.report_date.in_(sorted(days))).all()
    for day, payload in reports:
        if not isinstance(payload, dict):
            continue
        bank_upload = ((payload.get("uploaded_files") or {}).get("bank_statement") or {}).get("upload_id")
        for row in (payload.get("bank_statement_details") or {}).get("rows") or []:
            if row.get("bank_row_id") is None:
                continue
            links[(day, bank_upload, row["bank_row_id"])] = {
                "collection_number": row.get("collection_number"),
                "brt": row.get("brt"),
                "match_status": row.get("match_status"),
            }
    return links


def link_of(links: dict, line: dict) -> dict:
    return links.get((line["report_date"], line["upload_id"], line["id"])) or {}


def digits(value) -> str:
    return re.sub(r"\D", "", str(value or ""))


def reference_in(ref: str, line: dict) -> bool:
    """A reference number (digits) appears in the line's Chq No, or in a number of its Remarks
    (equal, or the end of a longer number such as a UPI / NEFT reference, for 4+ digits)."""
    ref = ref.lstrip("0")
    if not ref:
        return False
    chq = digits(line.get("chq_no")).lstrip("0")
    if chq and (chq == ref or (len(ref) >= 4 and len(chq) >= 4 and (chq.endswith(ref) or ref.endswith(chq)))):
        return True
    for run in re.findall(r"\d+", str(line.get("remarks") or "")):
        run = run.lstrip("0")
        if run == ref or (len(ref) >= 4 and run.endswith(ref)):
            return True
    return False
