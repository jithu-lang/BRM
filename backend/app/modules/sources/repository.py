"""Reading imported rows. The business-date filter runs in SQL (uses the upload + date indexes)
instead of loading every row of an upload into Python."""
from __future__ import annotations

from datetime import date

from sqlalchemy import Date, cast, func, or_

from app.common.dates import ROLE_DATE_FIELDS
from app.modules.sources.models import BankStatementRow, ChallanRow, CigaretteReceiptRow, CollectionRow
from app.modules.sources.bank_account_models import (
    HdfcBankStatementRow, HdfcReceiptRow, TmbBankStatementRow, TmbReceiptRow,
)
ROLE_MODELS = {
    "bank_statement": BankStatementRow,
    "collection_sheet": CollectionRow,
    "challan_statement": ChallanRow,
    "cig_receipt_sheet": CigaretteReceiptRow,
    "tmb_receipt": TmbReceiptRow,
    "hdfc_receipt": HdfcReceiptRow,
    "tmb_bank_statement": TmbBankStatementRow,
    "hdfc_bank_statement": HdfcBankStatementRow,
}


def _date_expression(model, role: str):
    """SQL for the row's business date: the first non-empty date field, as a DATE."""
    columns = [getattr(model, field) for field in ROLE_DATE_FIELDS[role] if hasattr(model, field)]
    as_dates = [col if isinstance(col.type, Date) else cast(col, Date) for col in columns]
    return as_dates[0] if len(as_dates) == 1 else func.coalesce(*as_dates)


def rows_for_upload(db, role: str, upload_id: str) -> list:
    model = ROLE_MODELS[role]
    return db.query(model).filter(model.upload_id == upload_id).order_by(model.id).all()


def rows_for_report_date(db, role: str, upload_id: str, day: date) -> list:
    """One day's rows of an upload. Undated rows stay in as shared context, and an upload whose
    rows carry no dates at all is returned whole (same rules as before)."""
    model = ROLE_MODELS[role]
    day_expr = _date_expression(model, role)
    has_dates = db.query(model.id).filter(model.upload_id == upload_id, day_expr.isnot(None)).first() is not None
    query = db.query(model).filter(model.upload_id == upload_id)
    if has_dates:
        query = query.filter(or_(day_expr == day, day_expr.is_(None)))
    return query.order_by(model.id).all()


def count_for_report_date(db, role: str, upload_id: str, day: date) -> int:
    """len(rows_for_report_date(...)) as one COUNT query, without loading the rows."""
    model = ROLE_MODELS[role]
    day_expr = _date_expression(model, role)
    has_dates = db.query(model.id).filter(model.upload_id == upload_id, day_expr.isnot(None)).first() is not None
    query = db.query(func.count(model.id)).filter(model.upload_id == upload_id)
    if has_dates:
        query = query.filter(or_(day_expr == day, day_expr.is_(None)))
    return int(query.scalar() or 0)


def business_dates(db, role: str, upload_id: str) -> set[date]:
    """Distinct business dates found in an upload's rows."""
    model = ROLE_MODELS[role]
    day_expr = _date_expression(model, role)
    return {
        value for (value,) in db.query(day_expr).filter(model.upload_id == upload_id, day_expr.isnot(None)).distinct()
    }


def role_of_upload(db, upload_id: str) -> str | None:
    for role, model in ROLE_MODELS.items():
        if db.query(model.id).filter(model.upload_id == upload_id).first():
            return role
    return None