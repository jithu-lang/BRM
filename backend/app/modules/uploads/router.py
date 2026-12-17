"""Uploads: store / preview files, list, view, download and delete them (one at a time or in bulk).

Parsing a workbook and writing its rows is CPU and database work; the async routes run it in the
thread pool (run_in_threadpool) so one upload never blocks every other request on the worker.
"""
from datetime import date as Date
import asyncio
from typing import List, Optional
import logging
import zipfile
from io import BytesIO
from urllib.parse import quote

import pandas as pd

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from app.core.cache import cached_json
from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import any_user, can_edit
from app.modules.auth.service import CurrentUser
from app.modules.uploads import service
from app.modules.sources.repository import ROLE_MODELS
from app.modules.uploads.models import UploadedFile, UploadedSheet
from app.modules.uploads.parsing.readers import UnnamedBankStatement, read_documents


router = APIRouter(prefix="/api/bank-reconciliation", tags=["Uploads"])
logger = logging.getLogger("brm.uploads")
_upload_slots = asyncio.Semaphore(get_settings().max_concurrent_uploads)


async def upload_slot():
    """Bound simultaneous parsing/storage work within this API worker."""
    await _upload_slots.acquire()
    try:
        yield
    finally:
        _upload_slots.release()


@router.post("/upload")
async def upload_file(request: Request, response: Response, file: UploadFile = File(...), report_date: str = Form(...),
                     role: str = Form(""), exclude_dates: str = Form(""), mode: str = Form("merge"),
                     user: CurrentUser = Depends(can_edit),
                     _=Depends(rate_limit("upload")), _slot=Depends(upload_slot), db=Depends(get_db)):
    # mode: "merge" (default: add to the entries already stored for the file's dates, duplicates once)
    # or "replace" (use this file alone for its dates). See uploads/merge.py.
    name = (file.filename or "upload").replace("\\", "/").split("/")[-1]
    if not name.lower().endswith((".csv", ".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Only CSV, XLSX and XLS files are supported.")
    content = await file.read(get_settings().max_upload_mb * 1024 * 1024 + 1)
    if len(content) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File exceeds the upload size limit.")
    try:
        day = Date.fromisoformat(report_date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid report date. Use YYYY-MM-DD format.") from exc
    try:
        documents = await run_in_threadpool(read_documents, content, name, role or None)
    except UnnamedBankStatement as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except Exception:
        logger.exception("Spreadsheet parsing failed (reference %s)", getattr(request.state, "request_id", "-"))
        raise HTTPException(status_code=400, detail="Could not read this file. Check its format and try again.") from None
    excluded = set()
    for value in filter(None, (item.strip() for item in exclude_dates.split(","))):
        try:
            excluded.add(Date.fromisoformat(value))
        except ValueError:
            raise HTTPException(status_code=400, detail="Excluded dates must use YYYY-MM-DD format.") from None
    documents = service.exclude_collection_dates(documents, excluded, day)
    if not documents:
        raise HTTPException(status_code=400, detail="No records remain to upload after skipping the selected dates.")
    response.headers["Cache-Control"] = "no-store"
    return await run_in_threadpool(service.store_upload, db, user, name, content, day, documents,
                                   (mode or "merge").strip().lower())


@router.post("/upload-preview")
async def preview_upload(file: UploadFile = File(...), report_date: str = Form(...), role: str = Form(""),
                        _: CurrentUser = Depends(can_edit), __=Depends(rate_limit("read")), db=Depends(get_db)):
    """Read a file without storing it: collection modes per date, and how each document compares
    with the entries already stored for its dates (duplicates -> the page asks Merge or Replace)."""
    name = (file.filename or "upload").replace("\\", "/").split("/")[-1]
    if not name.lower().endswith((".csv", ".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Only CSV, XLSX and XLS files are supported.")
    content = await file.read(get_settings().max_upload_mb * 1024 * 1024 + 1)
    if len(content) > get_settings().max_upload_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File exceeds the upload size limit.")
    try:
        day = Date.fromisoformat(report_date)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid report date. Use YYYY-MM-DD format.") from None
    try:
        documents = await run_in_threadpool(read_documents, content, name, role or None)
    except UnnamedBankStatement as exc:
        # A Tally workbook can have a "Cheque in Hand Book" sheet whose columns
        # overlap the bank statement detector. Identify valid Tally workbooks
        # before surfacing the missing-bank error so the shared Upload button
        # can route them to the Tally importer.
        tally = await run_in_threadpool(_tally_summary, content, name)
        if tally:
            return tally
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except Exception:
        raise HTTPException(status_code=400, detail="Could not read this file. Check its format and try again.") from None
    if not documents:
        # Not a reconciliation document: is it a Tally Cheque in Hand workbook? Then the page sends
        # it to /api/tally/uploads (one Upload button for every kind of file).
        tally = await run_in_threadpool(_tally_summary, content, name)
        if tally:
            return tally
        raise HTTPException(status_code=400, detail="Could not recognize a supported document header in this file.")
    return await run_in_threadpool(service.upload_preview, db, documents, day)


def _tally_summary(content: bytes, name: str) -> Optional[dict]:

    if not name.lower().endswith((".xlsx", ".xls")):
        return None
    from app.modules.tally.parser import parse_workbook
    try:
        sheets = parse_workbook(BytesIO(content))
    except Exception:
        return None
    return {"kind": "tally", "sheets": len(sheets), "transactions": sum(int(s.get("transaction_count") or 0) for s in sheets)}


@router.get("/restore/latest-uploads")
def latest_uploads(request: Request, date: str, _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")), db=Depends(get_db)):
    try:
        day = Date.fromisoformat(date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format.") from exc
    return cached_json(request, f"uploads:{day}", lambda: {"date": day.isoformat(), "uploads": service.latest_uploads_for_date(db, day)})


def _day(value: Optional[str], name: str = "Date") -> Optional[Date]:
    if not value:
        return None
    try:
        return Date.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{name} must use YYYY-MM-DD format.") from None


# Declared before /uploads/{upload_id} so "history" is not taken for an upload id.
@router.get("/uploads/history")
def upload_history(request: Request, start: Optional[str] = None, end: Optional[str] = None,
                   _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")), db=Depends(get_db)):
    """Uploaded files and matched counts of every report date, in one call (Upload page list)."""
    from app.modules.reports.service import upload_history as build_history
    start_day, end_day = _day(start, "Start"), _day(end, "End")
    return cached_json(request, f"upload-history:v2:{start_day}:{end_day}",
                       lambda: build_history(db, start_day, end_day))


class UploadItem(BaseModel):
    upload_id: str = Field(..., min_length=1, max_length=100)
    date: str  # YYYY-MM-DD: the business date whose records are meant


class BulkUploadRequest(BaseModel):
    items: List[UploadItem] = Field(..., min_length=1, max_length=200)


@router.post("/uploads/bulk-delete")
def bulk_delete_uploads(payload: BulkUploadRequest, response: Response, user: CurrentUser = Depends(can_edit),
                        __=Depends(rate_limit("delete_upload")), db=Depends(get_db)):
    """Delete several (upload, date) record sets in one request. Each item succeeds or fails on its own."""
    response.headers["Cache-Control"] = "no-store"
    results, invalidated = [], 0
    for item in payload.items:
        day = _day(item.date)
        try:
            outcome = service.delete_upload(db, user, item.upload_id, day)
            invalidated += int(outcome.get("invalidated_reports") or 0)
            results.append({"upload_id": item.upload_id, "date": item.date, "deleted": True, **outcome})
        except HTTPException as exc:
            db.rollback()
            results.append({"upload_id": item.upload_id, "date": item.date, "deleted": False, "error": exc.detail})
    deleted = sum(1 for r in results if r["deleted"])
    return {"deleted": deleted, "failed": len(results) - deleted, "invalidated_reports": invalidated, "results": results}


def _excel_bytes(data: dict) -> bytes:
    frame = pd.DataFrame(data["rows"], columns=data["columns"])
    output = BytesIO()
    with pd.ExcelWriter(output, engine="openpyxl") as writer:
        frame.to_excel(writer, index=False, sheet_name="Records")
    return output.getvalue()


def _excel_name(day: Date, role_label: str) -> str:
    role_name = "".join(character if character.isalnum() else "_" for character in role_label).strip("_")
    return f"{day.isoformat()}_{role_name}.xlsx"


@router.post("/uploads/bulk-download")
def bulk_download_uploads(payload: BulkUploadRequest, _: CurrentUser = Depends(any_user),
                          __=Depends(rate_limit("read")), db=Depends(get_db)):
    """One .zip holding an Excel file of each selected (upload, date) record set."""
    archive = BytesIO()
    used: set[str] = set()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for item in payload.items:
            day = _day(item.date)
            data = service.upload_rows_for_date(db, item.upload_id, day)
            name = _excel_name(day, data["role_label"])
            stem, n = name[:-5], 2
            while name in used:  # two files of the same type on one date
                name, n = f"{stem}_{n}.xlsx", n + 1
            used.add(name)
            bundle.writestr(name, _excel_bytes(data))
    filename = "uploaded_records.zip"
    headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}", "Cache-Control": "no-store"}
    return Response(content=archive.getvalue(), media_type="application/zip", headers=headers)


@router.get("/uploads/{upload_id}")
def upload_detail(upload_id: str, _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")), db=Depends(get_db)):
    upload = db.query(UploadedFile).filter(UploadedFile.upload_id == upload_id).first()
    if upload is None:
        raise HTTPException(status_code=404, detail="Upload not found.")
    sheets = db.query(UploadedSheet).filter(UploadedSheet.upload_id == upload_id).all()
    row_model = ROLE_MODELS.get(upload.role)
    details = []
    for sheet in sheets:
        row_count = db.query(row_model.id).filter(row_model.upload_id == upload_id,
                                                   row_model.sheet_name == sheet.sheet_name).count() if row_model else 0
        details.append({"sheet_name": sheet.sheet_name, "header_row": sheet.header_row, "row_count": row_count})
    return {"upload_id": upload.upload_id, "file_name": upload.original_filename, "file_size": upload.file_size,
            "role": upload.role, "sheets": details}


@router.get("/uploads/{upload_id}/rows")
def upload_rows(upload_id: str, date: str, _: CurrentUser = Depends(any_user),
                __=Depends(rate_limit("read")), db=Depends(get_db)):
    try:
        day = Date.fromisoformat(date)
    except ValueError:
        raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format.") from None
    data = service.upload_rows_for_date(db, upload_id, day)
    return jsonable_encoder(data)


@router.get("/uploads/{upload_id}/download")
def download_upload_rows(upload_id: str, date: str, _: CurrentUser = Depends(any_user),
                         __=Depends(rate_limit("read")), db=Depends(get_db)):
    try:
        day = Date.fromisoformat(date)
    except ValueError:
        raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format.") from None

    data = service.upload_rows_for_date(db, upload_id, day)
    filename = _excel_name(day, data["role_label"])
    headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"}
    return StreamingResponse(
        BytesIO(_excel_bytes(data)),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )


@router.delete("/uploads/{upload_id}")
def remove_upload(upload_id: str, date: Optional[str] = None, user: CurrentUser = Depends(can_edit),
                  __=Depends(rate_limit("delete_upload")), db=Depends(get_db)):
    day = None
    if date:
        try:
            day = Date.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format.") from None
    return service.delete_upload(db, user, upload_id, day)


@router.delete("/rows/{role}/{row_id}")
def remove_source_row(role: str, row_id: int, report_date: str, response: Response,
                      user: CurrentUser = Depends(can_edit), __=Depends(rate_limit("delete_upload")), db=Depends(get_db)):
    try:
        day = Date.fromisoformat(report_date)
    except ValueError:
        raise HTTPException(status_code=400, detail="Report date must use YYYY-MM-DD format.") from None
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return service.delete_source_row(db, user, role, row_id, day)


class SourceRowEditRequest(BaseModel):
    report_date: str
    field: str
    value: str


@router.patch("/rows/{role}/{row_id}")
def edit_source_row(role: str, row_id: int, payload: SourceRowEditRequest, response: Response,
                    user: CurrentUser = Depends(can_edit), __=Depends(rate_limit("reconcile")), db=Depends(get_db)):
    try:
        day = Date.fromisoformat(payload.report_date)
    except ValueError:
        raise HTTPException(status_code=400, detail="Report date must use YYYY-MM-DD format.") from None
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return service.edit_source_row(db, user, role, row_id, day, payload.field, payload.value)
@router.get("/upload-status")
def upload_status(request: Request, start: str, end: str, location: Optional[str] = None,
                  _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")), db=Depends(get_db)):
    try:
        start_day, end_day = Date.fromisoformat(start), Date.fromisoformat(end)
    except ValueError:
        raise HTTPException(status_code=400, detail="Start and end must use YYYY-MM-DD format.") from None
    if end_day < start_day or (end_day - start_day).days > 30:
        raise HTTPException(status_code=400, detail="Choose a date range of no more than 31 days.")
    location = (location or "").strip()
    key = f"upload-status:v2:{start_day.isoformat()}:{end_day.isoformat()}:{location or 'all'}"
    return cached_json(request, key, lambda: service.upload_status(db, start_day, end_day, location))
