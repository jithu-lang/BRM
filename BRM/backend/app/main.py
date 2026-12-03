from __future__ import annotations

import logging
import os
import threading
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import pandas as pd
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, Response
from fastapi.middleware.cors import CORSMiddleware

from app.db import (
    SessionLocal,
    UploadedFile,
    UploadedSheet,
    SheetColumn,
    ReconciliationReport,
    create_tables,
    check_database_connection,
)
from app.router.reconciliation import router as reconciliation_router
from app.services.report_store import dates_for_upload, latest_uploads_for_date, parse_report_date
from app.services.role_import import ROLE_MODELS, UploadFormatError, detect_and_extract



logger = logging.getLogger("bank_reconciliation")
BASE_DIR = Path(__file__).resolve().parent.parent
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", str(BASE_DIR / "uploads")))
if not UPLOAD_DIR.is_absolute():
    UPLOAD_DIR = BASE_DIR / UPLOAD_DIR
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
ALLOWED_EXTENSIONS = {".csv", ".xlsx", ".xls"}
MAX_FILE_SIZE = max(1, int(os.getenv("MAX_UPLOAD_MB", "50"))) * 1024 * 1024
HEADER_SCAN_ROWS = 50
MAX_CONCURRENT_UPLOADS = max(1, int(os.getenv("MAX_CONCURRENT_UPLOADS", "4")))
UPLOAD_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT_UPLOADS)
UPLOAD_ROLES = {
    "bank_statement": "Bank Statement",
    "collection_sheet": "Collection File",
    "challan_statement": "Challan File",
    "cig_receipt_sheet": "Cigarette Receipts",
}



@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting Bank Reconciliation API")
    check_database_connection()
    create_tables()
    logger.info("CORS allowed origins: %s", ", ".join(CORS_ORIGINS))
    yield
    logger.info("Shutting down Bank Reconciliation API")



app = FastAPI(title="Avensons Bank Reconciliation Module", lifespan=lifespan)
# ---------------------------------------------------------------------------
# CORS / hosting. The web app is served from http://115.240.211.197/ and calls this API from the
# browser, so that origin must be allowed. Override with CORS_ORIGINS (comma separated) in .env.
# ---------------------------------------------------------------------------
PUBLIC_HOST = os.getenv("PUBLIC_HOST", "115.240.211.197")
DEFAULT_CORS_ORIGINS = [
    f"http://{PUBLIC_HOST}",  # browsers omit the default port 80 in the Origin header
    f"http://{PUBLIC_HOST}:80",
    f"https://{PUBLIC_HOST}",
    f"http://{PUBLIC_HOST}:8080",
    f"http://{PUBLIC_HOST}:5173",
    f"http://{PUBLIC_HOST}:4173",
    "http://127.0.0.1:5174",
    "http://localhost:5173", "http://127.0.0.1:5173",
    "http://localhost:4173", "http://127.0.0.1:4173",
]


def _cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS")
    if not raw:
        return DEFAULT_CORS_ORIGINS
    return [item.strip().rstrip("/") for item in raw.split(",") if item.strip()]


CORS_ORIGINS = _cors_origins()
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_origin_regex=os.getenv("CORS_ORIGIN_REGEX") or None,  # optional, e.g. a whole LAN range
    allow_credentials="*" not in CORS_ORIGINS,  # a wildcard origin cannot be combined with credentials
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
    max_age=600,
)
if os.getenv("ALLOWED_HOSTS"):  # optional Host-header allow list, e.g. "115.240.211.197,localhost"
    from starlette.middleware.trustedhost import TrustedHostMiddleware

    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[h.strip() for h in os.getenv("ALLOWED_HOSTS").split(",") if h.strip()])
app.include_router(reconciliation_router)



@app.get("/api/health")
def health():
    return {"status": "API is running"}



@app.get("/api/health/database")
def database_health():
    try:
        check_database_connection()
        return {"status": "healthy", "database": "connected"}
    except Exception as exc:
        logger.exception("Database health check failed")
        raise HTTPException(status_code=503, detail="Database connection failed") from exc



def clean_header(value):
    if value is None or pd.isna(value):
        return None
    text = str(value).strip()
    if not text or text.lower().startswith("unnamed:"):
        return None
    return text



def detect_header_row(raw_df, max_scan_rows=HEADER_SCAN_ROWS):
    if raw_df is None or raw_df.empty:
        return None
    best_row, best_score = None, float("-inf")
    for row_index in range(min(len(raw_df), max_scan_rows)):
        row = raw_df.iloc[row_index].tolist()
        cleaned = [clean_header(value) for value in row]
        non_empty = [value for value in cleaned if value is not None]
        if len(non_empty) < 2:
            continue
        unique_count = len(set(non_empty))
        original = [value for value in row if value is not None and not pd.isna(value)]
        text_count = sum(isinstance(value, str) and bool(value.strip()) for value in original)
        numeric_count = sum(isinstance(value, (int, float)) and not isinstance(value, bool) for value in original)
        score = len(non_empty) + unique_count + text_count * 2 - numeric_count * 2
        score -= (len(non_empty) - unique_count) * 2
        if original and numeric_count / len(original) > 0.5:
            score -= 10
        score -= row_index * 0.1
        if score > best_score:
            best_row, best_score = row_index, score
    return best_row



def extract_columns_from_header(raw_df, header_index):
    if header_index is None:
        return []
    columns = []
    for index, value in enumerate(raw_df.iloc[header_index].tolist()):
        name = clean_header(value)
        if name:
            columns.append({"column_index": index, "column_name": name})
    return columns



def read_csv_preview(file_path):
    last_exception = None
    for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return pd.read_csv(
                file_path, header=None, dtype=object, nrows=HEADER_SCAN_ROWS,
                encoding=encoding, sep=None, engine="python", on_bad_lines="error",
            )
        except UnicodeDecodeError as exc:
            last_exception = exc
        except pd.errors.EmptyDataError as exc:
            raise ValueError("The CSV file contains no data.") from exc
        except pd.errors.ParserError as exc:
            last_exception = exc
    raise ValueError(f"Could not parse CSV file: {last_exception}")



def extract_csv_columns(file_path):
    raw = read_csv_preview(file_path)
    header_index = detect_header_row(raw)
    return [{
        "sheet_name": "CSV", "sheet_index": 0,
        "header_row": header_index + 1 if header_index is not None else None,
        "columns": extract_columns_from_header(raw, header_index),
    }]



def extract_excel_sheets(file_path):
    workbook = pd.ExcelFile(file_path)
    results = []
    for sheet_index, sheet_name in enumerate(workbook.sheet_names):
        raw = pd.read_excel(file_path, sheet_name=sheet_name, header=None, dtype=object, nrows=HEADER_SCAN_ROWS)
        header_index = detect_header_row(raw)
        results.append({
            "sheet_name": sheet_name,
            "sheet_index": sheet_index,
            "header_row": header_index + 1 if header_index is not None else None,
            "columns": extract_columns_from_header(raw, header_index),
        })
    return results



def save_upload_file(upload_file: UploadFile, destination: Path) -> int:
    """Stream the upload to disk in bounded chunks and reject oversized files."""
    total_size = 0
    try:
        with destination.open("wb") as output_file:
            while True:
                chunk = upload_file.file.read(1024 * 1024)
                if not chunk:
                    break
                total_size += len(chunk)
                if total_size > MAX_FILE_SIZE:
                    raise HTTPException(status_code=413, detail=f"File exceeds the {MAX_FILE_SIZE // (1024 * 1024)} MB upload limit.")
                output_file.write(chunk)
        if total_size == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")
        return total_size
    except Exception:
        destination.unlink(missing_ok=True)
        raise



def _role_for_upload(db, upload_id: str) -> str | None:
    for role, model in ROLE_MODELS.items():
        if db.query(model.id).filter(model.upload_id == upload_id).first():
            return role
    return None



@app.post("/api/bank-reconciliation/upload")
def upload_file(role: str | None = Form(None), report_date: str | None = Form(None), file: UploadFile = File(...)):
    """Store a source document and associate its rows with their business dates.

    `role` is optional: when omitted (or "auto") the document type is recognised from the file's
    column headers, so the four files can be uploaded in any order and are saved to their own table.
    """
    if role in ("", "auto"):
        role = None
    if role is not None and role not in UPLOAD_ROLES:
        raise HTTPException(status_code=400, detail="Invalid upload role. Choose one of the four required file types.")
    if not UPLOAD_SEMAPHORE.acquire(timeout=30):
        raise HTTPException(status_code=503, detail="Upload capacity is busy. Retry shortly.")

    try:
        day = parse_report_date(report_date)
    except HTTPException:
        UPLOAD_SEMAPHORE.release()
        raise
    original_filename = file.filename or "uploaded_file"
    extension = Path(original_filename).suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        UPLOAD_SEMAPHORE.release()
        raise HTTPException(status_code=400, detail="Only CSV, XLSX and XLS files are supported.")


    upload_id = str(uuid.uuid4())
    stored_filename = f"{upload_id}{extension}"
    # A workbook can cover multiple business dates, so its physical location is
    # independent of the date selected when the user uploaded it.
    day_dir = UPLOAD_DIR / "source-files"
    day_dir.mkdir(parents=True, exist_ok=True)
    file_path = day_dir / stored_filename
    db = None
    try:
        db = SessionLocal()
        file_size = save_upload_file(file, file_path)
        try:
            metadata = extract_csv_columns(file_path) if extension == ".csv" else extract_excel_sheets(file_path)
        except Exception as exc:
            raise UploadFormatError(f"Could not read {original_filename}. Make sure it is a valid CSV, XLSX or XLS file.") from exc
        role, role_rows = detect_and_extract(file_path.read_bytes(), original_filename, role)

        role_date_fields = {
            "bank_statement": ("statement_date", "value_date"),
            "collection_sheet": ("collection_date",),
            "challan_statement": ("cheque_date",),
            "cig_receipt_sheet": ("vr_date", "ref_date", "ins_date"),
        }
        row_dates = {
            value.date() if hasattr(value, "date") and not isinstance(value, type(day)) else value
            for record in role_rows
            for field in role_date_fields.get(role, ())
            if (value := record.get(field)) is not None
        }
        # The legacy column is singular; use the business date when there is
        # one and let row dates drive multi-date visibility/reconciliation.
        stored_report_date = min(row_dates) if row_dates else day
        uploaded_file = UploadedFile(
            upload_id=upload_id,
            original_filename=original_filename,
            stored_filename=stored_filename,
            file_type=extension.lstrip("."),
            file_size=file_size,
            role=role,
            report_date=stored_report_date,
        )
        db.add(uploaded_file)
        db.flush()
        # Sheet metadata and row records are committed as one transaction.
        for sheet in metadata:
            db_sheet = UploadedSheet(
                upload_id=upload_id,
                sheet_name=sheet["sheet_name"],
                sheet_index=sheet["sheet_index"],
                header_row=sheet["header_row"],
                columns_json=[col["column_name"] for col in sheet["columns"]],
            )
            db.add(db_sheet)
            db.flush()
            db.add_all([
                SheetColumn(sheet_id=db_sheet.id, column_index=col["column_index"], column_name=col["column_name"])
                for col in sheet["columns"]
            ])
        # Bulk inserts reduce DB round trips for large sheets.
        db.bulk_insert_mappings(ROLE_MODELS[role], [{**record, "upload_id": upload_id} for record in role_rows])
        db.commit()
        return {
            "upload_id": upload_id,
            "role": role,
            "role_label": UPLOAD_ROLES[role],
            "original_filename": original_filename,
            "stored_filename": stored_filename,
            "report_date": stored_report_date.isoformat(),
            "report_dates": [value.isoformat() for value in sorted(row_dates)] or [day.isoformat()],
            "file_size": file_size,
            "row_count": len(role_rows),
            "message": f"{UPLOAD_ROLES[role]} uploaded successfully.",
        }
    except HTTPException:
        if db is not None:
            db.rollback()
        file_path.unlink(missing_ok=True)
        raise
    except UploadFormatError as exc:  # wrong / unreadable format: a clear 400, not a server error
        if db is not None:
            db.rollback()
        file_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        if db is not None:
            db.rollback()
        file_path.unlink(missing_ok=True)
        logger.exception("Upload processing failed (role=%s filename=%s)", role, original_filename)
        raise HTTPException(status_code=500, detail="Upload processing or database persistence failed.") from exc
    finally:
        if db is not None:
            db.close()
        try:
            file.file.close()
        finally:
            UPLOAD_SEMAPHORE.release()



@app.get("/api/bank-reconciliation/uploads/{upload_id}")
def get_upload_details(upload_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        uploaded_file = db.query(UploadedFile).filter(UploadedFile.upload_id == upload_id).first()
        if not uploaded_file:
            raise HTTPException(status_code=404, detail="Upload not found.")
        role = uploaded_file.role or _role_for_upload(db, upload_id)
        sheets = db.query(UploadedSheet).filter(UploadedSheet.upload_id == upload_id).order_by(UploadedSheet.sheet_index).all()
        return {
            "upload_id": upload_id,
            "role": role,
            "role_label": UPLOAD_ROLES.get(role),
            "filename": uploaded_file.original_filename,
            "file_type": uploaded_file.file_type,
            "file_size": uploaded_file.file_size,
            "report_date": uploaded_file.report_date.isoformat() if uploaded_file.report_date else None,
            "sheets": [
                {"sheet_name": sheet.sheet_name, "sheet_index": sheet.sheet_index,
                 "header_row": sheet.header_row, "columns": sheet.columns_json}
                for sheet in sheets
            ],
        }
    finally:
        db.close()


@app.delete("/api/bank-reconciliation/uploads/{upload_id}")
def delete_upload(upload_id: str, response: Response):
    """Delete one source document, its imported rows, and reports built from it."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    db = SessionLocal()
    try:
        uploaded_file = db.query(UploadedFile).filter(UploadedFile.upload_id == upload_id).first()
        if uploaded_file is None:
            raise HTTPException(status_code=404, detail="Upload not found.")

        affected_dates = dates_for_upload(db, uploaded_file)
        role = uploaded_file.role or _role_for_upload(db, upload_id)
        if role in ROLE_MODELS:
            db.query(ROLE_MODELS[role]).filter(ROLE_MODELS[role].upload_id == upload_id).delete(synchronize_session=False)

        sheet_ids = [row.id for row in db.query(UploadedSheet.id).filter(UploadedSheet.upload_id == upload_id).all()]
        if sheet_ids:
            db.query(SheetColumn).filter(SheetColumn.sheet_id.in_(sheet_ids)).delete(synchronize_session=False)
        db.query(UploadedSheet).filter(UploadedSheet.upload_id == upload_id).delete(synchronize_session=False)

        # A report is a snapshot of all four uploads. Any report that used this
        # file is no longer valid, including reports for other dates in a workbook.
        invalid_reports = []
        for report in db.query(ReconciliationReport).all():
            ids = report.upload_ids if isinstance(report.upload_ids, dict) else {}
            if upload_id in ids.values():
                invalid_reports.append(report.report_date)
                db.delete(report)

        stored_filename = uploaded_file.stored_filename
        db.delete(uploaded_file)
        db.commit()

        # Older versions placed files inside date folders; newer uploads use
        # source-files. The generated stored filename is unique to this upload.
        try:
            for candidate in UPLOAD_DIR.rglob(stored_filename):
                if candidate.is_file():
                    candidate.unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not locate/remove stored upload file: %s", stored_filename)
        return {
            "upload_id": upload_id,
            "deleted": True,
            "affected_dates": sorted(day.isoformat() for day in affected_dates | set(invalid_reports)),
            "invalidated_reports": len(invalid_reports),
            "message": "Uploaded document deleted. Reconciliation reports that used it were cleared.",
        }
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        logger.exception("Upload deletion failed (upload_id=%s)", upload_id)
        raise HTTPException(status_code=500, detail="Could not delete the uploaded document.") from None
    finally:
        db.close()



@app.get("/api/bank-reconciliation/restore/latest-uploads")
def restore_latest_uploads(response: Response, date: str | None = None):
    """Newest upload per document type whose rows belong to the requested date."""
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    day = parse_report_date(date)
    db = SessionLocal()
    try:
        return {"date": day.isoformat(), "uploads": latest_uploads_for_date(db, day)}
    finally:
        db.close()


if __name__ == "__main__":
    # python -m app.main   (or: uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers)
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host=os.getenv("HOST", "0.0.0.0"),  # listen on every interface so other machines can reach it
        port=int(os.getenv("PORT", "8000")),
        proxy_headers=True,
        forwarded_allow_ips=os.getenv("FORWARDED_ALLOW_IPS", "*"),
        workers=max(1, int(os.getenv("WEB_WORKERS", "1"))),
    )
