"""Merge or replace when a document is uploaded for dates that already have entries of that type.

The current entries of a (document type, date) are the rows of the latest upload of that type
linked to the date. A new upload becomes the latest for its dates, so:

  replace  the new file alone is used for those dates (the older upload stays stored and listed,
           and is still the current one for any other dates it covers)
  merge    the new upload also gets a copy of the current entries of those dates, except the ones
           the new file repeats; nothing is counted twice and nothing is lost

Duplicates are compared on every business field of the row (not row number, sheet name or the raw
cell copy). An entry is kept once: identical rows inside one file are read once (dedupe_records),
and in a merge an existing entry the new file repeats, or that is already kept, is not copied again.

The upload page asks Merge or Replace only when duplicates were found; otherwise it merges
without asking (the new entries are simply added).
"""
from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from app.common.dates import ROLE_DATE_FIELDS
from app.modules.sources.repository import ROLE_MODELS, rows_for_report_date
from app.modules.uploads.models import UploadDate, UploadedFile
from app.modules.uploads.parsing.roles import ROLE_LABELS

MODES = ("merge", "replace")
_AMOUNT = re.compile(r"^-?\d[\d,]*(\.\d+)?$")
_NOT_COMPARED = {"id", "upload_id", "row_number", "sheet_name", "raw_json"}


def document_dates(doc: dict, fallback: date) -> set[date]:
    """Business dates of a parsed document (same rule store_upload uses for its date links)."""
    days: set[date] = set()
    for values in doc["records"]:
        for field in ROLE_DATE_FIELDS[doc["role"]]:
            value = values.get(field)
            if value:
                days.add(value.date() if isinstance(value, datetime) else value)
                break
    return days or {fallback}


def _norm(value) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time() == datetime.min.time() else value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, (int, float, Decimal)):
        try:
            return f"{Decimal(str(value)):.2f}"
        except InvalidOperation:
            return str(value)
    text = " ".join(str(value).split()).lower()
    # "1,500.00" in a text column and 1500 in a numeric one are the same amount. Leading zeros
    # (cheque numbers such as 000123) are kept, so they are not read as amounts.
    if _AMOUNT.match(text) and not (len(text) > 1 and text.startswith("0") and text[1] != "."):
        try:
            return f"{Decimal(text.replace(',', '')):.2f}"
        except InvalidOperation:
            pass
    return text


def compared_fields(role: str, records: list[dict]) -> list[str]:
    columns = {column.name for column in ROLE_MODELS[role].__table__.columns}
    present = {key for record in records for key in record}
    return sorted((columns & present) - _NOT_COMPARED)


def record_key(values: dict, fields: list[str]) -> tuple:
    return tuple(_norm(values.get(field)) for field in fields)


def row_key(row, fields: list[str]) -> tuple:
    return tuple(_norm(getattr(row, field, None)) for field in fields)


def dedupe_records(role: str, records: list[dict]) -> tuple[list[dict], int]:
    """The file's rows with identical entries (every business field equal) kept once, in file
    order; and how many copies were dropped."""
    if not records:
        return records, 0
    fields = compared_fields(role, records)
    seen: set[tuple] = set()
    kept: list[dict] = []
    for values in records:
        key = record_key(values, fields)
        if key in seen:
            continue
        seen.add(key)
        kept.append(values)
    return kept, len(records) - len(kept)


def current_uploads(db, role: str, days: set[date]) -> dict[date, UploadedFile]:
    """date -> latest upload of this document type linked to it."""
    if not days:
        return {}
    links = (db.query(UploadDate, UploadedFile)
             .join(UploadedFile, UploadedFile.upload_id == UploadDate.upload_id)
             .filter(UploadDate.role == role, UploadDate.report_date.in_(sorted(days)))
             .order_by(UploadedFile.uploaded_at.desc(), UploadedFile.upload_id.desc())
             .all())
    latest: dict[date, UploadedFile] = {}
    for link, upload in links:
        latest.setdefault(link.report_date, upload)
    return latest


def current_rows(db, role: str, days: set[date]) -> tuple[list, list[UploadedFile]]:
    """Current entries of this document type for the given dates (each row once), and their uploads."""
    latest = current_uploads(db, role, days)
    rows: dict[tuple, object] = {}
    for day, upload in sorted(latest.items()):
        for row in rows_for_report_date(db, role, upload.upload_id, day):
            rows.setdefault((upload.upload_id, row.id), row)
    uploads = list({u.upload_id: u for u in latest.values()}.values())
    return list(rows.values()), uploads


def compare(db, doc: dict, fallback: date) -> dict:
    """How a parsed document relates to the current entries of its dates."""
    role = doc["role"]
    days = document_dates(doc, fallback)
    existing, uploads = current_rows(db, role, days)
    records, in_file = dedupe_records(role, doc["records"])
    fields = compared_fields(role, records)
    new_keys = {record_key(r, fields) for r in records}
    duplicates = sum(1 for row in existing if row_key(row, fields) in new_keys)
    return {
        "role": role,
        "role_label": ROLE_LABELS.get(role, role),
        "sheet_name": doc.get("sheet_name"),
        "dates": [d.isoformat() for d in sorted(days)],
        "existing_files": [u.original_filename for u in uploads],
        "existing_rows": len(existing),
        "new_rows": len(records),
        "duplicate_rows": duplicates,
        "duplicates_in_file": in_file,
        "added_rows": max(len(records) - duplicates, 0),
    }


def rows_to_carry_over(db, doc: dict, fallback: date) -> list[dict]:
    """Merge: the current entries of the document's dates that the new file does not repeat,
    as plain column dicts ready to store under the new upload."""
    role = doc["role"]
    days = document_dates(doc, fallback)
    existing, _ = current_rows(db, role, days)
    if not existing:
        return []
    fields = compared_fields(role, doc["records"])
    seen = {record_key(r, fields) for r in doc["records"]}  # the new file's entries are kept from it
    columns = [c.name for c in ROLE_MODELS[role].__table__.columns if c.name not in ("id", "upload_id")]
    kept = []
    for row in existing:
        key = row_key(row, fields)
        if key in seen:
            continue  # the new file repeats this entry, or it is already kept: one copy only
        seen.add(key)
        kept.append({name: getattr(row, name, None) for name in columns})
    return kept
