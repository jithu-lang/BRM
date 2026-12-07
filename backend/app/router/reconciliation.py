"""Four-file reconciliation endpoints backed by persisted upload rows."""
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Dict, Literal, Optional

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.db import ReconciliationReport, SessionLocal, UploadedFile, UploadedSheet
from app.services.report_store import get_report, latest_uploads_for_date, list_dates, parse_report_date, rows_for_report_date, save_report
from app.services.role_import import ROLE_MODELS, collection_details_from_rows, to_reconciliation_records
from app.services.four_sheet_reconciliation import reconcile_four_sheets


router = APIRouter(prefix="/api/bank-reconciliation", tags=["Four-file reconciliation"])
REQUIRED_ROLES = {
    "bank_statement": "Bank Statement",
    "collection_sheet": "Collection File",
    "challan_statement": "Challan File",
    "cig_receipt_sheet": "Cigarette Receipts",
}


class ReconcileRequest(BaseModel):
    upload_ids: Dict[str, str] = Field(..., min_length=1)  # any subset of the four roles
    report_date: Optional[str] = None  # YYYY-MM-DD business date to reconcile


def _database_upload(db, upload_id: str, expected_role: str) -> dict:
    uploaded_file = db.query(UploadedFile).filter(UploadedFile.upload_id == upload_id).first()
    if uploaded_file is None:
        raise HTTPException(status_code=404, detail=f"Upload ID not found: {upload_id}")
    # Prefer the role stored on the upload record. Fall back to imported-row
    # detection for older records created before upload role metadata existed.
    actual_role = uploaded_file.role
    if not actual_role:
        for role, model in ROLE_MODELS.items():
            if db.query(model.id).filter(model.upload_id == upload_id).first():
                actual_role = role
                break
    if actual_role != expected_role:
        raise HTTPException(status_code=400, detail=f"Selected upload is not a {REQUIRED_ROLES[expected_role]} file.")
    return {
        "original_filename": uploaded_file.original_filename,
        "file_size": uploaded_file.file_size,
        "report_date": uploaded_file.report_date,
    }


def _run(payload: ReconcileRequest, response: Response, rerun: bool, last_edit: Optional[dict] = None,
         redo_edit: Optional[dict] = None) -> dict:
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    # Each file is shown under its own category even when the others are not uploaded yet.
    present = [role for role in REQUIRED_ROLES if payload.upload_ids.get(role)]
    if not present:
        raise HTTPException(status_code=400, detail="Upload at least one file first.")
    missing_roles = [role for role in REQUIRED_ROLES if role not in present]

    db = SessionLocal()
    try:
        selected, parsed, stored_rows = {}, {}, {}
        for role in present:
            selected[role] = _database_upload(db, payload.upload_ids[role], role)
        # A source workbook may span several business dates. Its rows are
        # partitioned below, so the upload's original storage date is irrelevant.
        report_date = parse_report_date(payload.report_date, default_today=False)
        if report_date is None:
            report_date = parse_report_date(None)
        for role, label in REQUIRED_ROLES.items():
            if role not in present:  # not uploaded: empty input, shown as Pending where it is needed
                stored_rows[role] = []
                parsed[role] = {"file_name": "", "sheets": []}
                continue
            upload_id = payload.upload_ids[role]
            model = ROLE_MODELS[role]
            rows = db.query(model).filter(model.upload_id == upload_id).order_by(model.id).all()
            rows = rows_for_report_date(rows, role, report_date)
            if role == "collection_sheet":
                rows = [row for row in rows if "cheque" in str(getattr(row, "collection_mode", "") or "").strip().lower()]
            stored_rows[role] = rows  # may be empty (e.g. no cheque rows on this day)
            records = to_reconciliation_records(role, rows)
            grouped: dict[str, list[dict]] = {}
            for source_row, record in zip(rows, records):
                grouped.setdefault(source_row.sheet_name or "Sheet", []).append(record)
            parsed[role] = {
                "file_name": selected[role]["original_filename"],
                "sheets": [
                    {"sheet_name": name, "records": sheet_records, "row_count": len(sheet_records)}
                    for name, sheet_records in grouped.items()
                ],
            }

        sheet_info = None
        if stored_rows["collection_sheet"]:
            sheet_info = (
                db.query(UploadedSheet)
                .filter(
                    UploadedSheet.upload_id == payload.upload_ids["collection_sheet"],
                    UploadedSheet.sheet_name == stored_rows["collection_sheet"][0].sheet_name,
                )
                .first()
            )
        # Rerun re-validates the unmatched entries against the previously uploaded
        # documents (bank statement dates, challan cheque dates) held in the database.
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
        try:
            reconciliation = reconcile_four_sheets(
                bank=parsed["bank_statement"],
                challan=parsed["challan_statement"],
                collection=parsed["collection_sheet"],
                cig_receipt=parsed["cig_receipt_sheet"],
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
                role: {
                    "file_name": selected[role]["original_filename"],
                    "role_label": REQUIRED_ROLES[role],
                    "upload_id": payload.upload_ids[role],
                }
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
        # Persist so the report is still there after a page refresh.
        save_report(db, report_date, dict(payload.upload_ids), result)
        return result
    finally:
        db.close()


class CarryEditRequest(BaseModel):
    report_date: str
    target: Literal["collection", "cigarette"]  # collection row, or cigarette register row
    row_id: int
    cheque_no: str  # corrected cheque / instrument reference
    amount: float  # corrected collected amount (collection row) or Debit amount (register row)


class UndoRequest(BaseModel):
    report_date: str


def _set_row_values(db, upload_ids: dict, target: str, row_id: int, cheque_no, amount) -> dict:
    """Write the reference and amount of one stored row; returns what was there before."""
    role = "collection_sheet" if target == "collection" else "cig_receipt_sheet"
    model = ROLE_MODELS[role]
    row = db.query(model).filter(model.id == row_id, model.upload_id == upload_ids.get(role)).first()
    if row is None:
        raise HTTPException(status_code=404, detail="That row is not part of this report's files.")
    value = None if amount is None else Decimal(str(round(float(amount), 2)))
    if target == "collection":
        before = {"cheque_no": row.cheque_no, "amount": float(row.collected_amount) if row.collected_amount is not None else None}
        row.cheque_no, row.collected_amount = cheque_no, value
        label = " · ".join(str(x) for x in (row.customer_name, row.doc_number) if x)
    else:
        before = {"cheque_no": row.ins_no, "amount": float(row.debit) if row.debit is not None else None}
        row.ins_no, row.debit = cheque_no, value
        label = " · ".join(str(x) for x in (row.name, row.vr_no) if x)
    db.commit()
    return {"before": before, "label": label}


def _saved_report(db, day):
    report = get_report(db, day)
    if report is None:
        raise HTTPException(status_code=404, detail="No saved report for this date. Reconcile first.")
    return report


@router.post("/carry-forward/edit")
def edit_carry_forward_entry(payload: CarryEditRequest, response: Response):
    """Correct a typo in a carry forward entry, re-run the matching and save the report.

    Only the most recent correction is kept for undo.
    """
    day = parse_report_date(payload.report_date)
    cheque_no = payload.cheque_no.strip()
    if not cheque_no:
        raise HTTPException(status_code=400, detail="The cheque / instrument reference cannot be empty.")
    if not payload.amount or payload.amount <= 0:
        raise HTTPException(status_code=400, detail="Enter an amount greater than zero.")
    db = SessionLocal()
    try:
        report = _saved_report(db, day)
        upload_ids = dict(report.upload_ids)
        rerun = bool((report.payload or {}).get("rerun"))  # keep the Rerun validation applied
        done = _set_row_values(db, upload_ids, payload.target, payload.row_id, cheque_no, payload.amount)
    finally:
        db.close()
    last_edit = {
        "target": payload.target, "row_id": payload.row_id, "label": done["label"],
        "before": done["before"], "after": {"cheque_no": cheque_no, "amount": round(payload.amount, 2)},
        "at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        return _run(ReconcileRequest(upload_ids=upload_ids, report_date=day.isoformat()), response, rerun, last_edit)
    except Exception:
        db = SessionLocal()
        try:
            _set_row_values(db, upload_ids, payload.target, payload.row_id, done["before"]["cheque_no"], done["before"]["amount"])
        finally:
            db.close()
        raise


@router.post("/carry-forward/undo")
def undo_carry_forward_edit(payload: UndoRequest, response: Response):
    """Undo the last correction (available once), then re-run the matching and save."""
    day = parse_report_date(payload.report_date)
    db = SessionLocal()
    try:
        report = _saved_report(db, day)
        last = (report.payload or {}).get("last_edit")
        if not last:
            raise HTTPException(status_code=400, detail="There is no correction to undo.")
        upload_ids = dict(report.upload_ids)
        rerun = bool((report.payload or {}).get("rerun"))
        _set_row_values(db, upload_ids, last["target"], last["row_id"], last["before"]["cheque_no"], last["before"]["amount"])
    finally:
        db.close()
    return _run(ReconcileRequest(upload_ids=upload_ids, report_date=day.isoformat()), response, rerun, None, redo_edit=last)


@router.post("/carry-forward/redo")
def redo_carry_forward_edit(payload: UndoRequest, response: Response):
    """Re-apply the correction that was just undone, then re-run the matching and save."""
    day = parse_report_date(payload.report_date)
    db = SessionLocal()
    try:
        report = _saved_report(db, day)
        redo = (report.payload or {}).get("redo_edit")
        if not redo:
            raise HTTPException(status_code=400, detail="There is no undone correction to redo.")
        upload_ids = dict(report.upload_ids)
        rerun = bool((report.payload or {}).get("rerun"))
        _set_row_values(db, upload_ids, redo["target"], redo["row_id"], redo["after"]["cheque_no"], redo["after"]["amount"])
    finally:
        db.close()
    return _run(ReconcileRequest(upload_ids=upload_ids, report_date=day.isoformat()), response, rerun, redo, None)



@router.get("/carry-forward/imported/all")
def imported_carry_forward_all(response: Response):
    """Return every imported Carry Forward row, independent of reconciliation uploads."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        rows = db.execute(text("""
            SELECT id, transaction_date_parsed, remarks, credit
            FROM carry_forward_import
            WHERE transaction_date_parsed IS NOT NULL
            ORDER BY transaction_date_parsed DESC, id ASC
        """)).mappings().all()
        return {"entries": [
            {"id": row["id"], "date": row["transaction_date_parsed"].isoformat(),
             "remarks": row["remarks"] or "", "credit": row["credit"] or ""}
            for row in rows
        ]}
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="Could not read carry_forward_import. Check that the table and transaction_date_parsed column exist."
        ) from exc
    finally:
        db.close()


@router.get("/carry-forward/all-sources")
def carry_forward_all_sources(response: Response):
    """Return historical imported entries and reconciliation-generated Carry Forward entries."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        rows = db.execute(text("""
            SELECT id, transaction_date_parsed, remarks, credit
            FROM carry_forward_import
            WHERE transaction_date_parsed IS NOT NULL
            ORDER BY transaction_date_parsed DESC, id ASC
        """)).mappings().all()
        imported_entries = [
            {"id": row["id"], "date": row["transaction_date_parsed"].isoformat(),
             "remarks": row["remarks"] or "", "credit": row["credit"] or ""}
            for row in rows
        ]
        reports = db.query(ReconciliationReport).all()
        return {
            "imported_entries": imported_entries,
            "reconciliation_dates": collect_carry_forward(reports),
        }
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="Could not load both Carry Forward sources. Check carry_forward_import and the saved reconciliation reports."
        ) from exc
    finally:
        db.close()


def collect_carry_forward(reports) -> list[dict]:
    """Unmatched entries of every saved report, grouped by report date (newest first).

    Read-only: nothing is re-matched. It applies the same tests the Carry Forward page uses
    for a single date -- a collection row whose bank_particulars.matched is False, and a
    cigarette entry that is neither bank-matched nor pending.
    """
    out = []
    for report in sorted(reports, key=lambda r: r.report_date, reverse=True):
        payload = report.payload or {}
        rows = (payload.get("collection_details") or {}).get("rows") or []
        entries = (payload.get("cigarette_details") or {}).get("entries") or []
        carry_rows = [r for r in rows if (r.get("bank_particulars") or {}).get("matched") is False]
        carry_entries = [e for e in entries if not e.get("bank_matched") and not e.get("pending")]
        if not carry_rows and not carry_entries:
            continue
        # Collection rows that a carried cigarette entry points to (they supply outlet / bill details).
        wanted = {rid for e in carry_entries for rid in (e.get("collection_row_ids") or [])}
        out.append({
            "date": report.report_date.isoformat(),
            "reconciled_at": report.reconciled_at.isoformat() if report.reconciled_at else None,
            "collection_rows": carry_rows,
            "linked_rows": [r for r in rows if r.get("id") in wanted],
            "cigarette_entries": carry_entries,
        })
    return out


@router.get("/carry-forward/all")
def carry_forward_all(response: Response):
    """Carry Forward entries of every saved date (the 'All Dates' view). Read-only."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        return {"dates": collect_carry_forward(db.query(ReconciliationReport).all())}
    finally:
        db.close()


@router.post("/rerun-carry-forward/all")
def rerun_carry_forward_all(response: Response):
    """Rerun saved Carry Forward reports independently for every eligible database date.

    A date is eligible only when it already has unmatched Carry Forward entries and
    its saved report references all four original source uploads. Each date is committed
    separately by _run, so one failure cannot roll back or overwrite another date.
    """
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        reports = (
            db.query(ReconciliationReport)
            .order_by(ReconciliationReport.report_date.desc())
            .all()
        )
        reports_by_date = {report.report_date: report for report in reports}
        targets = []
        skipped = []
        # Include every business date represented in the database, not merely
        # dates with a currently uploaded file or a saved report.
        for stored_day in list_dates(db):
            day = date.fromisoformat(stored_day["date"])
            report = reports_by_date.get(day)
            if report is None:
                skipped.append({
                    "date": day.isoformat(),
                    "reason": "No saved reconciliation report exists for this date.",
                })
                continue
            payload = report.payload or {}
            collection_rows = (payload.get("collection_details") or {}).get("rows") or []
            cigarette_entries = (payload.get("cigarette_details") or {}).get("entries") or []
            has_carry = any(
                (row.get("bank_particulars") or {}).get("matched") is False
                for row in collection_rows
            ) or any(
                not entry.get("bank_matched") and not entry.get("pending")
                for entry in cigarette_entries
            )
            if not has_carry:
                skipped.append({
                    "date": day.isoformat(),
                    "reason": "No unmatched Carry Forward entries to rerun.",
                })
                continue

            upload_ids = report.upload_ids or {}
            missing = [role for role in REQUIRED_ROLES if not upload_ids.get(role)]
            if missing:
                skipped.append({
                    "date": report.report_date.isoformat(),
                    "reason": "Missing saved source uploads: " + ", ".join(REQUIRED_ROLES[r] for r in missing),
                })
                continue

            # Verify that every saved upload still exists and belongs to its expected role.
            invalid = None
            for role in REQUIRED_ROLES:
                try:
                    _database_upload(db, upload_ids[role], role)
                except HTTPException as exc:
                    invalid = exc.detail
                    break
            if invalid:
                skipped.append({"date": report.report_date.isoformat(), "reason": str(invalid)})
                continue
            targets.append((report.report_date.isoformat(), dict(upload_ids)))
    finally:
        db.close()

    processed = []
    failed = []
    for day, upload_ids in targets:
        try:
            result = _run(
                ReconcileRequest(upload_ids=upload_ids, report_date=day),
                Response(),
                rerun=True,
            )
            collection_rows = (result.get("collection_details") or {}).get("rows") or []
            cigarette_entries = (result.get("cigarette_details") or {}).get("entries") or []
            remaining_collection = sum(
                1 for row in collection_rows
                if (row.get("bank_particulars") or {}).get("matched") is False
            )
            remaining_cigarette = sum(
                1 for entry in cigarette_entries
                if not entry.get("bank_matched") and not entry.get("pending")
            )
            processed.append({
                "date": day,
                "remaining_collection": remaining_collection,
                "remaining_cigarette": remaining_cigarette,
            })
        except Exception as exc:
            # _run saves only after successful reconciliation; a failed date keeps its old report.
            failed.append({"date": day, "reason": str(getattr(exc, "detail", None) or exc)})

    return {
        "processed": processed,
        "skipped": skipped,
        "failed": failed,
        "processed_count": len(processed),
        "skipped_count": len(skipped),
        "failed_count": len(failed),
    }


@router.get("/state")
def saved_state(response: Response, date: Optional[str] = None):
    """Everything stored for one date: its uploads and its saved reconciliation report."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    day = parse_report_date(date)
    db = SessionLocal()
    try:
        report = get_report(db, day)
        return {
            "date": day.isoformat(),
            "uploads": latest_uploads_for_date(db, day),
            "report": report.payload if report else None,
            "reconciled_at": report.reconciled_at.isoformat() if report and report.reconciled_at else None,
            "report_upload_ids": report.upload_ids if report else None,
        }
    finally:
        db.close()


@router.get("/dates")
def stored_dates(response: Response):
    """Dates that have uploads or reports, newest first (feeds the date filter)."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        return {"dates": list_dates(db)}
    finally:
        db.close()


@router.post("/reconcile-four-files")
def reconcile_four_files(payload: ReconcileRequest, response: Response):
    return _run(payload, response, rerun=False)


@router.post("/rerun-carry-forward")
def rerun_carry_forward(payload: ReconcileRequest, response: Response):
    """Re-validate the carry forward (unmatched) entries against the uploaded documents."""
    return _run(payload, response, rerun=True)