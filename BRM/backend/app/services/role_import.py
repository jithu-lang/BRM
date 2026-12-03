"""Role-specific spreadsheet imports and database-row adapters."""
from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal
from typing import Any

import pandas as pd

from app.db import BankStatementRow, ChallanRow, CigaretteReceiptRow, CollectionRow
from app.services.four_sheet_reconciliation import _frame_from_header, _read_raw_sheets, money, normalize_header


ROLE_MODELS = {
    "bank_statement": BankStatementRow,
    "collection_sheet": CollectionRow,
    "challan_statement": ChallanRow,
    "cig_receipt_sheet": CigaretteReceiptRow,
}

ROLE_HEADERS = {
    "bank_statement": {
        "statement_date": ["date", "transaction date"],
        "value_date": ["value date"],
        "chq_no": ["chq", "chq no", "cheque no", "cheque number"],
        "remarks": ["remarks", "remark", "narration"],
        "debit": ["debit", "debit amount"],
        "credit": ["credit", "credit amount"],
        "balance": ["balance", "closing balance"],
        "py_no": ["py no", "py number", "payment no"],
        "particulars": ["particulars", "particular"],
    },
    "collection_sheet": {
        "collection_date": ["collection date"],
        "collection_number": ["collection number", "collection no"],
        "collection_source": ["collection source"],
        "collection_salesman_user": ["collection salesman user"],
        "customer_code": ["customer code", "customer id"],
        "customer_name": ["customer name"],
        "beat": ["beat"],
        "salesman_code": ["salesman code"],
        "salesman_name": ["salesman name"],
        "salesman_type": ["salesman type"],
        "doc_date": ["doc date", "document date"],
        "doc_type": ["doc type", "document type"],
        "doc_number": ["doc number", "doc no", "document number", "document no"],
        "manual_series_no": ["manual series no", "manual series number"],
        "payment_mode": ["payment mode"],
        "cash_invoice": ["cash invoice"],
        "doc_amount": ["doc amount", "document amount"],
        "discount_amount": ["discount amount"],
        "collected_amount": ["collected amount"],
        "collection_mode": ["collection mode"],
        "retail_finance_provider": ["retail finance provider"],
        "utr_number": ["utr number", "utr no"],
        "total_collection_in_collection_no": ["total collection in collection no"],
        "status": ["status"],
        "cheque_no": ["cheque no", "cheque number"],
        "cheque_date": ["cheque date"],
        "bank": ["bank"],
        "branch": ["branch"],
        "deposited_bank": ["deposited bank"],
        "bank_transfer_no": ["bank transfer no", "bank transfer number"],
        "transfer_type": ["transfer type"],
        "transfer_amount": ["transfer amount"],
        "transfer_date": ["transfer date"],
        "transfer_bank": ["transfer bank"],
        "transfer_remarks": ["transfer remarks"],
        "collection_creation_date": ["collection creation date"],
    },
    "challan_statement": {
        "serial_no": ["s no", "s no.", "serial no", "serial number"],
        "cheque_no": ["cheque no", "cheque number"],
        "cheque_date": ["cheque date"],
        "bank": ["bank"],
        "cheque_amount": ["cheque amount", "amount"],
    },
    "cig_receipt_sheet": {
        "vr_no": ["vr no", "vr number"],
        "vr_date": ["vr dt", "vr date"],
        "voucher_type": ["type", "voucher type"],
        "ref_no": ["ref no", "reference no", "reference number"],
        "ref_date": ["ref dt", "reference date"],
        "code": ["code"],
        "name": ["name"],
        "debit": ["debit"],
        "credit": ["credit"],
        "vr_narration": ["vr narration", "voucher narration"],
        "detail_narration": ["detail narration"],
        "ins_no": ["ins no", "instrument no", "instrument number"],
        "ins_date": ["ins dt", "ins date", "instrument date"],
        "ins_amount": ["ins amount", "instrument amount"],
    },
}

NUMERIC_FIELDS = {
    "credit", "debit", "balance", "doc_amount", "discount_amount",
    "collected_amount", "total_collection_in_collection_no", "transfer_amount",
    "cheque_amount", "ins_amount",
}
DATE_FIELDS = {
    "statement_date", "value_date", "collection_date", "doc_date", "cheque_date",
    "transfer_date", "collection_creation_date", "vr_date", "ref_date", "ins_date",
}
MIN_HEADER_MATCHES = {
    "bank_statement": 4,
    "collection_sheet": 10,
    "challan_statement": 4,
    "cig_receipt_sheet": 8,
}
COLLECTION_FOOTER_FIELDS = ("customer_name", "collection_number", "doc_number")
NON_DATA_KEYS = {"sheet_name", "row_number", "raw_json", "statement_day"}


def _is_collection_footer(*values: Any) -> bool:
    return any(
        str(value or "").strip().lower().startswith(("total", "grand total"))
        for value in values
    )


def is_collection_footer_row(row: Any) -> bool:
    return _is_collection_footer(
        *(getattr(row, field, None) for field in COLLECTION_FOOTER_FIELDS)
    )


def _cell_value(value: Any, field: str) -> Any:
    if value is None or (not isinstance(value, (list, tuple, dict)) and pd.isna(value)):
        return None
    if field in NUMERIC_FIELDS:
        number = money(value)
        return None if number == 0 and str(value).strip() in {"", "-", "—"} else number
    if field in DATE_FIELDS:
        if isinstance(value, (datetime, date, pd.Timestamp)):
            return pd.Timestamp(value).to_pydatetime()
        text = str(value).strip()
        if not text or text.lower() in {"nan", "nat", "none"}:
            return None
        parsed = pd.to_datetime(text, errors="coerce", dayfirst=True)
        return None if pd.isna(parsed) else pd.Timestamp(parsed).to_pydatetime()
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    text = str(value).strip()
    return text if text and text.lower() not in {"nan", "nat", "none"} else None


def _json_value(value: Any) -> Any:
    """Convert any spreadsheet cell to a JSON-safe value for display."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, (datetime, date, pd.Timestamp)):
        stamp = pd.Timestamp(value)
        if stamp.hour == stamp.minute == stamp.second == 0:
            return stamp.strftime("%d/%m/%Y")
        return stamp.strftime("%d/%m/%Y %H:%M:%S")
    if isinstance(value, Decimal):
        value = float(value)
    if hasattr(value, "item") and not isinstance(value, (str, bytes)):
        try:
            value = value.item()
        except (ValueError, AttributeError):
            pass
    if isinstance(value, float):
        return int(value) if value.is_integer() else value
    if isinstance(value, (int, bool)):
        return value
    text = str(value).strip()
    return text if text and text.lower() not in {"nan", "nat", "none"} else None


def _raw_row_json(row: Any, columns: list[str]) -> dict:
    """Every column of the uploaded bank sheet, in sheet order (header -> value)."""
    out: dict[str, Any] = {}
    for index, column in enumerate(columns):
        value = _json_value(row[column])
        if str(column).startswith("blank_"):
            if value is None:
                continue  # unnamed, empty column: nothing to show
            label = f"Column {index + 1}"
        else:
            label = str(column)
        out[label] = value
    return out


class UploadFormatError(ValueError):
    """The uploaded file is unreadable or its headers match none of the four expected formats."""


ROLE_LABELS = {
    "bank_statement": "Bank Statement",
    "collection_sheet": "Collection File",
    "challan_statement": "Challan File",
    "cig_receipt_sheet": "Cigarette Receipts",
}


def read_sheets(contents: bytes, filename: str) -> list:
    """Read every sheet once (as raw frames) so detection and extraction can share them."""
    try:
        return list(_read_raw_sheets(contents, filename))
    except Exception as exc:  # corrupt / password protected / not really a spreadsheet
        raise UploadFormatError(f"Could not read {filename}. Make sure it is a valid CSV, XLSX or XLS file.") from exc


def detect_role(sheets: list) -> str | None:
    """Recognise which of the four documents a file is from its column headers (order irrelevant).

    Every role is scored by how many of its expected headers appear in any of the first 50 rows
    of any sheet. A role qualifies when it reaches its minimum; the one covering the largest share
    of its own headers wins.
    """
    header_rows = []
    for _, raw in sheets:
        for index in range(min(50, len(raw))):
            header_rows.append({normalize_header(value) for value in raw.iloc[index].tolist()})
    best_role, best_key = None, (0.0, 0)
    for role, config in ROLE_HEADERS.items():
        aliases = [{normalize_header(alias) for alias in values} for values in config.values()]
        score = max(
            (sum(1 for field_aliases in aliases if row & field_aliases) for row in header_rows),
            default=0,
        )
        if score >= MIN_HEADER_MATCHES[role] and (score / len(aliases), score) > best_key:
            best_role, best_key = role, (score / len(aliases), score)
    return best_role


def _extract_bank_blocks(raw: pd.DataFrame, sheet_name: str, aliases: dict) -> list[dict]:
    """Read every statement block in a bank sheet.

    One workbook sheet can hold several statements stacked below each other (for example
    one per day: 4, 5 and 6 Nov), each with its own header row and its own column
    positions. Every header row starts a new block that runs to the next header row.
    Each transaction row is stamped with statement_day = its own Date (value date as
    fallback). Rows without a date (totals, notes, the abbreviations legend) are skipped.
    """
    minimum = MIN_HEADER_MATCHES["bank_statement"]
    header_rows = []
    for index in range(len(raw)):
        normalized = [normalize_header(value) for value in raw.iloc[index].tolist()]
        score = sum(1 for field_aliases in aliases.values() if any(v in field_aliases for v in normalized))
        if score >= minimum:
            header_rows.append(index)

    rows: list[dict] = []
    for position, header_index in enumerate(header_rows):
        end = header_rows[position + 1] if position + 1 < len(header_rows) else len(raw)
        header_cells = raw.iloc[header_index].tolist()
        normalized = [normalize_header(value) for value in header_cells]
        column_by_field = {}
        for field, field_aliases in aliases.items():
            column = next((c for c, name in enumerate(normalized) if name in field_aliases), None)
            if column is not None:
                column_by_field[field] = column

        for row_index in range(header_index + 1, end):
            cells = raw.iloc[row_index].tolist()
            record = {"sheet_name": str(sheet_name), "row_number": row_index + 1}
            for field, column in column_by_field.items():
                record[field] = _cell_value(cells[column], field)
            stamp = record.get("statement_date") or record.get("value_date")
            if stamp is None:
                continue
            record["statement_day"] = stamp.date()
            raw_json: dict[str, Any] = {}
            for column, header in enumerate(header_cells):
                label = str(header).strip() if header is not None and not pd.isna(header) else ""
                value = _json_value(cells[column])
                if not label:
                    if value is None:
                        continue
                    label = f"Column {column + 1}"
                raw_json[label] = value
            record["raw_json"] = raw_json
            rows.append(record)
    return rows


def extract_role_rows(role: str, contents: bytes, filename: str, sheets: list | None = None) -> list[dict]:
    """Read rows under the role's header and return model-ready dictionaries."""
    if role not in ROLE_MODELS:
        raise ValueError(f"Unsupported upload role: {role}")
    config = ROLE_HEADERS[role]
    aliases = {field: {normalize_header(alias) for alias in values} for field, values in config.items()}
    detected_sheets = []
    for sheet_name, raw in (sheets if sheets is not None else _read_raw_sheets(contents, filename)):
        best_in_sheet = None
        for header_index in range(min(50, len(raw))):
            normalized = [normalize_header(value) for value in raw.iloc[header_index].tolist()]
            score = sum(1 for field_aliases in aliases.values() if any(value in field_aliases for value in normalized))
            if best_in_sheet is None or score > best_in_sheet[0]:
                best_in_sheet = (score, sheet_name, raw, header_index)
        if best_in_sheet and best_in_sheet[0] >= MIN_HEADER_MATCHES[role]:
            detected_sheets.append(best_in_sheet)

    if not detected_sheets:
        raise UploadFormatError(f"Could not find the expected {ROLE_LABELS.get(role, role)} headers in {filename}.")

    # A workbook may contain several report tabs built from the same source data
    # (for example RAW, WITHOUT CIG, CHQ, plus a payment-specific tab). Importing
    # every tab treats those report views as independent transactions. Select the
    # strongest, most detailed matching worksheet and import it once. Header score
    # is the primary signal; column count breaks ties in favour of the canonical
    # tab when a workbook has derived views with the same headers.
    # Collection workbooks often include several derived views alongside the
    # source data. Prefer the canonical RAW tab when it has valid collection
    # headers, then keep the existing strongest-header rule as the fallback.
    raw_collection_tabs = [
        candidate for candidate in detected_sheets
        if role == "collection_sheet" and normalize_header(candidate[1]) in {"raw", "raw data", "raw entries"}
    ]
    _, sheet_name, raw, header_index = max(
        raw_collection_tabs or detected_sheets,
        key=lambda candidate: (candidate[0], len(candidate[2].columns)),
    )

    if role == "bank_statement":
        return _extract_bank_blocks(raw, sheet_name, aliases)

    rows = []
    for _, sheet_name, raw, header_index in [(0, sheet_name, raw, header_index)]:
        frame = _frame_from_header(raw, header_index)
        column_by_field = {}
        normalized_columns = {column: normalize_header(column) for column in frame.columns}
        for field, field_aliases in aliases.items():
            column = next((name for name, normalized in normalized_columns.items() if normalized in field_aliases), None)
            if column is not None:
                column_by_field[field] = column

        blank_columns = [
            f"blank_{index}"
            for index, value in enumerate(raw.iloc[header_index].tolist())
            if value is None or pd.isna(value)
        ]
        frame_columns = list(frame.columns)
        for body_offset, (_, row) in enumerate(frame.iterrows(), start=1):
            record = {
                "sheet_name": str(sheet_name),
                "row_number": header_index + body_offset + 1,
            }
            for field, column in column_by_field.items():
                record[field] = _cell_value(row[column], field)
            if role == "bank_statement" and blank_columns and blank_columns[0] in row.index:
                record["extra_column"] = _cell_value(row[blank_columns[0]], "extra_column")
            if role == "bank_statement":
                record["raw_json"] = _raw_row_json(row, frame_columns)
            if role == "collection_sheet" and _is_collection_footer(
                *(record.get(field) for field in COLLECTION_FOOTER_FIELDS)
            ):
                continue
            if any(value is not None for key, value in record.items() if key not in NON_DATA_KEYS):
                rows.append(record)
    return rows


def detect_and_extract(contents: bytes, filename: str, role: str | None = None) -> tuple[str, list[dict]]:
    """Detect the document type from its headers (unless a role is forced) and return (role, rows)."""
    sheets = read_sheets(contents, filename)
    if role in (None, "", "auto"):
        role = detect_role(sheets)
        if role is None:
            raise UploadFormatError(
                f"{filename} was not recognised. Its column headers do not match the Bank Statement, "
                "Collection File, Challan File or Cigarette Receipts format."
            )
    rows = extract_role_rows(role, contents, filename, sheets)
    if not rows:
        raise UploadFormatError(f"{filename} was recognised as a {ROLE_LABELS[role]} but has no data rows under its header.")
    return role, rows


def to_reconciliation_records(role: str, rows: list[Any]) -> list[dict]:
    """Adapt persisted role rows to the canonical reconciliation fields."""
    records = []
    for row in rows:
        if role == "bank_statement":
            transaction_id = _txn_reference(row.remarks or row.particulars)
            transaction_last4 = _txn_last4(transaction_id) if transaction_id else None
            record = {
                "transaction_date": row.statement_date or row.value_date,
                "reference": transaction_id or row.chq_no or row.py_no or row.remarks or row.particulars,
                "transaction_id": transaction_id,
                "transaction_id_last4": transaction_last4,
                "transaction_amount": row.credit,
                "bill_id": row.py_no,
                "debit_amount": row.debit,
                "balance": row.balance,
            }
        elif role == "collection_sheet":
            record = {
                "outlet_name": row.customer_name,
                "outlet_id": row.customer_code,
                "salesman_name": row.salesman_name,
                "salesman_id": row.salesman_code,
                "bill_id": row.doc_number,
                "bill_date": row.doc_date,
                "document_amount": row.doc_amount,
                "collected_amount": row.collected_amount,
            }
        elif role == "challan_statement":
            record = {
                "reference": row.cheque_no,
                "transaction_date": row.cheque_date,
                "transaction_amount": row.cheque_amount,
            }
        else:
            cig_amounts = [row.debit]  # the cigarette register is read by its Debit amount only (Credit is ignored)
            cig_amount = next((amount for amount in cig_amounts if amount is not None and amount != 0), None)
            if cig_amount is None:
                cig_amount = next((amount for amount in cig_amounts if amount is not None), None)
            record = {
                "bill_id": row.ref_no,
                "reference": row.ref_no or row.ins_no or row.vr_no,
                "outlet_id": row.code,
                "outlet_name": row.name,
                "transaction_date": row.vr_date or row.ref_date or row.ins_date,
                "transaction_amount": cig_amount,
            }
        for field in ("document_amount", "collected_amount", "transaction_amount"):
            if record.get(field) is not None:
                record[field] = float(record[field])
        records.append(record)
    return records


# ---------------------------------------------------------------------------
# Bank particulars
# ---------------------------------------------------------------------------
MIN_REFERENCE_LENGTH = 6  # kept for backward compatibility; no longer used
AMOUNT_TOLERANCE = 0.01


def _fmt_date(value: Any) -> str | None:
    if not value:
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=True)
    return str(value) if pd.isna(parsed) else pd.Timestamp(parsed).strftime("%d/%m/%Y")


def _alnum(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _to_float(value: Any) -> float | None:
    try:
        return None if value is None else float(value)
    except (TypeError, ValueError):
        return None


def _dm(value: Any) -> tuple[int, int] | None:
    """(day, month) of a date value, or None."""
    if not value:
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=True)
    return None if pd.isna(parsed) else (parsed.day, parsed.month)


def _ymd(value: Any) -> str | None:
    if not value:
        return None
    parsed = pd.to_datetime(value, errors="coerce", dayfirst=True)
    return None if pd.isna(parsed) else parsed.date().isoformat()


# Collection cheque/reference for bank-transfer payments:
#   <last 4 digits of transaction id><instrument name><dd/mm>
#   e.g. 2026gp26/10  -> last4 2026, instrument GP, dated 26/10
#        0041gp2710   -> last4 0041, instrument GP, dated 27/10
_REFERENCE_RE = re.compile(r"^(\d{4})\s*([A-Za-z]+)\s*(?:(\d{1,2})\s*[/\-.]?\s*(\d{1,2}))?$")


def parse_cheque_reference(cheque: Any) -> dict | None:
    match = _REFERENCE_RE.match(str(cheque or "").strip())
    if not match:
        return None
    last4, instrument, day_text, month_text = match.groups()
    day = month = None
    if day_text and month_text:
        candidate_day, candidate_month = int(day_text), int(month_text)
        if 1 <= candidate_day <= 31 and 1 <= candidate_month <= 12:
            day, month = candidate_day, candidate_month
    return {
        "last4": last4,
        "instrument": instrument.upper(),
        "day": day,
        "month": month,
        "date": f"{day:02d}/{month:02d}" if day else None,
    }


def _txn_code(cheque: str) -> str | None:
    """Return the first four digits of a collection cheque/reference string.

    Examples: 0041gp2710 -> 0041; 3993NF2510 -> 3993.
    """
    value = str(cheque or "").strip()
    match = re.match(r"^(\d{4})", value)
    if match:
        return match.group(1)
    match = re.search(r"(?<!\d)(\d{4})(?!\d)", value)
    return match.group(1) if match else None


_BANK_MODE_PREFIXES = {"UPI", "NEFT", "RTGS", "IMPS", "IFT", "FT", "PAY", "ACH", "NACH"}


def _txn_reference(remarks: str) -> str | None:
    """Extract the bank transfer transaction ID from slash-delimited remarks.

    UPI/630097929397/NAME/BKID/UPI -> 630097929397
    NEFT/NEWCOLOMBOSTORES/HDFCH01356006057 -> HDFCH01356006057
    """
    parts = [part.strip() for part in str(remarks or "").split("/") if part.strip()]
    if not parts:
        return None
    mode = parts[0].upper()
    if mode in _BANK_MODE_PREFIXES:
        # UPI commonly has a numeric RRN in its first segment after the mode.
        for part in parts[1:]:
            if re.fullmatch(r"\d{8,}", part):
                return part
        # NEFT/RTGS/IMPS identifiers are often the last long alphanumeric token.
        for part in reversed(parts[1:]):
            digits = re.sub(r"\D", "", part)
            if len(digits) >= 8 and re.search(r"[A-Za-z]", part):
                return part
        for part in reversed(parts[1:]):
            if len(re.sub(r"\D", "", part)) >= 8:
                return part
    # Fallback for formats with no explicit payment mode.
    for part in reversed(parts):
        if len(re.sub(r"\D", "", part)) >= 8:
            return part
    return None


def _txn_last4(transaction_id: str) -> str | None:
    digits = re.sub(r"\D", "", str(transaction_id or ""))
    return digits[-4:] if len(digits) >= 4 else None


def _bank_result(row: Any, entry: dict, group_total: float, parsed: dict | None,
                 status: str, matched: bool, matched_by: str | None = None) -> dict:
    bank = entry["row"]
    return {
        "source": "bank_statement",
        "status": status,
        "matched": matched,
        "matched_by": matched_by,
        "kind": "Transaction ID (last 4 digits)",
        # Expose only the four digits that matched; never return the full transaction ID.
        "reference": entry["last4"] if matched else None,
        "transaction_last4": entry["last4"] if matched else None,
        "collection_number": getattr(row, "collection_number", None) if matched else None,
        "date": _fmt_date(getattr(bank, "value_date", None) or getattr(bank, "statement_date", None)),
        "value_date": _fmt_date(getattr(bank, "value_date", None)),
        "instrument_number": (getattr(bank, "remarks", None) or getattr(bank, "particulars", None)) if matched else None,
        "amount": entry["credit"],
        "collection_group_amount": group_total,
        "amount_matches": abs(entry["credit"] - group_total) <= AMOUNT_TOLERANCE,
        "bank_row_id": getattr(bank, "id", None) if matched else None,
        "parsed_reference": parsed,
    }


def build_bank_particulars(
    collection_rows: list[Any],
    bank_rows: list[Any],
    challan_rows: list[Any],
    rerun: bool = False,
) -> dict[int, dict]:
    """Match numeric cheques to challans and alpha cheques to bank transfer IDs.

    First pass: the leading four digits of an alpha-numeric cheque reference
    (e.g. 2026 in 2026gp26/10) are compared with the last four digits of the
    transaction id parsed from the bank statement remarks, and the credit must
    equal the collection group total.

    Rerun pass (rerun=True): every entry still unmatched is validated again
    against the uploaded documents using last four digits + the dd/mm in the
    reference compared with the bank statement dates (value date / date). For
    numeric cheques the cheque number + cheque date is compared with the challan.
    Entries that now match are marked matched with matched_by describing why.
    """
    challan_index: dict[str, list[Any]] = {}
    for challan in challan_rows:
        cheque = str(getattr(challan, "cheque_no", None) or "").strip()
        if cheque.isdigit():
            normalized = cheque.lstrip("0") or "0"
            challan_index.setdefault(normalized, []).append(challan)

    bank_index: list[dict[str, Any]] = []
    for bank in bank_rows:
        credit = _to_float(getattr(bank, "credit", None))
        remarks = getattr(bank, "remarks", None) or getattr(bank, "particulars", None)
        txn = _txn_reference(remarks) if remarks else None
        last4 = _txn_last4(txn) if txn else None
        # Credit of 0 is valid in the data but cannot reconcile to a collected payment.
        if credit is not None and credit > 0 and txn and last4:
            dates = {d for d in (_dm(getattr(bank, "value_date", None)), _dm(getattr(bank, "statement_date", None))) if d}
            bank_index.append({"row": bank, "credit": credit, "txn": txn, "last4": last4, "dates": dates})

    # Sum collection amounts by cheque/reference, allowing one bank payment to
    # settle multiple invoice rows. Ignore blank cheques rather than group them.
    totals: dict[str, float] = {}
    for row in collection_rows:
        key = _alnum(str(getattr(row, "cheque_no", None) or "").strip())
        if key:
            totals[key] = totals.get(key, 0.0) + (_to_float(getattr(row, "collected_amount", None)) or 0.0)

    result: dict[int, dict] = {}
    matched_group_transactions: dict[str, dict] = {}
    for row in collection_rows:
        cheque = str(getattr(row, "cheque_no", None) or "").strip()
        key = _alnum(cheque)
        if not key:
            result[row.id] = {
                "source": None, "status": "unmatched", "matched": False, "kind": None,
                "reference": None, "reason": "No cheque / reference number in the collection file",
            }
            continue
        group_total = totals.get(key, 0.0)
        row_amount = _to_float(getattr(row, "collected_amount", None)) or 0.0

        if re.fullmatch(r"\d+", cheque):
            challan_hits = challan_index.get(cheque.lstrip("0") or "0", [])
            challan = next(
                (c for c in challan_hits if _to_float(getattr(c, "cheque_amount", None)) is not None
                 and abs((_to_float(c.cheque_amount) or 0.0) - group_total) <= AMOUNT_TOLERANCE),
                challan_hits[0] if challan_hits else None,
            )
            if challan is None:
                result[row.id] = {
                    "source": "challan", "status": "unmatched", "matched": False,
                    "kind": "Cheque no", "reference": cheque,
                    "reason": "Cheque number not found in challan file",
                }
                continue
            challan_amount = _to_float(getattr(challan, "cheque_amount", None))
            amount_matches = challan_amount is not None and abs(challan_amount - group_total) <= AMOUNT_TOLERANCE
            result[row.id] = {
                "source": "challan", "status": "matched" if amount_matches else "amount_mismatch", "matched": amount_matches,
                "kind": "Cheque no", "reference": getattr(challan, "cheque_no", None),
                "collection_number": getattr(row, "collection_number", None),
                "date": _fmt_date(getattr(challan, "cheque_date", None)),
                "bank": getattr(challan, "bank", None),
                "serial_no": getattr(challan, "serial_no", None),
                "amount": challan_amount,
                "collection_group_amount": group_total,
                "amount_matches": amount_matches,
                "reason": None if amount_matches else "Challan amount differs from the collected amount",
            }
            continue

        if any(character.isalpha() for character in cheque):
            parsed = parse_cheque_reference(cheque)
            code = parsed["last4"] if parsed else _txn_code(cheque)
            if code is None:
                result[row.id] = {
                    "source": "bank_statement", "status": "unmatched", "matched": False,
                    "kind": "Transaction ID", "reference": cheque, "parsed_reference": parsed,
                    "reason": "No leading four-digit reference code in cheque/reference value",
                }
                continue

            # Reuse the same matched transaction for rows that share the cheque
            # reference; otherwise select the next unused hit to avoid cross-group reuse.
            if key in matched_group_transactions:
                entry = matched_group_transactions[key]
            else:
                code_hits = [entry for entry in bank_index if entry["last4"] == code]
                amount_hits = [entry for entry in code_hits if abs(entry["credit"] - group_total) <= AMOUNT_TOLERANCE]
                if not amount_hits and abs(group_total - row_amount) > AMOUNT_TOLERANCE:
                    amount_hits = [entry for entry in code_hits if abs(entry["credit"] - row_amount) <= AMOUNT_TOLERANCE]
                # If amount data is absent or split inconsistently, still report
                # code-based hits as candidates but flag the amount mismatch.
                if not amount_hits and code_hits:
                    amount_hits = code_hits
                if not amount_hits:
                    result[row.id] = {
                        "source": "bank_statement", "status": "unmatched", "matched": False,
                        "kind": "Transaction ID (last 4 digits)", "reference": None,
                        "transaction_last4": None, "parsed_reference": parsed,
                        "collection_group_amount": group_total,
                        "reason": f"No bank transaction ending in {code}",
                    }
                    continue
                entry = amount_hits[0]
                matched_group_transactions[key] = entry

            amount_matches = abs(entry["credit"] - group_total) <= AMOUNT_TOLERANCE
            amount_candidates = [
                candidate for candidate in bank_index
                if candidate["last4"] == code and abs(candidate["credit"] - group_total) <= AMOUNT_TOLERANCE
            ]
            ambiguous = len(amount_candidates) > 1
            is_matched = amount_matches and not ambiguous
            info = _bank_result(
                row, entry, group_total, parsed,
                status="ambiguous" if ambiguous else ("matched" if amount_matches else "amount_mismatch"),
                matched=is_matched,
            )
            if not is_matched:
                info["reason"] = (
                    f"More than one bank credit ends in {code} with this amount"
                    if ambiguous else "Bank credit differs from the collected amount"
                )
                matched_group_transactions.pop(key, None)
            result[row.id] = info

    if not rerun:
        return result

    # ------------------------------------------------------------------
    # Rerun: validate the still-unmatched entries again using the dates.
    # ------------------------------------------------------------------
    used_bank_ids = {p["bank_row_id"] for p in result.values() if p.get("matched") and p.get("bank_row_id") is not None}
    group_choice: dict[str, dict] = {}
    for row in collection_rows:
        info = result.get(row.id)
        if not info or info.get("matched"):
            continue
        cheque = str(getattr(row, "cheque_no", None) or "").strip()
        key = _alnum(cheque)
        if not key:
            continue
        group_total = totals.get(key, 0.0)

        if info.get("source") == "bank_statement":
            parsed = info.get("parsed_reference") or parse_cheque_reference(cheque)
            if not parsed or parsed.get("day") is None:
                info["reason"] = (info.get("reason") or "Unmatched") + " · no dd/mm found in the reference to validate"
                continue
            if key in group_choice:
                entry = group_choice[key]
            else:
                day_month = (parsed["day"], parsed["month"])
                candidates = [e for e in bank_index if e["last4"] == parsed["last4"] and day_month in e["dates"]]
                free = [e for e in candidates if getattr(e["row"], "id", None) not in used_bank_ids]
                exact = [e for e in free if abs(e["credit"] - group_total) <= AMOUNT_TOLERANCE]
                pick = exact or free
                if len(pick) != 1:
                    info["reason"] = (
                        f"Rerun: no bank row ending {parsed['last4']} dated {parsed['date']}"
                        if not pick else
                        f"Rerun: {len(pick)} bank rows end {parsed['last4']} and are dated {parsed['date']}"
                    )
                    continue
                entry = pick[0]
                group_choice[key] = entry
                used_bank_ids.add(getattr(entry["row"], "id", None))
            result[row.id] = _bank_result(
                row, entry, group_total, parsed, status="matched", matched=True,
                matched_by=f"Rerun · last 4 ({parsed['last4']}) + date ({parsed['date']})",
            )

        elif info.get("source") == "challan" and info.get("status") == "amount_mismatch":
            collection_date = _ymd(getattr(row, "cheque_date", None))
            if not collection_date:
                continue
            hits = challan_index.get(cheque.lstrip("0") or "0", [])
            challan = next((c for c in hits if _ymd(getattr(c, "cheque_date", None)) == collection_date), None)
            if challan is None:
                info["reason"] = "Rerun: cheque number found but the cheque date differs"
                continue
            info.update({
                "status": "matched", "matched": True, "reason": None,
                "matched_by": "Rerun · cheque no + cheque date",
                "date": _fmt_date(getattr(challan, "cheque_date", None)),
                "bank": getattr(challan, "bank", None),
                "serial_no": getattr(challan, "serial_no", None),
            })
    return result


def _gkey(value: Any) -> str:
    """Normalised cheque/reference key: '2322 gp 24/10' == '2322gp24/10'; leading zeros ignored for numbers."""
    key = _alnum(value)
    return (key.lstrip("0") or "0") if key.isdigit() else key


def build_cig_matches(cig_rows: list[Any], collection_rows: list[Any], bank_rows: list[Any], rerun: bool = False) -> dict:
    """Match cigarette receipt register lines (BRT vouchers) to collection rows and bank rows.

    A register bank line carries Ins.No such as '2322 gp 24/10' (last 4 of the UTR,
    instrument, dd/mm) and Ins.Amount.
      * collection: same reference key and the collected amount of the group (or of a
        single row in it) equals Ins.Amount;
      * bank statement: last 4 digits of the UTR equal the register last 4, the credit
        equals Ins.Amount, and the dd/mm agrees with the bank date when one is available.
    Only the BRT number (Vr.No) and its date (Vr.Dt) are surfaced.

    rerun=True adds a second chance for the entries still unmatched: the register reference
    (last 4 digits / instrument) may sit anywhere in the bank remarks, and the credit must equal
    the Debit amount and agree with the dd/mm date when the register gives one.
    """
    customers: dict[str, list[str]] = {}
    customer_codes: dict[str, list[str]] = {}
    for r in cig_rows:
        # Customer lines of a voucher: no instrument number and no debit amount (Credit is not used).
        if not getattr(r, "ins_no", None) and not ((_to_float(getattr(r, "debit", None)) or 0) > 0) and r.name:
            names = customers.setdefault(r.vr_no, [])
            if r.name not in names:
                names.append(r.name)
            code = str(getattr(r, "code", "") or "").strip()
            codes = customer_codes.setdefault(r.vr_no, [])
            if code and code not in codes:
                codes.append(code)

    groups: dict[str, list[Any]] = {}
    for row in collection_rows:
        key = _gkey(getattr(row, "cheque_no", None))
        if key:
            groups.setdefault(key, []).append(row)

    bank_index = []
    bank_credits = []  # every credit line, for the cheque / instrument-number fallback
    for bank in bank_rows:
        credit = _to_float(getattr(bank, "credit", None))
        remarks = getattr(bank, "remarks", None) or getattr(bank, "particulars", None)
        txn = _txn_reference(remarks) if remarks else None
        last4 = _txn_last4(txn) if txn else None
        if credit and credit > 0 and last4:
            dates = {d for d in (_dm(getattr(bank, "value_date", None)), _dm(getattr(bank, "statement_date", None))) if d}
            bank_index.append({"row": bank, "credit": credit, "txn": txn, "last4": last4, "dates": dates,
                               "remarks": str(remarks).strip() if remarks else ""})
        if credit and credit > 0:
            chq_raw = str(getattr(bank, "chq_no", None) or "").strip()
            credit_dates = {d for d in (_dm(getattr(bank, "value_date", None)), _dm(getattr(bank, "statement_date", None))) if d}
            bank_credits.append({
                "row": bank, "credit": credit, "txn": txn, "chq": chq_raw, "dates": credit_dates,
                "chq_key": _gkey(chq_raw) if chq_raw else "", "remarks_key": _alnum(remarks) if remarks else "",
                "remarks": str(remarks).strip() if remarks else "",
            })

    def group_hit(rows: list[Any], amount: float) -> list[Any]:
        total = sum(_to_float(x.collected_amount) or 0.0 for x in rows)
        if abs(total - amount) <= AMOUNT_TOLERANCE:
            return rows
        single = [x for x in rows if abs((_to_float(x.collected_amount) or 0.0) - amount) <= AMOUNT_TOLERANCE]
        return single[:1]

    by_collection: dict[int, dict] = {}
    by_bank: dict[int, dict] = {}
    used_bank: set = set()
    entries = []
    for r in cig_rows:
        ins = str(getattr(r, "ins_no", None) or "").strip()
        debit = _to_float(getattr(r, "debit", None)) or 0.0
        amount = debit  # Debit column only; the register's Credit (and Ins.Amount) are ignored
        if not ins or amount <= 0:
            continue
        amounts = [amount]
        parsed = parse_cheque_reference(ins)
        brt = {"vr_no": r.vr_no, "vr_date": _fmt_date(r.vr_date or r.ref_date or r.ins_date)}

        candidates = []
        exact = groups.get(_gkey(ins))
        if exact:
            candidates.append(exact)
        if parsed and parsed["day"]:
            for rows in groups.values():
                if rows is exact:
                    continue
                other = parse_cheque_reference(rows[0].cheque_no)
                if other and other["last4"] == parsed["last4"] and (other["day"], other["month"]) == (parsed["day"], parsed["month"]):
                    candidates.append(rows)
        matched_rows: list[Any] = []
        for rows in candidates:
            hit = [x for x in group_hit(rows, amount) if x.id not in by_collection]
            if hit:
                matched_rows = hit
                break
        for x in matched_rows:
            by_collection[x.id] = brt

        def amount_ok(credit: float) -> bool:
            return any(abs(credit - a) <= AMOUNT_TOLERANCE for a in amounts)

        bank_entry = None
        bank_by = None
        matched_on_rerun = False
        if parsed:
            day_month = (parsed["day"], parsed["month"]) if parsed["day"] else None
            pool = [e for e in bank_index
                    if e["last4"] == parsed["last4"] and amount_ok(e["credit"])
                    and getattr(e["row"], "id", None) not in used_bank]
            dated = [e for e in pool if day_month and day_month in e["dates"]]
            pick = dated or pool
            if pick:
                bank_entry, bank_by = pick[0], "UTR last 4 + amount"
        if bank_entry is None:
            # Fallback: the instrument number itself equals the bank Chq No, or appears in the
            # bank remarks, and the credit equals the amount.
            ins_key = _gkey(ins)
            if len(ins_key) >= 4:
                for e in bank_credits:
                    if getattr(e["row"], "id", None) in used_bank or not amount_ok(e["credit"]):
                        continue
                    if (e["chq_key"] and e["chq_key"] == ins_key) or (len(ins_key) >= 6 and ins_key in e["remarks_key"]):
                        bank_entry, bank_by = e, "Instrument no + amount"
                        break
        if bank_entry is None and rerun:
            # Rerun: look for the register reference anywhere in the bank remarks / Chq No.
            ins_key = _gkey(ins)
            digits = re.sub(r"\D", "", ins)
            tokens = [t for t in dict.fromkeys([
                parsed["last4"] if parsed else "",
                ins_key if len(ins_key) >= 4 else "",
                digits[-4:] if len(digits) >= 4 else "",
            ]) if t]
            day_month = (parsed["day"], parsed["month"]) if parsed and parsed["day"] else None
            second = [
                e for e in bank_credits
                if getattr(e["row"], "id", None) not in used_bank and amount_ok(e["credit"])
                and any(t in e["remarks_key"] or t == e["chq_key"] for t in tokens)
                and (not day_month or not e["dates"] or day_month in e["dates"])
            ]
            if second:
                bank_entry, bank_by, matched_on_rerun = second[0], "Rerun: reference in remarks + amount + date", True
        if bank_entry is not None:
            used_bank.add(getattr(bank_entry["row"], "id", None))
            by_bank[bank_entry["row"].id] = brt

        # Why it did not match the bank statement: remarks and amount are checked separately.
        bank_reason = None
        if bank_entry is None:
            ins_key = _gkey(ins)
            remark_hit = next((e for e in bank_index if parsed and e["last4"] == parsed["last4"]), None)
            if remark_hit is None and len(ins_key) >= 6:
                remark_hit = next((e for e in bank_credits
                                   if (e["chq_key"] and e["chq_key"] == ins_key) or ins_key in e["remarks_key"]), None)
            amount_hit = next((e for e in bank_credits if amount_ok(e["credit"])), None)
            if remark_hit and amount_hit:
                bank_reason = "Remarks and amount are on bank lines already matched to other entries"
            elif remark_hit:
                bank_reason = f"Amount mismatch: bank credit {remark_hit['credit']:,.2f} vs register debit {amount:,.2f}"
            elif amount_hit:
                bank_reason = f"Remarks mismatch: a bank credit of {amount:,.2f} exists, but its remarks do not match {ins}"
            else:
                bank_reason = "Not found in the bank statement (remarks and amount)"

        numbers = []
        for x in matched_rows:
            if x.collection_number and x.collection_number not in numbers:
                numbers.append(x.collection_number)
        entries.append({
            **brt,
            "ins_no": ins,
            "instrument": parsed["instrument"] if parsed else "Cheque",
            "ref_date": parsed["date"] if parsed else None,
            "amount": amount,
            "debit": debit or None,  # register Debit column: shown as the Bill amount
            "row_id": r.id,  # register row, so a typo in Ins.No / Debit can be corrected
            "ledger": r.name,
            "narration": r.vr_narration,
            "customer": ", ".join(customers.get(r.vr_no, [])),
            "customer_code": ", ".join(customer_codes.get(r.vr_no, [])) or (str(r.code).strip() if getattr(r, "code", None) else None),
            "collection_numbers": numbers,
            "collection_row_ids": [x.id for x in matched_rows],
            "collection_matched": bool(matched_rows),
            "bank_matched": bank_entry is not None,
            # Full transaction number (UTR / RRN) of the matched bank credit, shown in the
            # cigarette tables' Instrument number column.
            # The whole bank remarks of the matched line (letters and digits, not just the id digits).
            "bank_transaction_no": ((bank_entry.get("remarks") or bank_entry.get("txn") or bank_entry.get("chq")) if bank_entry else None),
            "bank_reason": bank_reason,
            "bank_matched_by": bank_by,
            "matched_on_rerun": matched_on_rerun,
            "bank_row_number": getattr(bank_entry["row"], "row_number", None) if bank_entry else None,
        })
    return {
        "entries": entries, "by_collection": by_collection, "by_bank": by_bank,
        "summary": {
            "entries": len(entries),
            "collection_matched": sum(1 for e in entries if e["collection_matched"]),
            "bank_matched": sum(1 for e in entries if e["bank_matched"]),
            "rerun_newly_matched": sum(1 for e in entries if e["matched_on_rerun"]),
        },
    }


def bank_statement_details_from_rows(
    bank_rows: list[Any], collection_rows: list[Any], particulars: dict[int, dict],
    brt_by_bank: dict[int, dict] | None = None,
    pending: bool = False,
) -> dict:
    """Every column of the uploaded bank sheet plus the linked collection number and BRT no/date.

    pending=True means the Collection File is not uploaded yet, so an unlinked credit is
    "Pending" (waiting for the file) rather than "Unmatched".
    """
    links: dict[int, list[str]] = {}
    for row in collection_rows:
        info = particulars.get(row.id) or {}
        bank_id = info.get("bank_row_id")
        if info.get("matched") and bank_id is not None and row.collection_number:
            numbers = links.setdefault(bank_id, [])
            if row.collection_number not in numbers:
                numbers.append(row.collection_number)
    by_number = {_alnum(r.collection_number): r.collection_number for r in collection_rows if r.collection_number}

    columns: list[str] = []
    rows_out = []
    matched_count = 0
    for bank in bank_rows:
        values = bank.raw_json if isinstance(getattr(bank, "raw_json", None), dict) else None
        if values is None:  # uploads made before raw_json existed
            fallback = {
                "Date": bank.statement_date, "Value Date": bank.value_date, "Chq No": bank.chq_no,
                "Remarks": bank.remarks, "PY No": bank.py_no, "Particulars": bank.particulars,
                "Debit": bank.debit, "Credit": bank.credit, "Balance": bank.balance,
            }
            values = {k: _json_value(v) for k, v in fallback.items() if v is not None}
        for name in values:
            if name not in columns:
                columns.append(name)

        numbers = list(links.get(bank.id, []))
        linked_by = "match" if numbers else None
        if not numbers and bank.py_no and _alnum(bank.py_no) in by_number:
            numbers, linked_by = [by_number[_alnum(bank.py_no)]], "py_no"
        credit = _to_float(bank.credit) or 0.0
        if numbers:
            status = "Matched"
            matched_count += 1
        else:
            status = ("Pending" if pending else "Unmatched") if credit > 0 else "—"
        rows_out.append({
            "row_number": bank.row_number,
            "values": values,
            "py_no": bank.py_no,
            "collection_number": ", ".join(numbers) or None,
            "linked_by": linked_by,
            "brt": (brt_by_bank or {}).get(bank.id),
            "match_status": status,
        })
    return {"columns": columns, "row_count": len(rows_out), "matched": matched_count, "rows": rows_out}


def collection_details_from_rows(
    rows: list[CollectionRow],
    header_row: int | None = None,
    bank_rows: list[BankStatementRow] | None = None,
    challan_rows: list[ChallanRow] | None = None,
    rerun: bool = False,
    cig_rows: list[Any] | None = None,
    missing_roles: set[str] | None = None,
) -> dict:
    """Build every module's data (collection, bank, carry forward, partial, excess) from stored rows.

    missing_roles lists the source files not uploaded for this date. Entries that can only be
    matched against a missing file are marked Pending instead of Unmatched.
    """
    missing = set(missing_roles or ())
    # Endpoint-facing collection details contain only cheque-mode collection rows.
    rows = [row for row in rows if "cheque" in str(row.collection_mode or "").strip().lower()]
    baseline = build_bank_particulars(rows, bank_rows or [], challan_rows or [], rerun=False) if rerun else None
    particulars = build_bank_particulars(rows, bank_rows or [], challan_rows or [], rerun=rerun)
    newly_matched = (
        sum(1 for rid, p in particulars.items() if p.get("matched") and not (baseline.get(rid) or {}).get("matched"))
        if baseline is not None else 0
    )
    # Pending: a collection row whose only possible match is in a file that is not uploaded yet.
    for info in particulars.values():
        if info.get("matched") is False and (
            (info.get("source") == "challan" and "challan_statement" in missing)
            or (info.get("source") == "bank_statement" and "bank_statement" in missing)
        ):
            waiting = "Challan File" if info.get("source") == "challan" else "Bank Statement"
            info.update({"matched": None, "status": "Pending", "reason": f"Waiting for the {waiting}"})
    cig = build_cig_matches(cig_rows or [], rows, bank_rows or [], rerun=rerun)
    if "bank_statement" in missing:  # register entries are matched against the bank statement only
        for entry in cig["entries"]:
            if not entry["bank_matched"]:
                entry["pending"] = True
                entry["bank_reason"] = "Waiting for the Bank Statement"
    brt_by_bank = dict(cig["by_bank"])
    for row in rows:  # a bank row linked to a collection that has a BRT shares that BRT
        brt = cig["by_collection"].get(row.id)
        bank_id = (particulars.get(row.id) or {}).get("bank_row_id")
        if brt and bank_id is not None:
            brt_by_bank.setdefault(bank_id, brt)
    match_summary = {
        source: {
            "matched": sum(1 for p in particulars.values() if p["source"] == source and p["matched"]),
            "total": sum(1 for p in particulars.values() if p["source"] == source),
        }
        for source in ("challan", "bank_statement")
    }

    display_rows = []
    document_totals = {}
    collected_total = Decimal("0")
    bills: dict[tuple[str, str], dict] = {}
    for row in rows:
        customer = (row.customer_code or "").strip() or (row.customer_name or "").strip()
        key = (customer.lower(), (row.doc_number or "").strip().lower())
        if key[1] and key not in document_totals and row.doc_amount is not None:
            document_totals[key] = Decimal(row.doc_amount)
        elif not key[1]:
            document_totals[(key[0], f"__row_{row.id}")] = Decimal(row.doc_amount or 0)
        collected_total += Decimal(row.collected_amount or 0)

        doc_amount = Decimal(row.doc_amount or 0)
        collected = Decimal(row.collected_amount or 0)

        if key[1]:
            bill = bills.setdefault(key, {
                "customer_name": row.customer_name, "customer_code": row.customer_code,
                "salesman_name": row.salesman_name, "salesman_code": row.salesman_code,
                "doc_date": _fmt_date(row.doc_date), "document_type": row.doc_type,
                "document_number": row.doc_number, "document_amount": doc_amount,
                "collected": Decimal("0"), "collection_numbers": [], "cheque_numbers": [], "row_count": 0,
                "row_ids": [],
            })
            bill["collected"] += collected
            bill["row_count"] += 1
            bill["row_ids"].append(row.id)
            if row.collection_number and row.collection_number not in bill["collection_numbers"]:
                bill["collection_numbers"].append(row.collection_number)
            if row.cheque_no and row.cheque_no not in bill["cheque_numbers"]:
                bill["cheque_numbers"].append(row.cheque_no)

        display_rows.append({
            "id": row.id,
            "collection_date": _fmt_date(row.collection_date),
            "collection_number": row.collection_number,
            "customer_name": row.customer_name,
            "customer_code": row.customer_code,
            "salesman_name": row.salesman_name,
            "salesman_code": row.salesman_code,
            "salesman_type": row.salesman_type,
            "doc_date": _fmt_date(row.doc_date),
            "document_type": row.doc_type,
            "document_number": row.doc_number,
            "payment_mode": row.payment_mode,
            "document_amount": float(doc_amount),
            "collected_amount": float(collected),
            "collection_mode": row.collection_mode,
            "balance": float(doc_amount - collected),
            "cheque_no": row.cheque_no,
            "brt": cig["by_collection"].get(row.id),
            "bank_particulars": {**(particulars.get(row.id) or {}), "collection_number": row.collection_number},
        })
    document_total = sum(document_totals.values(), Decimal("0"))

    # Partially paid / excess, per bill (customer + document number).
    tolerance = Decimal(str(AMOUNT_TOLERANCE))
    partially_paid, excess = [], []
    for bill in bills.values():
        document_amount, collected = bill["document_amount"], bill["collected"]
        brts, seen_brt = [], set()
        for rid in bill["row_ids"]:
            brt = cig["by_collection"].get(rid)
            if brt and brt["vr_no"] not in seen_brt:
                seen_brt.add(brt["vr_no"])
                brts.append(brt)
        base = {
            "brts": brts,
            "customer_name": bill["customer_name"], "customer_code": bill["customer_code"],
            "salesman_name": bill["salesman_name"], "salesman_code": bill["salesman_code"],
            "doc_date": bill["doc_date"], "document_type": bill["document_type"],
            "document_number": bill["document_number"], "collection_numbers": bill["collection_numbers"],
            "cheque_numbers": bill["cheque_numbers"], "row_count": bill["row_count"],
        }
        if collected > 0 and document_amount > 0 and collected < document_amount - tolerance:
            partially_paid.append({
                **base,
                "document_amount": float(document_amount),
                "collected_amount": float(collected),
                "balance": float(document_amount - collected),
                "percent_collected": float(round(collected / document_amount * 100, 1)),
            })
        elif collected > document_amount + tolerance:
            excess.append({
                **base, "kind": "Bill over-collected",
                "base_amount": float(document_amount), "received_amount": float(collected),
                "excess_amount": float(collected - document_amount),
            })

    # Instrument (challan / bank credit) larger than what the collection file shows.
    seen_groups: set[str] = set()
    for row in rows:
        info = particulars.get(row.id) or {}
        group_key = _alnum(row.cheque_no)
        amount, group_amount = info.get("amount"), info.get("collection_group_amount")
        if not group_key or group_key in seen_groups or amount is None or group_amount is None:
            continue
        if amount > group_amount + AMOUNT_TOLERANCE:
            seen_groups.add(group_key)
            excess.append({
                "brts": [cig["by_collection"][row.id]] if row.id in cig["by_collection"] else [],
                "customer_name": row.customer_name, "customer_code": row.customer_code,
                "salesman_name": row.salesman_name, "salesman_code": row.salesman_code,
                "doc_date": None, "document_type": None, "document_number": None,
                "collection_numbers": [row.collection_number] if row.collection_number else [],
                "cheque_numbers": [row.cheque_no], "row_count": 1,
                "kind": "Challan above collected" if info.get("source") == "challan" else "Bank credit above collected",
                "base_amount": float(group_amount), "received_amount": float(amount),
                "excess_amount": float(amount - group_amount),
            })

    present_fields = {
        "collection_date": any(row.collection_date for row in rows),
        "collection_number": any(row.collection_number for row in rows),
        "customer_name": any(row.customer_name for row in rows),
        "customer_code": any(row.customer_code for row in rows),
        "salesman_name": any(row.salesman_name for row in rows),
        "salesman_code": any(row.salesman_code for row in rows),
        "salesman_type": any(row.salesman_type for row in rows),
        "doc_date": any(row.doc_date for row in rows),
        "document_type": any(row.doc_type for row in rows),
        "document_number": any(row.doc_number for row in rows),
        "payment_mode": any(row.payment_mode for row in rows),
        "document_amount": any(row.doc_amount is not None for row in rows),
        "collected_amount": any(row.collected_amount is not None for row in rows),
        "collection_mode": any(row.collection_mode for row in rows),
        "cheque_no": any(row.cheque_no for row in rows),
    }
    return {
        "sheet_name": rows[0].sheet_name if rows else None,
        "header_row": header_row,
        "row_count": len(display_rows),
        "bank_particulars_matched": sum(1 for p in particulars.values() if p["matched"]),
        "match_summary": match_summary,
        "rerun": rerun,
        "rerun_newly_matched": newly_matched,
        "missing_columns": [field for field, present in present_fields.items() if not present],
        "totals": {
            "document_amount": float(round(document_total, 2)),
            "collected_amount": float(round(collected_total, 2)),
        },
        "rows": display_rows,
        "partially_paid": partially_paid,
        "excess": excess,
        "bank_statement": bank_statement_details_from_rows(
            bank_rows or [], rows, particulars, brt_by_bank, pending="collection_sheet" in missing,
        ),
        "cigarette": {"entries": cig["entries"], "summary": cig["summary"]},
    }