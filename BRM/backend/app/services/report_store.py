"""Date-scoped storage helpers: report dates, per-date uploads and saved reconciliation reports."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder

from app.db import ReconciliationReport, UploadedFile
from app.services.role_import import ROLE_MODELS

ROLES = {
    "bank_statement": "Bank Statement",
    "collection_sheet": "Collection File",
    "challan_statement": "Challan File",
    "cig_receipt_sheet": "Cigarette Receipts",
}

ROLE_DATE_FIELDS = {
    "bank_statement": ("statement_day", "statement_date", "value_date"),  # the row's own date first
    "collection_sheet": ("collection_date",),
    "challan_statement": ("cheque_date",),
    "cig_receipt_sheet": ("vr_date", "ref_date", "ins_date"),
}


def _row_date(row, role: str) -> date | None:
    for field in ROLE_DATE_FIELDS.get(role, ()):
        value = getattr(row, field, None)
        if isinstance(value, datetime):
            return value.date()
        if isinstance(value, date):
            return value
    return None


def dates_for_upload(db, upload: UploadedFile) -> set[date]:
    """Business dates represented by an upload, falling back only when rows have no dates."""
    role = upload.role
    model = ROLE_MODELS.get(role)
    if model is None:
        return {upload.report_date} if upload.report_date else set()
    dates = {
        row_date for row in db.query(model).filter(model.upload_id == upload.upload_id).all()
        if (row_date := _row_date(row, role)) is not None
    }
    return dates or ({upload.report_date} if upload.report_date else set())


def rows_for_report_date(rows: list, role: str, report_date: date) -> list:
    """Select one day's transactions; undated rows remain available as shared context."""
    dated_rows = [(row, _row_date(row, role)) for row in rows]
    if not any(row_date is not None for _, row_date in dated_rows):
        return rows
    return [row for row, row_date in dated_rows if row_date is None or row_date == report_date]


def parse_report_date(value: Optional[str], default_today: bool = True) -> Optional[date]:
    """Parse YYYY-MM-DD. Empty -> today (or None). Invalid -> HTTP 400."""
    if value is None or not str(value).strip():
        return date.today() if default_today else None
    try:
        return date.fromisoformat(str(value).strip())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date. Use the YYYY-MM-DD format.") from None


def latest_uploads_for_date(db, report_date: date) -> dict:
    """Newest upload per role whose transaction rows belong to report_date."""
    rows = (
        db.query(UploadedFile)
        .filter(UploadedFile.role.isnot(None))
        .order_by(UploadedFile.uploaded_at.desc(), UploadedFile.id.desc())
        .all()
    )
    latest: dict = {}
    for row in rows:
        if report_date not in dates_for_upload(db, row):
            continue
        latest.setdefault(row.role, row)
    return {
        role: {
            "upload_id": row.upload_id,
            "file_name": row.original_filename,
            "role_label": ROLES.get(role, role),
            "file_size": row.file_size,
            "uploaded_at": row.uploaded_at.isoformat() if row.uploaded_at else None,
        }
        for role, row in latest.items()
    }


def save_report(db, report_date: date, upload_ids: dict, payload: dict) -> None:
    """Insert or replace the saved report for report_date."""
    body = jsonable_encoder(payload)
    report = db.query(ReconciliationReport).filter(ReconciliationReport.report_date == report_date).first()
    now = datetime.now(timezone.utc)
    if report is None:
        db.add(ReconciliationReport(report_date=report_date, upload_ids=upload_ids, payload=body, reconciled_at=now))
    else:
        report.upload_ids, report.payload, report.reconciled_at = upload_ids, body, now
    db.commit()


def get_report(db, report_date: date) -> Optional[ReconciliationReport]:
    return db.query(ReconciliationReport).filter(ReconciliationReport.report_date == report_date).first()


def list_dates(db) -> list[dict]:
    """Every transaction date that has uploads or a saved report, newest first."""
    upload_counts: dict[date, int] = {}
    for upload in db.query(UploadedFile).filter(UploadedFile.role.isnot(None)).all():
        for day in dates_for_upload(db, upload):
            upload_counts[day] = upload_counts.get(day, 0) + 1
    reports = {r.report_date for r in db.query(ReconciliationReport.report_date).all()}
    return [
        {"date": d.isoformat(), "uploads": upload_counts.get(d, 0), "has_report": d in reports}
        for d in sorted(set(upload_counts) | reports, reverse=True)
    ]


def summarize_report(payload: Optional[dict]) -> dict:
    """Matched / mismatched / pending bills and carry-forward rows for one saved report."""
    payload = payload or {}
    rows = (payload.get("collection_details") or {}).get("rows") or []
    entries = (payload.get("cigarette_details") or {}).get("entries") or []
    by_id = {r.get("id"): r for r in rows}
    rank = {"matched": 0, "pending": 1, "mismatched": 2}

    def row_state(row: dict) -> str:
        info = row.get("bank_particulars") or {}
        if info.get("matched") is True:
            return "matched"
        if "matched" in info and info["matched"] is None:
            return "pending"
        return "mismatched"

    def doc_key(row: dict) -> str:
        number = str(row.get("document_number") or "").strip().lower()
        if not number:
            return f"row:{row.get('id')}"
        customer = str(row.get("customer_code") or row.get("customer_name") or "").strip().lower()
        return f"{customer}::{number}"

    docs: dict[str, str] = {}

    def add(key: str, state: str) -> None:
        if key not in docs or rank[state] > rank[docs[key]]:
            docs[key] = state

    linked: set = set()
    carry = 0
    carry_linked: set = set()

    for index, entry in enumerate(entries):
        found = [rid for rid in (entry.get("collection_row_ids") or []) if rid in by_id]

        if entry.get("bank_matched"):
            state = "matched"
        elif entry.get("pending"):
            state = "pending"
        else:
            state = "mismatched"
            carry += len(found) or 1
            carry_linked.update(found)

        linked.update(found)

        if found:
            for rid in found:
                add(doc_key(by_id[rid]), state)
        else:
            add(f"entry:{index}", state)

    for row in rows:
        if row.get("id") not in linked:
            add(doc_key(row), row_state(row))

        if (row.get("bank_particulars") or {}).get("matched") is False and row.get("id") not in carry_linked:
            carry += 1

    counts = {"matched": 0, "mismatched": 0, "pending": 0}

    for state in docs.values():
        counts[state] += 1

    return {**counts, "carry_forward": carry, "total": len(docs)}


def daily_summaries(db, start: date, end: date) -> list[dict]:
    """One entry per day in [start, end]; days without a saved report have has_report=False."""

    reports = {
        r.report_date: r
        for r in db.query(ReconciliationReport)
        .filter(ReconciliationReport.report_date >= start, ReconciliationReport.report_date <= end)
        .all()
    }

    days, day = [], start

    while day <= end:
        report = reports.get(day)

        summary = summarize_report(report.payload) if report else {
            "matched": 0,
            "mismatched": 0,
            "pending": 0,
            "carry_forward": 0,
            "total": 0
        }

        days.append({
            "date": day.isoformat(),
            "has_report": report is not None,
            **summary
        })

        day += timedelta(days=1)

    return days