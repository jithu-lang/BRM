from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from io import BytesIO
import re

import pandas as pd

from app.modules.uploads.parsing.roles import (
    ROLE_HEADERS, detect_role, identify_bank, is_bank_total_row, is_statement_of_account, matches_role, normalize_header,
)
from app.modules.uploads.parsing.raw_sheets import drop_duplicate_sheets
from app.modules.uploads.parsing.values import json_value
from app.modules.sources.repository import ROLE_MODELS
from app.common.dates import ROLE_DATE_FIELDS

DATE_FIELDS = {"statement_date", "value_date", "collection_date", "doc_date", "cheque_date",
              "transfer_date", "collection_creation_date", "vr_date", "ref_date", "ins_date","voucher_date", "instrument_date"}
NUM_FIELDS = {"debit", "credit", "balance", "doc_amount", "collected_amount", "cheque_amount", "ins_amount",
              "discount_amount", "transfer_amount", "total_collection_in_collection_no", "opening", "closing"}
MONTH_NUMBERS = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
    "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6,
    "jul": 7, "july": 7, "aug": 8, "august": 8, "sep": 9, "sept": 9,
    "september": 9, "oct": 10, "october": 10, "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}


def _parse_date(value):
    """Parse spreadsheet dates using the source workbooks' day/month convention.

    Excel-native dates are kept as parsed by the workbook reader. Text dates support
    slash, dash, and dot separators, optional times, ISO order, and month-name formats.
    When a numeric date is ambiguous (both first fields <= 12), day/month is assumed,
    matching the source workbooks. An unambiguous month/day value such as 11/25/2026
    is still parsed month/day.
    """
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, (datetime, date, pd.Timestamp)):
        return pd.Timestamp(value).to_pydatetime()
    text = str(value).strip()
    match = re.match(r"^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})(?:$|[ T])", text)
    # The uploaded statement uses DD/MM/YYYY for ambiguous text dates.
    dayfirst = True
    if match:
        first, second = int(match.group(1)), int(match.group(2))
        if first <= 12 and second > 12:
            dayfirst = False
    parsed = pd.to_datetime(text, dayfirst=dayfirst, errors="coerce")
    return None if pd.isna(parsed) else parsed.to_pydatetime()


def _sheet_day_month(sheet_name):
    """Return an explicit day/month embedded in a tab name, if present."""
    month_names = "|".join(sorted(MONTH_NUMBERS, key=len, reverse=True))
    patterns = (
        rf"\b(?P<day>\d{{1,2}})(?:st|nd|rd|th)?[\s._-]+(?P<month>{month_names})\b",
        rf"\b(?P<month>{month_names})[\s._-]+(?P<day>\d{{1,2}})(?:st|nd|rd|th)?\b",
    )
    for pattern in patterns:
        match = re.search(pattern, str(sheet_name), re.IGNORECASE)
        if match:
            return int(match.group("day")), MONTH_NUMBERS[match.group("month").lower()]
    return None


def _date_hints(sheet_name, filename):
    """Find explicit day/month hints in a tab or filename, including date ranges."""
    contexts = (str(sheet_name or ""), str(filename or ""))
    hints = set()
    months = set()
    for context in contexts:
        hint = _sheet_day_month(context)
        if hint:
            hints.add(hint)
        for month_name, month_number in MONTH_NUMBERS.items():
            if re.search(rf"(?<![a-z]){re.escape(month_name)}(?![a-z])", context, re.IGNORECASE):
                months.add(month_number)

    # A combined file may identify all days in its name (for example, 4,5,6) while
    # a worksheet supplies the month (for example, "4TH NOV WEB DMS").
    if len(months) == 1:
        month = next(iter(months))
        for context in contexts:
            for match in re.finditer(
                r"(?<!\d)(\d{1,2}(?:(?:\s*[,/&-]\s*)\d{1,2})+)(?!\d)", context
            ):
                for token in re.findall(r"\d{1,2}", match.group(1)):
                    day = int(token)
                    if 1 <= day <= 31:
                        hints.add((day, month))
    return hints


def _correct_contextual_date_rows(document, filename):
    """Repair date values reversed by an upstream locale conversion.

    Excel-native dates are concrete values, so parsing alone cannot recover a date that
    was already stored as (for example) May 11 instead of 5 November. When a tab or
    combined filename explicitly identifies the intended date, correct only rows whose
    stored month/day are the exact inverse of that date. This works on mixed-date sheets
    without changing unrelated dates or rows.
    """
    role = document["role"]
    hints = _date_hints(document.get("sheet_name", ""), filename)
    if not hints:
        return document
    records = document.get("records") or []
    fields = ROLE_DATE_FIELDS[role]
    for record in records:
        for field in fields:
            value = record.get(field)
            if value is None:
                continue
            current_day = value.date() if isinstance(value, datetime) else value
            # Stored 11/05 as May 11 can be corrected to 5 November only when that
            # intended day/month is present in the workbook's explicit context.
            inverse_hints = [
                (day, month) for day, month in hints
                if current_day.day == month and current_day.month == day
            ]
            if len(inverse_hints) != 1:
                continue
            target_day, target_month = inverse_hints[0]
            try:
                corrected = date(current_day.year, target_month, target_day)
            except ValueError:
                continue
            record[field] = (
                value.replace(year=corrected.year, month=corrected.month, day=corrected.day)
                if isinstance(value, datetime) else corrected
            )
    return document


def _coerce(field, value):
    if field in DATE_FIELDS:
        if value is None:
            return None
        try:
            return _parse_date(value)
        except (ValueError, TypeError, AttributeError, OverflowError):
            return None
    value = json_value(value)
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if field in NUM_FIELDS:
        try:
            return Decimal(str(value).replace(",", "").strip())
        except (InvalidOperation, ValueError):
            return None
    if isinstance(value, (dict, list)):
        return str(value)
    return str(value).strip() or None


def _mapped_columns(role, headers):
    aliases = {
        normalize_header(alias): field
        for field, names in ROLE_HEADERS[role].items()
        for alias in names
    }
    mapping = {}
    for index, header in enumerate(headers):
        normalized = normalize_header(header)
        if normalized in aliases:
            mapping[index] = aliases[normalized]
    return mapping


def _bank_statement_document(frame, sheet_name, role="bank_statement"):
    """Extract bank transactions across repeated header blocks, keeping each row's date."""
    header_indices = []
    for idx, row in frame.iterrows():
        cells = [json_value(value) for value in row.tolist()]
        headers = [value for value in cells if value is not None]
        if matches_role(headers, role):
            header_indices.append(idx)
    if not header_indices:
        return None

    records = []
    columns = []
    for block_number, header_index in enumerate(header_indices):
        end = header_indices[block_number + 1] if block_number + 1 < len(header_indices) else len(frame)
        headers = [str(json_value(value)).strip() if json_value(value) is not None else ""
                    for value in frame.iloc[header_index].tolist()]
        mapping = _mapped_columns(role, headers)
        for header in headers:
            if header and header not in columns:
                columns.append(header)

        for row_number, values in enumerate(
            frame.iloc[header_index + 1:end].itertuples(index=False, name=None), start=header_index + 2
        ):
            raw_json = {
                header: json_value(values[index])
                for index, header in enumerate(headers)
                if header and index < len(values) and json_value(values[index]) is not None
            }
            if not raw_json or is_bank_total_row(raw_json):
                continue
            record = {
                field: _coerce(field, values[index])
                for index, field in mapping.items()
                if index < len(values)
            }
            statement_date = record.get("statement_date") or record.get("value_date")
            # Rows without a transaction date are statement totals, notes, or footers,
            # not bank transactions to reconcile or display.
            if statement_date is None:
                continue
            record["statement_day"] = statement_date.date()
            if not any(value is not None for value in record.values()):
                continue
            record.update(sheet_name=str(sheet_name), row_number=row_number, raw_json=raw_json)
            records.append(record)
    return {
        "role": role, "sheet_name": str(sheet_name),
        "header_row": int(header_indices[0]) + 1, "columns": columns, "records": records,
    }


def _role_sheet_document(frame, sheet_name, role):
    """Extract every block of a role in a worksheet, including repeated headers."""
    header_indices = []
    for idx, row in frame.iterrows():
        cells = [json_value(value) for value in row.tolist()]
        headers = [value for value in cells if value is not None]
        account_role = role in {"tmb_receipt", "hdfc_receipt", "tmb_bank_statement", "hdfc_bank_statement"}
        matched = matches_role(headers, role) if account_role else detect_role(headers) == role
        if matched:
            header_indices.append(idx)
    if not header_indices:
        return None

    records = []
    columns = []
    for block_number, header_index in enumerate(header_indices):
        end = header_indices[block_number + 1] if block_number + 1 < len(header_indices) else len(frame)
        headers = [str(json_value(value)).strip() if json_value(value) is not None else ""
                   for value in frame.iloc[header_index].tolist()]
        mapping = _mapped_columns(role, headers)
        for header in headers:
            if header and header not in columns:
                columns.append(header)
        for row_number, values in enumerate(
            frame.iloc[header_index + 1:end].itertuples(index=False, name=None), start=header_index + 2
        ):
            row_values = values
            # Some collection exports keep the normal header row but shift later
            # records one column right without adding a matching header. In the
            # affected rows, Collection Date is blank, the next cell is a date,
            # and that same report date appears in the final unnamed column.
            # Shift only those rows back into alignment before mapping fields.
            if (role == "collection_sheet" and len(values) >= 2 and headers and not headers[-1]
                    and _coerce("collection_date", values[0]) is None
                    and _coerce("collection_date", values[1]) is not None
                    and _coerce("collection_creation_date", values[-1]) is not None):
                row_values = values[1:]
            record = {
                field: _coerce(field, row_values[index])
                for index, field in mapping.items()
                if index < len(row_values) and field in {column.name for column in ROLE_MODELS[role].__table__.columns}
            }
            if role == "collection_sheet" and any(
                normalize_header(record.get(field)).startswith(("total", "grand total"))
                for field in ("customer_name", "collection_number", "doc_number")
            ):
                continue
            if any(value is not None for value in record.values()):
                if "raw_json" in {column.name for column in ROLE_MODELS[role].__table__.columns}:
                    record["raw_json"] = {
                        header: json_value(row_values[index])
                        for index, header in enumerate(headers)
                        if header and index < len(row_values) and json_value(row_values[index]) is not None
                    }
                record.update(sheet_name=str(sheet_name), row_number=row_number)
                records.append(record)
    return {
        "role": role, "sheet_name": str(sheet_name), "header_row": int(header_indices[0]) + 1,
        "columns": columns, "records": records,
    }


def _merge_role_documents(documents):
    """Use one upload per role while retaining rows and metadata from every matching tab."""
    grouped = {}
    for document in documents:
        role = document["role"]
        group = grouped.get(role)
        if group is None:
            group = {
                "role": role, "sheet_name": document["sheet_name"],
                "header_row": document["header_row"], "columns": [],
                "records": [], "sheets": [],
            }
            grouped[role] = group
        sheet = {
            "sheet_name": document["sheet_name"],
            "header_row": document["header_row"],
            "columns": document["columns"],
        }
        group["sheets"].append(sheet)
        for column in document["columns"]:
            if column not in group["columns"]:
                group["columns"].append(column)
        group["records"].extend(document["records"])
    for group in grouped.values():
        group["sheet_name"] = ", ".join(sheet["sheet_name"] for sheet in group["sheets"])
    return list(grouped.values())

class UnnamedBankStatement(ValueError):
    """A bank statement / Statement of Account header was found, but nothing says which bank."""


def read_documents(content: bytes, filename: str, role_override: str | None = None):
    """Read recognized sheets as (role, sheet name, header row, columns, records).

    The bank of a bank statement or Statement of Account is read from the file name, the sheet
    (tab) name and the lines above the header. When such a sheet names no bank and nothing else
    in the file is recognized, UnnamedBankStatement says so (instead of "not recognized").
    """
    suffix = filename.lower().rsplit(".", 1)[-1]
    if suffix == "csv":
        frames = [("Sheet1", pd.read_csv(BytesIO(content), header=None, dtype=object))]
    elif suffix == "xlsx":
        frames = list(pd.read_excel(BytesIO(content), sheet_name=None, header=None, dtype=object).items())
    elif suffix == "xls":
        frames = list(pd.read_excel(BytesIO(content), sheet_name=None, header=None, dtype=object, engine="xlrd").items())
    else:
        raise ValueError("Only CSV, XLSX and XLS files are supported.")
    frames = drop_duplicate_sheets(frames)  # the same sheet twice in one file: read it once
    if role_override and role_override not in ROLE_MODELS:
        raise ValueError("Unknown document type.")
    docs = []
    unnamed_bank_sheets = []
    for sheet_name, frame in frames:
        role = None
        context = [filename, str(sheet_name)]  # grows with each line above the header
        for _, row in frame.iterrows():
            cells = [json_value(v) for v in row.tolist()]
            headers = [v for v in cells if v is not None]
            bank = identify_bank(context)
            context.extend(headers)
            if role_override:
                candidate = role_override if matches_role(headers, role_override) else None
            elif is_statement_of_account(headers):
                candidate = f"{bank}_receipt" if bank else None
                if not bank:
                    unnamed_bank_sheets.append(str(sheet_name))
                    break
            else:
                candidate = detect_role(headers)
                if candidate == "bank_statement":
                    candidate = f"{bank}_bank_statement" if bank else None
                    if not bank:
                        unnamed_bank_sheets.append(str(sheet_name))
                        break
            if candidate:
                role = candidate
                break
        if not role:
            continue
        if role == "bank_statement" or role.endswith("_bank_statement"):
            document = _bank_statement_document(frame, sheet_name, role)
            if document:
                docs.append(_correct_contextual_date_rows(document, filename))
            continue
        document = _role_sheet_document(frame, sheet_name, role)
        if document:
            docs.append(_correct_contextual_date_rows(document, filename))
    if not docs and unnamed_bank_sheets:
        raise UnnamedBankStatement(
            f"This looks like a bank statement or Statement of Account (sheet {', '.join(unnamed_bank_sheets)}), "
            "but the file name, sheet name and the lines above the header do not say TMB or HDFC. "
            "Add TMB or HDFC to the file name (for example \"TMB bank statement 16 Sep.xlsx\") and upload it again.")
    return _merge_role_documents(docs)
