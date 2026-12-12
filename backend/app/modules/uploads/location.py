"""Location support for the upload tracker.

A location is decided by the first three characters of the customer code on each row of the
receipt file (cig_receipt_sheet, column `code`). Challan and bank documents carry no customer
code, so they are shown for every location.

Put this file at app/modules/uploads/locations.py
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date

from app.common.dates import row_date
from app.modules.sources.repository import ROLE_MODELS
from app.modules.uploads.models import UploadDate

RECEIPT_ROLE = "cig_receipt_sheet"
# Documents whose rows carry a customer code, and the column that holds it.
LOCATION_ROLES = {"cig_receipt_sheet": "code", "collection_sheet": "customer_code"}

# location name -> customer-code prefix (first three characters, case-insensitive)
LOCATION_CODES = {
    "Coimbatore": "1UE",
    "Irugur": "3LF",
    "Mettupalayam": "1P6",
    "Sulur": "38I",
    "Tirupur": "1UF",
}
_BY_PREFIX = {prefix: name for name, prefix in LOCATION_CODES.items()}


def location_names() -> list[str]:
    return list(LOCATION_CODES)


def location_of(customer_code) -> str | None:
    return _BY_PREFIX.get(str(customer_code or "").strip().upper()[:3])


def location_from_text(value) -> str | None:
    """Resolve an OUName or descriptive location field to a tracker location."""
    text = str(value or "").strip().casefold()
    if not text:
        return None
    for name, prefix in LOCATION_CODES.items():
        if name.casefold() in text or prefix.casefold() in text:
            return name
    return None


# Column names tried, in order, for the customer code on the TMB / HDFC receipt tables.
# If your table uses another name, add it here.
BANK_CODE_COLUMNS = ("customer_code", "code", "party_code", "outlet_code", "customer_id", "party_id", "account_code")


def bank_code_column(model):
    for name in BANK_CODE_COLUMNS:
        column = getattr(model, name, None)
        if column is not None:
            return column
    return None


def locations_by_day(db, role: str, start: date, end: date) -> dict[date, set[str]]:
    """Which locations have at least one row of this document on each business date in the range."""
    upload_ids = [uid for (uid,) in db.query(UploadDate.upload_id).filter(
        UploadDate.role == role, UploadDate.report_date >= start, UploadDate.report_date <= end).distinct().all()]
    found: dict[date, set[str]] = defaultdict(set)
    model = ROLE_MODELS.get(role)
    if not upload_ids or model is None:
        return found
    field = LOCATION_ROLES[role]
    for i in range(0, len(upload_ids), 200):
        query = db.query(model).filter(model.upload_id.in_(upload_ids[i:i + 200]))
        for row in query.yield_per(2000):
            day = row_date(row, role)
            location = location_of(getattr(row, field, None))
            if day and location and start <= day <= end:
                found[day].add(location)
    return found


def add_locations(db, result: dict, start: date, end: date, location: str | None) -> dict:
    """Add the location list to an upload_status result and, when a location is chosen, keep the
    receipt file and the collection file only on days that have rows for that location."""
    result["locations"] = location_names()
    if location and location not in LOCATION_CODES:
        location = None
    if not location:
        return result
    for role in LOCATION_ROLES:
        by_day = locations_by_day(db, role, start, end)
        for day in result["days"]:
            docs = day["documents"]
            if role in docs and location not in by_day.get(date.fromisoformat(day["date"]), set()):
                docs.pop(role)
                day["uploaded_count"] = max(0, day.get("uploaded_count", 0) - 1)
    return result
