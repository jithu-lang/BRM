from __future__ import annotations

import uuid
import logging
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from fastapi import HTTPException
from app.modules.uploads import location as upload_locations
from app.core.cache import invalidate_data
from app.core.config import get_settings
from app.common.dates import row_date
from app.modules.audit import service as audit
from app.modules.sources.repository import ROLE_MODELS, business_dates, rows_for_report_date
from app.modules.uploads.models import SheetColumn, UploadDate, UploadedFile, UploadedSheet
from app.modules.uploads.parsing.roles import ROLE_LABELS

logger = logging.getLogger("brm.uploads")


def store_upload(db, actor, filename: str, content: bytes, fallback_date: date, documents: list[dict],
                 mode: str = "replace") -> dict:
    """Store a file's documents. mode "merge": each new upload also takes the current entries of its
    dates that the file does not repeat (see uploads/merge.py); "replace": the file alone is used."""
    from app.modules.uploads import merge

    if mode not in merge.MODES:
        raise HTTPException(status_code=400, detail="Upload mode must be merge or replace.")
    if not documents:
        raise HTTPException(status_code=400, detail="Could not recognize a supported document header in this file.")
    settings = get_settings()
    settings.upload_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid.uuid4().hex}.{filename.rsplit('.', 1)[-1].lower()}"
    path = settings.upload_dir / stored_name
    try:
        path.write_bytes(content)
        results = []
        for sheet_index, doc in enumerate(documents):
            upload_id = str(uuid.uuid4())
            role = doc["role"]
            # The same entry twice in the file (every business field equal) is stored once.
            records, in_file_duplicates = merge.dedupe_records(role, doc["records"])
            if in_file_duplicates:
                logger.info("upload %s: %s duplicate %s rows dropped", filename, in_file_duplicates, role)
                doc = {**doc, "records": records}
            # One business date per row, using this role's precedence (as report filtering does).
            dates = merge.document_dates(doc, fallback_date)
            primary_date = min(dates)
            # Read the current entries before this upload exists, or it would count as "current".
            carried = merge.rows_to_carry_over(db, doc, fallback_date) if mode == "merge" else []
            duplicates = 0
            if mode == "merge":
                existing, _ = merge.current_rows(db, role, dates)
                duplicates = max(len(existing) - len(carried), 0)
            db.add(UploadedFile(upload_id=upload_id, original_filename=filename, stored_filename=stored_name,
                                file_type=filename.rsplit('.', 1)[-1].lower(), file_size=len(content),
                                uploaded_at=datetime.now(timezone.utc), role=role,
                                report_date=primary_date, uploaded_by=actor.id if actor else None))
            # Flush the parent first so every row and metadata FK has a committed-in-transaction target.
            db.flush()
            for values in doc["records"]:
                db.add(ROLE_MODELS[role](upload_id=upload_id, **values))
            for values in carried:
                db.add(ROLE_MODELS[role](**{**values, "upload_id": upload_id}))
            sheet_specs = doc.get("sheets") or [doc]
            for sheet_index, sheet_spec in enumerate(sheet_specs):
                sheet = UploadedSheet(
                    upload_id=upload_id, sheet_name=sheet_spec["sheet_name"], sheet_index=sheet_index,
                    header_row=sheet_spec["header_row"], columns_json=sheet_spec["columns"],
                )
                db.add(sheet)
                db.flush()
                db.add_all([SheetColumn(sheet_id=sheet.id, column_index=i, column_name=name)
                            for i, name in enumerate(sheet_spec["columns"])])
            db.add_all([UploadDate(upload_id=upload_id, report_date=day, role=role) for day in sorted(dates)])
            results.append({"upload_id": upload_id, "role": role, "role_label": ROLE_LABELS[role],
                            "sheet_name": doc["sheet_name"], "row_count": len(doc["records"]),
                            "mode": mode, "merged_rows": len(carried), "duplicate_rows": duplicates,
                            "duplicates_removed": in_file_duplicates,
                            "report_dates": [d.isoformat() for d in sorted(dates)], "report_date": primary_date.isoformat()})
        db.flush()
        audit.record(db, actor.actor if actor else None, "upload.create", entity_type="file", entity_id=results[0]["upload_id"],
                     meta={"filename": filename, "documents": len(results), "mode": mode,
                           "upload_ids": [r["upload_id"] for r in results]})
        db.commit()
    except Exception:
        db.rollback()
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    invalidate_data()
    report_dates = sorted({day for result in results for day in result["report_dates"]})
    return {**results[0], "documents": results, "report_dates": report_dates,
            "skipped_sheets": [], "file_size": len(content)}


def latest_uploads_for_date(db, day: date) -> dict:
    rows = db.query(UploadDate, UploadedFile).join(UploadedFile, UploadedFile.upload_id == UploadDate.upload_id).filter(
        UploadDate.report_date == day).order_by(UploadedFile.uploaded_at.desc(), UploadedFile.upload_id.desc()).all()
    result = {}
    for link, upload in rows:
        info = {"upload_id": upload.upload_id, "file_name": upload.original_filename,
                "file_size": upload.file_size, "role_label": ROLE_LABELS.get(link.role, link.role)}
        result.setdefault(link.role, info)
        if link.role in ("tmb_bank_statement", "hdfc_bank_statement"):
            result.setdefault("bank_statement", {**info, "role_label": ROLE_LABELS["bank_statement"],
                                                 "source_role": link.role})
    return result


def upload_counts_by_date(db) -> dict:
    from sqlalchemy import func
    rows = db.query(UploadDate.report_date, func.count(UploadDate.id)).group_by(UploadDate.report_date).all()
    return {day: count for day, count in rows}


def upload_preview(db, documents: list[dict], fallback_date: date) -> dict:
    """Collection-mode summary plus, per document, how it relates to the entries already stored
    for its dates (merge_check). The page asks Merge or Replace only when duplicates exist."""
    from app.modules.uploads import merge

    preview = collection_upload_preview(documents, fallback_date)
    checks = [merge.compare(db, doc, fallback_date) for doc in documents]
    preview["merge_check"] = [c for c in checks if c["existing_rows"]]
    preview["has_duplicates"] = any(c["duplicate_rows"] for c in checks)
    return preview


def collection_upload_preview(documents: list[dict], fallback_date: date) -> dict:
    """Summarize collection modes by business date without storing the uploaded file."""
    from collections import Counter, defaultdict

    by_day: dict[date, Counter] = defaultdict(Counter)
    collection_row_count = 0
    other_document_count = 0
    for document in documents:
        if document.get("role") != "collection_sheet":
            other_document_count += 1
            continue
        for row in document.get("records", []):
            day = row_date(row, "collection_sheet") or fallback_date
            mode = str(row.get("collection_mode") or "").strip().lower() or "(blank)"
            by_day[day][mode] += 1
            collection_row_count += 1

    dates = []
    for day, modes in sorted(by_day.items()):
        total = sum(modes.values())
        cheque_rows = sum(count for mode, count in modes.items() if "cheque" in mode)
        dates.append({
            "date": day.isoformat(),
            "total_rows": total,
            "cheque_rows": cheque_rows,
            "mode_counts": dict(modes),
        })
    return {
        "collection_row_count": collection_row_count,
        "other_document_count": other_document_count,
        "dates": dates,
        "cash_only_dates": [day for day in dates if day["total_rows"] and not day["cheque_rows"]],
    }


def exclude_collection_dates(documents: list[dict], excluded_dates: set[date], fallback_date: date | None = None) -> list[dict]:
    """Drop only collection rows belonging to dates the user chose to skip."""
    if not excluded_dates:
        return documents
    retained = []
    for document in documents:
        if document.get("role") != "collection_sheet":
            retained.append(document)
            continue
        rows = [row for row in document.get("records", [])
                if (row_date(row, "collection_sheet") or fallback_date) not in excluded_dates]
        if rows:
            retained.append({**document, "records": rows})
    return retained

def upload_status(db, start: date, end: date, location: str = "") -> dict:
    """Return daily upload state for core files and TMB/HDFC account documents."""
    from app.modules.sources.bank_account_models import HdfcReceiptRow, TmbReceiptRow

    location = location if location in upload_locations.LOCATION_CODES else ""  # ignore unknown names
    core_roles = ("bank_statement", "collection_sheet", "challan_statement", "cig_receipt_sheet")
    roles = [{"key": role, "label": ROLE_LABELS[role]} for role in core_roles]
    roles.extend([{"key": "tmb", "label": "TMB"}, {"key": "hdfc", "label": "HDFC"}])
    rows = (db.query(UploadDate, UploadedFile)
            .join(UploadedFile, UploadedFile.upload_id == UploadDate.upload_id)
            .filter(UploadDate.report_date >= start, UploadDate.report_date <= end)
            .order_by(UploadedFile.uploaded_at.desc(), UploadedFile.upload_id.desc()).all())
    uploaded = {}
    for link, file in rows:
        day = link.report_date.isoformat()
        documents = uploaded.setdefault(day, {})
        if link.role in core_roles:
            # Bank statements cover the full account and apply to every customer location.
            documents.setdefault(link.role, {"uploaded": True, "file_name": file.original_filename})
        elif link.role in ("tmb_receipt", "hdfc_receipt"):
            key = "tmb" if link.role == "tmb_receipt" else "hdfc"
            model = TmbReceiptRow if key == "tmb" else HdfcReceiptRow
            day_start = datetime.combine(link.report_date, datetime.min.time())
            query = db.query(model).filter(model.upload_id == file.upload_id,
                                           model.voucher_date >= day_start,
                                           model.voucher_date < day_start + timedelta(days=1))
            if location:
                has_receipt = any(
                    upload_locations.location_from_text(row.ou_name) == location
                    or upload_locations.location_of(row.ou_name) == location
                    for row in query.all()
                )
            else:
                has_receipt = query.first() is not None
            entry = documents.setdefault(key, {"uploaded": False, "receipt_uploaded": False,
                                                "statement_uploaded": False, "file_name": file.original_filename})
            entry["receipt_uploaded"] = entry["receipt_uploaded"] or has_receipt
            entry["uploaded"] = entry["uploaded"] or has_receipt
        elif link.role in ("tmb_bank_statement", "hdfc_bank_statement"):
            key = "tmb" if link.role == "tmb_bank_statement" else "hdfc"
            entry = documents.setdefault(key, {"uploaded": False, "receipt_uploaded": False,
                                                "statement_uploaded": False, "file_name": file.original_filename})
            entry["statement_uploaded"] = True
            entry["uploaded"] = True

    days = []
    current = start
    while current <= end:
        documents = uploaded.get(current.isoformat(), {})
        days.append({"date": current.isoformat(), "documents": documents,
                     "uploaded_count": sum(bool(documents.get(role, {}).get("uploaded")) for role in core_roles)})
        current += timedelta(days=1)
    result = {"roles": roles, "days": days}
    # Adds the fixed location list. With a location chosen, the receipt file and the collection file
    # count for a day only if they have rows whose customer code starts with that location's prefix.
    return upload_locations.add_locations(db, result, start, end, location or None)


def backfill_upload_metadata(db) -> int:
    count = 0
    changed = False
    files = db.query(UploadedFile).all()
    for upload in files:
        if not upload.role:
            from app.modules.sources.repository import role_of_upload
            upload.role = role_of_upload(db, upload.upload_id)
        if not upload.role:
            continue
        days = business_dates(db, upload.role, upload.upload_id)
        if not days and upload.report_date:
            days = {upload.report_date}
        existing = db.query(UploadDate).filter(UploadDate.upload_id == upload.upload_id).all()
        known = {row.report_date for row in existing}
        for row in existing:
            if row.report_date not in days:
                db.delete(row)
                changed = True
        for day in days - known:
            db.add(UploadDate(upload_id=upload.upload_id, report_date=day, role=upload.role))
            count += 1
            changed = True
    db.commit()
    if changed:
        invalidate_data()
    return count



def upload_rows_for_date(db, upload_id: str, report_date: date) -> dict:
    """Return the imported rows for one upload and one business date."""
    upload = db.query(UploadedFile).filter(UploadedFile.upload_id == upload_id).first()
    if upload is None:
        raise HTTPException(status_code=404, detail="Upload not found.")

    role = upload.role
    model = ROLE_MODELS.get(role)
    if not model:
        from app.modules.sources.repository import role_of_upload
        role = role_of_upload(db, upload_id)
        model = ROLE_MODELS.get(role)
    if not model:
        raise HTTPException(status_code=409, detail="This uploaded file has no readable records.")

    linked_date = db.query(UploadDate.id).filter(
        UploadDate.upload_id == upload_id,
        UploadDate.report_date == report_date,
    ).first()
    if linked_date is None:
        raise HTTPException(status_code=404, detail="This upload has no records for the selected date.")

    rows = rows_for_report_date(db, role, upload_id, report_date)
    if not rows:
        raise HTTPException(status_code=404, detail="No records were found for the selected date.")

    # Use the normalized imported fields for every file type. Internal database identifiers
    # and the bank statement's nested raw_json copy are intentionally excluded.
    columns = [
        column.name for column in model.__table__.columns
        if column.name not in ("id", "upload_id", "raw_json")
    ]
    records = [
        {**{column: getattr(row, column, None) for column in columns}, "row_id": row.id, "source_role": role}
        for row in rows
    ]
    return {
        "upload_id": upload_id,
        "file_name": upload.original_filename,
        "role": role,
        "role_label": ROLE_LABELS.get(role, role),
        "date": report_date.isoformat(),
        "columns": columns,
        "rows": records,
        "row_count": len(records),
    }


def delete_source_row(db, actor, role: str, row_id: int, report_date: date) -> dict:
    """Delete a source entry, rebuild reports that used the file, and enforce manager scope."""
    from app.modules.carry_forward.models import CarryForwardMatch
    from app.modules.reports import service as reports
    from app.modules.reports.models import ReconciliationReport, ReportUpload

    if role not in ROLE_MODELS:
        raise HTTPException(status_code=400, detail="Unknown source module.")
    if getattr(actor, "role", None) == "manager" and role not in {"collection_sheet", "cig_receipt_sheet", "tmb_receipt", "hdfc_receipt"}:
        raise HTTPException(status_code=403, detail="Managers can delete rows only from Collection and Receipt Details.")
    model = ROLE_MODELS[role]
    row = db.query(model).filter(model.id == row_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Source row not found.")
    upload_id = row.upload_id
    report = reports.get_report(db, report_date)
    is_report_source = report is not None and upload_id in (report.upload_ids or {}).values()
    if not is_report_source and row_date(row, role) != report_date:
        raise HTTPException(status_code=404, detail="That row is not part of the selected report date.")
    affected = {day for (day,) in db.query(ReportUpload.report_date).filter(ReportUpload.upload_id == upload_id).distinct()}
    if is_report_source:
        affected.add(report_date)
    target = {"collection_sheet": "collection", "cig_receipt_sheet": "cigarette"}.get(role)
    if target:
        db.query(CarryForwardMatch).filter(CarryForwardMatch.target == target,
                                           CarryForwardMatch.row_id == row_id).delete(synchronize_session=False)
    else:
        db.query(CarryForwardMatch).filter(CarryForwardMatch.evidence_upload_id == upload_id,
                                           CarryForwardMatch.evidence_row_id == row_id).delete(synchronize_session=False)
    db.delete(row)
    db.flush()
    audit.record(db, actor.actor, "source_row.delete", entity_type=f"{role}_row", entity_id=str(row_id),
                 report_date=report_date, meta={"upload_id": upload_id})
    rebuilt, failed = [], []
    for day in sorted(affected):
        saved = db.query(ReconciliationReport).filter(ReconciliationReport.report_date == day).first()
        if saved is None or upload_id not in (saved.upload_ids or {}).values():
            continue
        try:
            reports.run_reconciliation(db, actor.actor, dict(saved.upload_ids), day,
                                       bool((saved.payload or {}).get("rerun")))
            rebuilt.append(day.isoformat())
        except Exception:
            db.rollback()
            logger.exception("Could not rebuild report after deleting source row %s", row_id)
            failed.append(day.isoformat())
    if failed and not rebuilt:
        raise HTTPException(status_code=500, detail="The row could not be deleted because its report could not be rebuilt.")
    if not rebuilt and not failed:
        db.commit()
        invalidate_data()
    return {"deleted": True, "role": role, "row_id": row_id, "rebuilt_dates": rebuilt, "failed_dates": failed}


EDITABLE_SOURCE_FIELDS = {
    "collection_sheet": {"cheque_no"}, "cig_receipt_sheet": {"ins_no"},
    "challan_statement": {"cheque_no"}, "bank_statement": {"remarks", "particulars", "py_no", "chq_no"},
    "tmb_receipt": {"voucher_number", "ref_no", "remarks", "particulars", "instrument_number"},
    "hdfc_receipt": {"voucher_number", "ref_no", "remarks", "particulars", "instrument_number"},
    "tmb_bank_statement": {"chq_no", "remarks", "py_no", "particulars"},
    "hdfc_bank_statement": {"chq_no", "remarks", "py_no", "particulars"},
}


def edit_source_row(db, actor, role: str, row_id: int, report_date: date, field: str, value: str) -> dict:
    """Allow reference-only edits; amount and date fields are never accepted."""
    from app.modules.reports import service as reports
    from app.modules.reports.models import ReconciliationReport, ReportUpload

    if role not in ROLE_MODELS or field not in EDITABLE_SOURCE_FIELDS.get(role, set()):
        raise HTTPException(status_code=400, detail="That field cannot be edited.")
    manager_roles = {"collection_sheet", "cig_receipt_sheet", "tmb_receipt", "hdfc_receipt"}
    if getattr(actor, "role", None) == "manager" and role not in manager_roles:
        raise HTTPException(status_code=403, detail="Managers can edit only Collection and Receipt references.")
    value = (value or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="The reference cannot be empty.")
    model = ROLE_MODELS[role]
    row = db.query(model).filter(model.id == row_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Source row not found.")
    upload_id = row.upload_id
    saved_report = reports.get_report(db, report_date)
    if (saved_report is None or upload_id not in (saved_report.upload_ids or {}).values()) and row_date(row, role) != report_date:
        if row_date(row, role) != report_date:
            raise HTTPException(status_code=404, detail="That row is not part of the selected report date.")
    before = getattr(row, field)
    setattr(row, field, value)
    if field in {"remarks", "particulars", "py_no", "chq_no", "instrument_number", "ref_no", "voucher_number"}:
        raw = dict(getattr(row, "raw_json", None) or {})
        aliases = {field.replace("_", ""), field.lower()}
        keys = [key for key in raw if "".join(ch for ch in str(key).lower() if ch.isalnum()) in aliases]
        for key in keys or [field]:
            raw[key] = value
        row.raw_json = raw
    audit.record(db, actor.actor, "source_row.edit", entity_type=f"{role}_row", entity_id=str(row_id),
                 report_date=report_date, before={field: before}, after={field: value}, meta={"upload_id": upload_id})
    links = db.query(ReportUpload.report_date).filter(ReportUpload.upload_id == upload_id).distinct().all()
    affected = {day for (day,) in links} | {report_date}
    rebuilt = []
    for day in sorted(affected):
        saved = db.query(ReconciliationReport).filter(ReconciliationReport.report_date == day).first()
        if saved is None or upload_id not in (saved.upload_ids or {}).values():
            continue
        reports.run_reconciliation(db, actor.actor, dict(saved.upload_ids), day,
                                   bool((saved.payload or {}).get("rerun")))
        rebuilt.append(day.isoformat())
    if not rebuilt:
        db.commit()
        invalidate_data()
    return {"edited": True, "role": role, "row_id": row_id, "field": field, "rebuilt_dates": rebuilt}


def delete_upload(db, actor, upload_id: str, report_date: date | None = None) -> dict:
    from app.modules.reports.models import ReconciliationReport, ReportUpload
    from app.modules.carry_forward.models import CarryForwardMatch

    upload = db.query(UploadedFile).filter(UploadedFile.upload_id == upload_id).first()
    if upload is None:
        raise HTTPException(status_code=404, detail="Upload not found.")

    role = upload.role
    model = ROLE_MODELS.get(role)
    if not model:
        from app.modules.sources.repository import role_of_upload
        role = role_of_upload(db, upload_id)
        model = ROLE_MODELS.get(role)
    if not model:
        raise HTTPException(status_code=409, detail="This uploaded file cannot be deleted right now.")

    all_rows = db.query(model).filter(model.upload_id == upload_id).all()
    if report_date is None:
        rows_to_remove = all_rows
    else:
        dated_rows_exist = any(row_date(row, role) is not None for row in all_rows)
        if dated_rows_exist:
            rows_to_remove = [row for row in all_rows if row_date(row, role) == report_date]
        elif upload.report_date == report_date:
            rows_to_remove = all_rows
        else:
            rows_to_remove = []
        if not rows_to_remove:
            raise HTTPException(status_code=404, detail="No uploaded records were found for this date.")

    removed_ids = [row.id for row in rows_to_remove]
    # Clear matching state that points at removed source/target rows before deleting them.
    target = {"collection_sheet": "collection", "cig_receipt_sheet": "cigarette"}.get(role)
    if target and removed_ids:
        db.query(CarryForwardMatch).filter(CarryForwardMatch.target == target,
            CarryForwardMatch.row_id.in_(removed_ids)).delete(synchronize_session=False)
    if role in ("bank_statement", "challan_statement") and removed_ids:
        db.query(CarryForwardMatch).filter(CarryForwardMatch.evidence_upload_id == upload_id,
            CarryForwardMatch.evidence_row_id.in_(removed_ids)).delete(synchronize_session=False)
    for row in rows_to_remove:
        db.delete(row)

    db.flush()
    remaining_rows = db.query(model.id).filter(model.upload_id == upload_id).count()
    remaining_business_dates = business_dates(db, role, upload_id)
    if report_date is not None and not remaining_business_dates and remaining_rows:
        # The selected date was the last dated group; undated context can no longer belong to a
        # retained date, so it goes with the last group.
        db.query(model).filter(model.upload_id == upload_id).delete(synchronize_session=False)
        remaining_rows = 0
    # Invalidate only the selected report date, preserving reports for the other dates in a workbook.
    links_query = db.query(ReportUpload).filter(ReportUpload.upload_id == upload_id)
    if report_date is not None:
        links_query = links_query.filter(ReportUpload.report_date == report_date)
    links = links_query.all()
    report_dates = {link.report_date for link in links}
    for link in links:
        db.delete(link)
    for day in report_dates:
        db.query(ReconciliationReport).filter(ReconciliationReport.report_date == day).delete(synchronize_session=False)

    fully_deleted = remaining_rows == 0
    if fully_deleted:
        # Remove any legacy links too, then dependent sheet metadata before its parent.
        all_linked_dates = {day for (day,) in db.query(ReportUpload.report_date).filter(
            ReportUpload.upload_id == upload_id).all()}
        db.query(ReportUpload).filter(ReportUpload.upload_id == upload_id).delete(synchronize_session=False)
        for day in db.query(UploadDate.report_date).filter(UploadDate.upload_id == upload_id).all():
            all_linked_dates.add(day[0])
        for day in all_linked_dates:
            db.query(ReconciliationReport).filter(ReconciliationReport.report_date == day).delete(synchronize_session=False)
        db.query(UploadDate).filter(UploadDate.upload_id == upload_id).delete(synchronize_session=False)
        sheet_ids = [sheet_id for (sheet_id,) in db.query(UploadedSheet.id).filter(UploadedSheet.upload_id == upload_id).all()]
        if sheet_ids:
            db.query(SheetColumn).filter(SheetColumn.sheet_id.in_(sheet_ids)).delete(synchronize_session=False)
        db.query(UploadedSheet).filter(UploadedSheet.upload_id == upload_id).delete(synchronize_session=False)
        db.query(CarryForwardMatch).filter(
            (CarryForwardMatch.row_upload_id == upload_id) | (CarryForwardMatch.evidence_upload_id == upload_id)
        ).delete(synchronize_session=False)
        db.delete(upload)
    elif report_date is not None:
        db.query(UploadDate).filter(UploadDate.upload_id == upload_id,
                                   UploadDate.report_date == report_date).delete(synchronize_session=False)
        upload.report_date = min(remaining_business_dates) if remaining_business_dates else upload.report_date
    else:
        # Whole-file delete, including any rows that lack an explicit business date.
        db.query(UploadDate).filter(UploadDate.upload_id == upload_id).delete(synchronize_session=False)
        sheet_ids = [sheet_id for (sheet_id,) in db.query(UploadedSheet.id).filter(UploadedSheet.upload_id == upload_id).all()]
        if sheet_ids:
            db.query(SheetColumn).filter(SheetColumn.sheet_id.in_(sheet_ids)).delete(synchronize_session=False)
        db.query(UploadedSheet).filter(UploadedSheet.upload_id == upload_id).delete(synchronize_session=False)
        db.query(CarryForwardMatch).filter(
            (CarryForwardMatch.row_upload_id == upload_id) | (CarryForwardMatch.evidence_upload_id == upload_id)
        ).delete(synchronize_session=False)
        db.delete(upload)
        fully_deleted = True

    audit.record(db, actor.actor if actor else None, "upload.delete", entity_type="file", entity_id=upload_id,
                 meta={"filename": upload.original_filename, "invalidated_reports": len(report_dates),
                       "report_date": report_date.isoformat() if report_date else None})
    db.commit()
    remaining_dates = sorted(day.isoformat() for day in business_dates(db, role, upload_id)) if not fully_deleted else []
    others = db.query(UploadedFile.upload_id).filter(UploadedFile.stored_filename == upload.stored_filename).first() if fully_deleted else True
    if fully_deleted and upload.stored_filename and not others:
        try:
            (get_settings().upload_dir / Path(upload.stored_filename).name).unlink(missing_ok=True)
        except OSError:
            pass
    invalidate_data()
    return {"deleted": True, "fully_deleted": fully_deleted, "remaining_dates": remaining_dates,
            "invalidated_reports": len(report_dates)}
