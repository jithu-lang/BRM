"""Tally Cheque in Hand workbooks: upload (parsed off the event loop), list, download, delete."""
import uuid
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.core.cache import cached_json, invalidate_data
from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limit import rate_limit
from app.modules.auth.dependencies import any_user, can_edit
from app.modules.tally.models import TallyUpload
from app.modules.tally.matching import match_transactions
from app.modules.tally.parser import parse_workbook

settings = get_settings()

router = APIRouter(prefix="/api/tally", tags=["Tally"])


@router.post("/uploads")
async def upload_tally(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user=Depends(can_edit),
    _=Depends(rate_limit("upload")),
):
    filename = (file.filename or "").replace("\\", "/").split("/")[-1]
    suffix = Path(filename).suffix.lower()

    if suffix not in (".xlsx", ".xls"):
        raise HTTPException(400, "Only XLSX and XLS files are supported.")

    limit = settings.max_upload_mb * 1024 * 1024
    content = await file.read(limit + 1)  # never read more than the limit into memory

    if len(content) > limit:
        raise HTTPException(413, "File exceeds the upload size limit.")

    folder = settings.upload_dir / "tally"
    folder.mkdir(parents=True, exist_ok=True)

    stored_name = f"{uuid.uuid4().hex}{suffix}"
    path = folder / stored_name
    path.write_bytes(content)

    try:
        sheets = await run_in_threadpool(parse_workbook, path)  # CPU work: keep the server responsive
    except Exception as exc:
        path.unlink(missing_ok=True)
        raise HTTPException(400, f"Could not read Tally workbook: {exc}") from None

    upload = TallyUpload(
        original_filename=filename,
        stored_filename=stored_name,
        uploaded_by=getattr(user, "id", None),
        sheets=sheets,
    )

    try:
        db.add(upload)
        db.commit()
        db.refresh(upload)
    except Exception:
        db.rollback()
        path.unlink(missing_ok=True)
        raise HTTPException(500, "Could not save Tally upload.") from None
    invalidate_data()

    return {
        "id": upload.id,
        "filename": upload.original_filename,
        "sheets": upload.sheets,
        "uploaded_at": upload.uploaded_at,
    }


@router.get("/uploads")
def list_tally_uploads(
    db: Session = Depends(get_db),
    user=Depends(any_user),
):
    uploads = (
        db.query(TallyUpload)
        .order_by(TallyUpload.uploaded_at.desc())
        .all()
    )

    return [
        {
            "id": item.id,
            "filename": item.original_filename,
            "sheets": item.sheets,
            "uploaded_at": item.uploaded_at,
        }
        for item in uploads
    ]


@router.get("/uploads/{upload_id}/matches")
def tally_matches(upload_id: int, request: Request, sheet: str = "", db: Session = Depends(get_db),
                  user=Depends(any_user), _=Depends(rate_limit("read"))):
    """Receipt vouchers of one Tally sheet with their instrument number, the bank statement line
    they match and that line's collection number / BRT (see tally/matching.py)."""
    upload = db.query(TallyUpload).filter(TallyUpload.id == upload_id).first()
    if not upload:
        raise HTTPException(404, "Tally upload not found.")
    sheets = upload.sheets or []
    chosen = next((s for s in sheets if s.get("sheet_name") == sheet), sheets[0] if sheets else None)
    if chosen is None:
        return {"rows": [], "summary": {}}
    return cached_json(request, f"tally-matches:v1:{upload_id}:{chosen.get('sheet_name')}",
                       lambda: {"sheet_name": chosen.get("sheet_name"), **match_transactions(db, chosen.get("transactions") or [])})


@router.get("/uploads/{upload_id}/download")
def download_tally_upload(upload_id: int, db: Session = Depends(get_db), user=Depends(any_user),
                          _=Depends(rate_limit("read"))):
    upload = db.query(TallyUpload).filter(TallyUpload.id == upload_id).first()
    path = settings.upload_dir / "tally" / upload.stored_filename if upload else None
    if not upload or not path.exists():
        raise HTTPException(404, "Tally upload not found.")
    return FileResponse(path, filename=upload.original_filename,
                        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(upload.original_filename)}"})


@router.delete("/uploads/{upload_id}")
def delete_tally_upload(
    upload_id: int,
    db: Session = Depends(get_db),
    user=Depends(can_edit),
    _=Depends(rate_limit("delete_upload")),
):
    upload = db.query(TallyUpload).filter(TallyUpload.id == upload_id).first()

    if not upload:
        raise HTTPException(404, "Tally upload not found.")

    path = settings.upload_dir / "tally" / upload.stored_filename

    db.delete(upload)
    db.commit()
    path.unlink(missing_ok=True)
    invalidate_data()

    return {"message": "Tally upload deleted."}
