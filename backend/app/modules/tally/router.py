import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy.orm import Session

from app.core.config import get_settings

settings = get_settings()
from app.core.database import get_db
from app.modules.auth.dependencies import any_user, can_edit
from app.modules.tally.models import TallyUpload
from app.modules.tally.parser import parse_workbook

router = APIRouter(prefix="/api/tally", tags=["Tally"])


@router.post("/uploads")
async def upload_tally(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    user=Depends(can_edit),
):
    filename = file.filename or ""
    suffix = Path(filename).suffix.lower()

    if suffix not in (".xlsx", ".xls"):
        raise HTTPException(400, "Only XLSX and XLS files are supported.")

    content = await file.read()

    if len(content) > settings.max_upload_mb * 1024 * 1024:
        raise HTTPException(413, "File exceeds the upload size limit.")

    folder = settings.upload_dir / "tally"
    folder.mkdir(parents=True, exist_ok=True)

    stored_name = f"{uuid.uuid4().hex}{suffix}"
    path = folder / stored_name
    path.write_bytes(content)

    try:
        sheets = parse_workbook(path)
    except Exception as exc:
        path.unlink(missing_ok=True)
        raise HTTPException(400, f"Could not read Tally workbook: {exc}")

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
        raise HTTPException(500, "Could not save Tally upload.")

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


@router.delete("/uploads/{upload_id}")
def delete_tally_upload(
    upload_id: int,
    db: Session = Depends(get_db),
    user=Depends(can_edit),
):
    upload = db.query(TallyUpload).filter(TallyUpload.id == upload_id).first()

    if not upload:
        raise HTTPException(404, "Tally upload not found.")

    path = settings.upload_dir / "tally" / upload.stored_filename

    db.delete(upload)
    db.commit()
    path.unlink(missing_ok=True)

    return {"message": "Tally upload deleted."}
