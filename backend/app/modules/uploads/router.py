from datetime import date as Date
import asyncio
from typing import Optional
import logging
from io import BytesIO
from urllib.parse import quote

import pandas as pd

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from app.core.cache import cached_json
from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import admin_only, any_user, can_edit
from app.modules.auth.service import CurrentUser
from app.modules.uploads import service
from app.modules.sources.repository import ROLE_MODELS
from app.modules.uploads.models import UploadedFile, UploadedSheet
from app.modules.uploads.parsing.readers import read_documents
from typing import Optional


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
                     role: str = Form(""), user: CurrentUser = Depends(can_edit), _=Depends(rate_limit("upload")),
                     _slot=Depends(upload_slot), db=Depends(get_db)):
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
         documents = read_documents(content, name, role or None)
    except Exception:
        logger.exception("Spreadsheet parsing failed (reference %s)", getattr(request.state, "request_id", "-"))
        raise HTTPException(status_code=400, detail="Could not read this file. Check its format and try again.") from None
    response.headers["Cache-Control"] = "no-store"
    return service.store_upload(db, user, name, content, day, documents)


@router.get("/restore/latest-uploads")
def latest_uploads(request: Request, date: str, _: CurrentUser = Depends(any_user), __=Depends(rate_limit("read")), db=Depends(get_db)):
    try:
        day = Date.fromisoformat(date)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format.") from exc
    return cached_json(request, f"uploads:{day}", lambda: {"date": day.isoformat(), "uploads": service.latest_uploads_for_date(db, day)})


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
    frame = pd.DataFrame(data["rows"], columns=data["columns"])
    output = BytesIO()
    with pd.ExcelWriter(output, engine="openpyxl") as writer:
        frame.to_excel(writer, index=False, sheet_name="Records")
    output.seek(0)

    role_name = "".join(
        character if character.isalnum() else "_" for character in data["role_label"]
    ).strip("_")
    filename = f"{day.isoformat()}_{role_name}.xlsx"
    headers = {"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"}
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=headers,
    )


@router.delete("/uploads/{upload_id}")
def remove_upload(upload_id: str, date: Optional[str] = None, user: CurrentUser = Depends(admin_only),
                  __=Depends(rate_limit("delete_upload")), db=Depends(get_db)):
    day = None
    if date:
        try:
            day = Date.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Date must use YYYY-MM-DD format.") from None
    return service.delete_upload(db, user, upload_id, day)
from typing import Optional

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
