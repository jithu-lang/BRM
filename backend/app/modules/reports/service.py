"""Building, saving and reading the reconciliation report of a business date."""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Optional

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder

from app.core.cache import invalidate_data
from app.modules.audit import service as audit
from app.modules.audit.service import Actor
from app.modules.carry_forward.apply import apply_carry_forward_matches
from app.modules.matching.four_sheet import reconcile_four_sheets
from app.modules.reports.builders import collection_details_from_rows, to_reconciliation_records
from app.modules.reports.models import ReconciliationReport, ReportUpload
from app.modules.sources.repository import count_for_report_date, role_of_upload, rows_for_report_date
from app.modules.uploads.models import UploadedFile, UploadedSheet
from app.modules.uploads.parsing.roles import ROLE_LABELS, is_bank_total_row
from app.modules.uploads.service import latest_uploads_for_date, upload_counts_by_date

REQUIRED_ROLES = {
    "bank_statement": "Bank Statement",
    "collection_sheet": "Food Collection File",
    "challan_statement": "Challan File",
    "cig_receipt_sheet": "Receipt File",
}


def _checked_upload(db, upload_id: str, expected_role: str) -> dict:
    uploaded_file = db.query(UploadedFile).filter(UploadedFile.upload_id == upload_id).first()
    if uploaded_file is None:
        raise HTTPException(status_code=404, detail="Upload not found.")
    actual_role = uploaded_file.role or role_of_upload(db, upload_id)
    accepted_roles = {expected_role}
    if expected_role == "bank_statement":
        accepted_roles.update({"tmb_bank_statement", "hdfc_bank_statement"})
    if actual_role not in accepted_roles:
        raise HTTPException(status_code=400, detail=f"Selected upload is not a {REQUIRED_ROLES[expected_role]} file.")
    return {"original_filename": uploaded_file.original_filename, "file_size": uploaded_file.file_size,
            "report_date": uploaded_file.report_date, "source_role": actual_role}


def run_reconciliation(db, actor: Actor | None, upload_ids: dict, report_date: Optional[date], rerun: bool,
                       last_edit: Optional[dict] = None, redo_edit: Optional[dict] = None,
                       audit_action: Optional[str] = None) -> dict:
    """Reconcile the given uploads for one business date and save the report."""
    present = [role for role in REQUIRED_ROLES if upload_ids.get(role)]
    if not present:
        raise HTTPException(status_code=400, detail="Upload at least one file first.")
    missing_roles = [role for role in REQUIRED_ROLES if role not in present]
    report_date = report_date or date.today()

    selected, parsed, stored_rows = {}, {}, {}
    for role in present:
        selected[role] = _checked_upload(db, upload_ids[role], role)
    for role in REQUIRED_ROLES:
        if role not in present:  # not uploaded: empty input, shown as Pending where it is needed
            stored_rows[role] = []
            parsed[role] = {"file_name": "", "sheets": []}
            continue
        # A source workbook may span several business dates; only this date's rows are used.
        source_role = selected[role].get("source_role", role)
        rows = rows_for_report_date(db, source_role, upload_ids[role], report_date)
        if role == "bank_statement":
            rows = [row for row in rows if not is_bank_total_row(
                row.raw_json if isinstance(getattr(row, "raw_json", None), dict) else {
                    "remarks": row.remarks, "particulars": row.particulars, "py_no": row.py_no,
                    "chq_no": row.chq_no,
                }
            )]
        if role == "collection_sheet":
            rows = [row for row in rows if "cheque" in str(getattr(row, "collection_mode", "") or "").strip().lower()]
        stored_rows[role] = rows  # may be empty (e.g. no cheque rows on this day)
        records = to_reconciliation_records(role, rows)
        grouped: dict[str, list[dict]] = {}
        for source_row, record in zip(rows, records):
            grouped.setdefault(source_row.sheet_name or "Sheet", []).append(record)
        parsed[role] = {
            "file_name": selected[role]["original_filename"],
            "sheets": [{"sheet_name": name, "records": recs, "row_count": len(recs)} for name, recs in grouped.items()],
        }

    sheet_info = None
    if stored_rows["collection_sheet"]:
        sheet_info = db.query(UploadedSheet).filter(
            UploadedSheet.upload_id == upload_ids["collection_sheet"],
            UploadedSheet.sheet_name == stored_rows["collection_sheet"][0].sheet_name,
        ).first()
    # Rerun re-validates the unmatched entries against the documents held in the database.
    collection_details = collection_details_from_rows(
        stored_rows["collection_sheet"],
        header_row=sheet_info.header_row if sheet_info else None,
        bank_rows=stored_rows["bank_statement"],
        challan_rows=stored_rows["challan_statement"],
        rerun=rerun,
        cig_rows=stored_rows["cig_receipt_sheet"],
        missing_roles=set(missing_roles),
    )
    bank_statement_details = collection_details.pop("bank_statement")
    cigarette_details = collection_details.pop("cigarette")
    # Entries settled by "Rerun all" (against another date's documents) stay matched.
    apply_carry_forward_matches(db, collection_details, bank_statement_details, cigarette_details,
                                stored_rows["bank_statement"])
    try:
        reconciliation = reconcile_four_sheets(
            bank=parsed["bank_statement"], challan=parsed["challan_statement"],
            collection=parsed["collection_sheet"], cig_receipt=parsed["cig_receipt_sheet"],
        )
    except Exception:
        if not missing_roles and all(stored_rows.values()):
            raise  # a complete set must reconcile exactly as before
        reconciliation = None  # partial upload: the four-way summary is not available yet

    result = {
        "rerun": rerun,
        "report_date": report_date.isoformat(),
        "last_edit": last_edit,  # the one correction that can still be undone (None otherwise)
        "redo_edit": redo_edit,  # the correction that was just undone and can be redone
        "uploaded_files": {
            role: {"file_name": selected[role]["original_filename"], "role_label": REQUIRED_ROLES[role],
                   "upload_id": upload_ids[role]}
            for role in present
        },
        "pending": {
            "complete": not missing_roles,
            "missing_roles": missing_roles,
            "missing_labels": [REQUIRED_ROLES[role] for role in missing_roles],
        },
        "collection_details": collection_details,
        "bank_statement_details": bank_statement_details,
        "cigarette_details": cigarette_details,
        "reconciliation": reconciliation,
    }
    save_report(db, report_date, {role: upload_ids[role] for role in present}, result, actor)
    if audit_action:
        rows = collection_details.get("rows") or []
        audit.record(db, actor, audit_action, entity_type="report", entity_id=report_date.isoformat(),
                     report_date=report_date, meta={
                         "upload_ids": {role: upload_ids[role] for role in present},
                         "collection_rows": len(rows),
                         "matched": collection_details.get("bank_particulars_matched"),
                         "rerun_newly_matched": collection_details.get("rerun_newly_matched"),
                     })
    db.commit()
    invalidate_data()
    return result


def save_report(db, report_date: date, upload_ids: dict, payload: dict, actor: Actor | None) -> None:
    """Insert or replace the saved report for report_date (the caller commits)."""
    body = jsonable_encoder(payload)
    counts = matched_counts(body) or {"matched": 0, "total": 0}
    report = db.query(ReconciliationReport).filter(ReconciliationReport.report_date == report_date).first()
    now = datetime.now(timezone.utc)
    if report is None:
        db.add(ReconciliationReport(report_date=report_date, upload_ids=upload_ids, payload=body,
                                    reconciled_at=now, reconciled_by=actor.user_id if actor else None,
                                    matched_counts=counts))
    else:
        report.upload_ids, report.payload, report.reconciled_at = upload_ids, body, now
        report.matched_counts = counts
        report.reconciled_by = actor.user_id if actor else report.reconciled_by
    db.query(ReportUpload).filter(ReportUpload.report_date == report_date).delete(synchronize_session=False)
    db.add_all([ReportUpload(report_date=report_date, upload_id=uid, role=role) for role, uid in upload_ids.items()])


def get_report(db, report_date: date) -> Optional[ReconciliationReport]:
    return db.query(ReconciliationReport).filter(ReconciliationReport.report_date == report_date).first()


def saved_report_or_404(db, report_date: date) -> ReconciliationReport:
    report = get_report(db, report_date)
    if report is None:
        raise HTTPException(status_code=404, detail="No saved report for this date. Reconcile first.")
    return report


def state(db, day: date) -> dict:
    """Everything stored for one date: its uploads and its saved reconciliation report."""
    report = get_report(db, day)
    payload = report.payload if report else None
    if isinstance(payload, dict):
        payload = dict(payload)
        bank = payload.get("bank_statement_details")
        if isinstance(bank, dict) and isinstance(bank.get("rows"), list):
            bank = dict(bank)
            bank["rows"] = [row for row in bank["rows"] if not is_bank_total_row(row.get("values", row))]
            bank["row_count"] = len(bank["rows"])
            bank["matched"] = sum(1 for row in bank["rows"] if row.get("match_status") == "Matched")
            payload["bank_statement_details"] = bank
    uploads = latest_uploads_for_date(db, day)
    statement_counts = {"tmb": 0, "hdfc": 0}
    for bank in statement_counts:
        role = f"{bank}_bank_statement"
        upload = uploads.get(role)
        if upload:
            statement_counts[bank] = count_for_report_date(db, role, upload["upload_id"], day)
    statement_counts["total"] = statement_counts["tmb"] + statement_counts["hdfc"]
    return {
        "date": day.isoformat(),
        "uploads": uploads,
        "bank_statement_counts": statement_counts,
        "report": payload,
        "reconciled_at": report.reconciled_at.isoformat() if report and report.reconciled_at else None,
        "report_upload_ids": report.upload_ids if report else None,
    }


def matched_counts(payload) -> Optional[dict]:
    """Matched / total documents of a saved report, counted the way the Upload page counted them:
    collection rows grouped by customer + document number; a document is matched when none of its
    rows is unmatched (bank_particulars.matched is False)."""
    rows = ((payload or {}).get("collection_details") or {}).get("rows") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or not rows:
        return None
    documents: dict[str, bool] = {}
    for index, row in enumerate(rows):
        number = str(row.get("document_number") or "").strip().lower()
        customer = str(row.get("customer_code") or row.get("customer_name") or "").strip().lower()
        key = f"{customer}::{number}" if number else f"entry:{row.get('id', index)}"
        bad = (row.get("bank_particulars") or {}).get("matched") is False
        documents[key] = documents.get(key, False) or bad
    return {"matched": sum(1 for bad in documents.values() if not bad), "total": len(documents)}


def upload_history(db, start: Optional[date] = None, end: Optional[date] = None) -> dict:
    """Uploaded files per business date with the matched count of the saved report, newest date
    first, in one response.

    uploads: the current (latest) upload of each document type, as before.
    files:   EVERY upload linked to the date, of every document type, newest first; `current` is
             false for an upload a later one replaced (or merged into) for that date.
    """
    from app.modules.uploads.models import UploadDate

    links = (db.query(UploadDate, UploadedFile)
             .join(UploadedFile, UploadedFile.upload_id == UploadDate.upload_id)
             .order_by(UploadedFile.uploaded_at.desc(), UploadedFile.upload_id.desc()))
    reports = db.query(ReconciliationReport.report_date, ReconciliationReport.matched_counts)
    if start:
        links = links.filter(UploadDate.report_date >= start)
        reports = reports.filter(ReconciliationReport.report_date >= start)
    if end:
        links = links.filter(UploadDate.report_date <= end)
        reports = reports.filter(ReconciliationReport.report_date <= end)

    by_day: dict[date, dict] = {}
    files_by_day: dict[date, list] = {}
    for link, upload in links.all():  # newest first, so setdefault keeps the latest per role
        uploads = by_day.setdefault(link.report_date, {})
        info = {"upload_id": upload.upload_id, "file_name": upload.original_filename,
                "file_size": upload.file_size, "role_label": ROLE_LABELS.get(link.role, link.role)}
        files_by_day.setdefault(link.report_date, []).append({
            **info, "role": link.role, "current": link.role not in uploads,
            "uploaded_at": upload.uploaded_at.isoformat() if upload.uploaded_at else None,
        })
        uploads.setdefault(link.role, info)
        if link.role in ("tmb_bank_statement", "hdfc_bank_statement"):
            uploads.setdefault("bank_statement", {**info, "role_label": ROLE_LABELS["bank_statement"],
                                                  "source_role": link.role})
    counts = dict(reports.all())
    missing = [day for day, value in counts.items() if value is None]
    if missing:  # reports saved before matched_counts existed: count once and keep the result
        for report in db.query(ReconciliationReport).filter(ReconciliationReport.report_date.in_(missing)):
            report.matched_counts = matched_counts(report.payload) or {"matched": 0, "total": 0}
            counts[report.report_date] = report.matched_counts
        db.commit()
    counts = {day: (value if value and value.get("total") else None) for day, value in counts.items()}
    days = sorted(set(by_day) | set(counts), reverse=True)
    return {"dates": [{"date": day.isoformat(), "uploads": by_day.get(day, {}), "files": files_by_day.get(day, []),
                       "has_report": day in counts, "matched_counts": counts.get(day)} for day in days]}


def list_dates(db) -> list[dict]:
    """Every business date that has uploads or a saved report, newest first."""
    upload_counts = upload_counts_by_date(db)
    reports = {d for (d,) in db.query(ReconciliationReport.report_date).all()}
    return [
        {"date": d.isoformat(), "uploads": upload_counts.get(d, 0), "has_report": d in reports}
        for d in sorted(set(upload_counts) | reports, reverse=True)
    ]


def backfill_report_uploads(db) -> int:
    """Fill report_uploads for reports saved by older versions."""
    linked = {d for (d,) in db.query(ReportUpload.report_date).distinct().all()}
    added = 0
    for report in db.query(ReconciliationReport).all():
        if report.report_date in linked or not isinstance(report.upload_ids, dict):
            continue
        db.add_all([ReportUpload(report_date=report.report_date, upload_id=uid, role=role)
                    for role, uid in report.upload_ids.items() if uid])
        added += 1
    db.commit()
    return added