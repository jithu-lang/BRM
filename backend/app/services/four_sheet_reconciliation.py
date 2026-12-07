"""Four-source collection reconciliation engine.

Inputs: Bank Statement, Challan Statement, Collection Sheet, CIG Receipt Sheet.
Headers are detected internally. The Collection File is additionally parsed
into display rows (collection / outlet / salesman / amount / paid) that the
frontend shows after the Reconcile button is clicked.
"""
from __future__ import annotations

import io
import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import pandas as pd

ALIASES = {
    "outlet_name": ["outlet name", "customer name", "party name", "account name", "customer", "outlet", "name"],
    "outlet_id": ["outlet id", "customer code", "customer id", "relative id", "relative code", "code"],
    "salesman_name": ["salesman name", "salesman", "sales person", "ds name", "ds", "sales executive"],
    "salesman_id": ["salesman id", "sales person id", "ds id", "employee id", "salesman code"],
    "bill_id": ["bill id", "bill no", "doc no", "doc number", "invoice no", "invoice number", "document no", "document number", "voucher no"],
    "bill_date": ["bill date", "invoice date", "document date", "doc date", "date"],
    "document_amount": ["document amount", "doc amount", "bill amount", "invoice amount", "total amount", "amount", "total"],
    "collected_amount": ["amount collected", "collected amount", "collection amount", "received amount", "amount received", "paid amount", "receipt amount", "collection", "received", "paid", "credit"],
    "balance": ["balance", "outstanding", "pending amount", "balance amount", "remaining amount"],
    "reference": ["reference", "reference no", "transaction reference", "bank reference", "utr", "rrn", "challan no", "challan number", "receipt no", "receipt number", "document reference", "cheque no", "ref no", "vr no"],
    "transaction_date": ["transaction date", "deposit date", "challan date", "receipt date", "bank date", "vr dt", "date"],
    "transaction_amount": ["deposit amount", "credit amount", "transaction amount", "challan amount", "receipt amount", "amount deposited", "amount received", "cheque amount", "credit", "debit", "amount", "total"],
}

# --- Collection file display fields (order matters for matching priority) ---
COLLECTION_FIELDS = {
    "collection_date": ["collection date", "coll date", "collected date", "receipt date", "date"],
    "collection_number": ["collection number", "collection no", "collection id", "coll no", "coll number", "receipt number", "receipt no"],
    "customer_name": ["customer name", "outlet name", "party name", "customer", "outlet"],
    "customer_code": ["customer code", "outlet code", "outlet id", "customer id", "relative id", "relative code"],
    "salesman_name": ["salesman name", "sales person name", "salesperson name", "ds name", "salesman", "sales person"],
    "salesman_code": ["salesman code", "salesman id", "sales person code", "sales person id", "ds code", "ds id", "employee id"],
    "salesman_type": ["salesman type", "sales person type", "salesperson type", "ds type"],
    "document_type": ["document type", "doc type", "bill type", "invoice type"],
    "document_number": ["document number", "document no", "doc number", "doc no", "bill number", "bill no", "invoice number", "invoice no"],
    "document_amount": ["document amount", "doc amount", "bill amount", "invoice amount"],
    "collected_amount": ["collected amount", "amount collected", "collection amount", "received amount", "amount received", "paid amount"],
    "collection_mode": ["collection mode", "mode of collection", "payment mode", "payment type", "collection type"],
}


def normalize_header(value: Any) -> str:
    s = str(value if value is not None else "").strip().lower()
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def money(value: Any) -> Decimal:
    if value is None or pd.isna(value):
        return Decimal("0")
    s = str(value).strip()
    if not s or s.lower() in {"nan", "none", "-", "—"}:
        return Decimal("0")
    neg = s.startswith("(") and s.endswith(")")
    s = s.replace(",", "")
    s = re.sub(r"[^0-9.\-+]", "", s)
    if s in {"", ".", "-", "+"}:
        return Decimal("0")
    try:
        d = Decimal(s)
    except InvalidOperation:
        return Decimal("0")
    return -d if neg else d


def _header_score(row) -> int:
    values = {normalize_header(v) for v in row if pd.notna(v) and normalize_header(v)}
    return sum(2 for aliases in ALIASES.values() if values.intersection(normalize_header(a) for a in aliases))


def detect_header_and_frame(raw: pd.DataFrame) -> tuple[int, pd.DataFrame]:
    limit = min(50, len(raw))
    scores = [(_header_score(raw.iloc[i].tolist()), i) for i in range(limit)]
    score, header_idx = max(scores, default=(0, 0))
    if score < 4:
        candidates = [(int(raw.iloc[i].notna().sum()), i) for i in range(limit)]
        populated, header_idx = max(candidates, default=(0, 0))
        if populated < 2:
            raise ValueError("Could not detect a table header row. Please check the uploaded sheet.")
    return header_idx, _frame_from_header(raw, header_idx)


def _frame_from_header(raw: pd.DataFrame, header_idx: int) -> pd.DataFrame:
    header = [str(v).strip() if pd.notna(v) else f"blank_{i}" for i, v in enumerate(raw.iloc[header_idx].tolist())]
    seen: dict[str, int] = {}
    unique_headers = []
    for h in header:
        seen[h] = seen.get(h, 0) + 1
        unique_headers.append(h if seen[h] == 1 else f"{h}_{seen[h]}")
    body = raw.iloc[header_idx + 1:].copy()
    body.columns = unique_headers
    return body.dropna(how="all").reset_index(drop=True)


def map_columns(df: pd.DataFrame) -> dict[str, str]:
    """Map each input column at most once, preferring exact and specific aliases."""
    normalized = {col: normalize_header(col) for col in df.columns}
    result: dict[str, str] = {}
    used: set[str] = set()

    # Exact alias matching first; specific fields/aliases win over vague aliases.
    for field, aliases in ALIASES.items():
        for alias in sorted(aliases, key=lambda value: len(normalize_header(value)), reverse=True):
            target = normalize_header(alias)
            hit = next((col for col, norm in normalized.items() if col not in used and norm == target), None)
            if hit is not None:
                result[field] = hit
                used.add(hit)
                break

    # Fuzzy matching is deliberately limited to longer aliases to avoid mapping
    # generic labels such as "date" or "amount" onto multiple fields.
    for field, aliases in ALIASES.items():
        if field in result:
            continue
        candidates = []
        for col, norm in normalized.items():
            if col in used:
                continue
            for alias in aliases:
                target = normalize_header(alias)
                if len(target) >= 5 and target in norm:
                    candidates.append((len(target), col))
        if candidates:
            _, hit = max(candidates, key=lambda item: item[0])
            result[field] = hit
            used.add(hit)
    return result



def _safe_text(v: Any) -> str | None:
    if v is None or pd.isna(v):
        return None
    s = str(v).strip()
    return s if s and s.lower() != "nan" else None


def _date_key(v: Any) -> str | None:
    if v is None or pd.isna(v):
        return None
    parsed = pd.to_datetime(v, errors="coerce", dayfirst=bool(isinstance(v, str) and "/" in v))
    if pd.isna(parsed):
        return None
    return parsed.date().isoformat()


def extract_records(df: pd.DataFrame, sheet_name: str, file_role: str) -> dict:
    header_row, table = detect_header_and_frame(df)
    mapping = map_columns(table)
    # Bank-statement "Credit" is money received, not invoice collection. Avoid the
    # generic alias mapper assigning it to collected_amount and leaving evidence
    # transaction_amount empty. Also retain the free-form bank remarks as reference.
    if file_role == "bank_statement":
        normalized_columns = {column: normalize_header(column) for column in table.columns}
        credit_col = next((column for column, name in normalized_columns.items() if name in {"credit", "credit amount"}), None)
        remarks_col = next((column for column, name in normalized_columns.items() if name in {"remarks", "remark", "narration"}), None)
        if credit_col:
            mapping.pop("collected_amount", None)
            mapping["transaction_amount"] = credit_col
        if remarks_col:
            mapping["reference"] = remarks_col
        # The generic "Date" alias maps to bill_date; in a bank statement it is
        # the transaction date, so rename it before normalizing the record.
        if "bill_date" in mapping and "transaction_date" not in mapping:
            mapping["transaction_date"] = mapping.pop("bill_date")
    records = []
    for _, row in table.iterrows():
        record = {field: _safe_text(row[col]) if col in row.index else None for field, col in mapping.items()}
        for amount_field in ("document_amount", "collected_amount", "balance", "transaction_amount"):
            if record.get(amount_field) is not None:
                record[amount_field] = float(money(record[amount_field]))
        if record.get("bill_date"):
            record["bill_date"] = _date_key(record["bill_date"])
        if record.get("transaction_date"):
            record["transaction_date"] = _date_key(record["transaction_date"])
        if any(record.get(k) for k in ("bill_id", "outlet_id", "reference", "document_amount", "transaction_amount", "collected_amount")):
            records.append(record)
    return {"sheet_name": sheet_name, "header_row_index": header_row, "internal_mapping": mapping, "records": records, "row_count": len(records)}


def _read_raw_sheets(contents: bytes, filename: str) -> list[tuple[str, pd.DataFrame]]:
    suffix = filename.lower().rsplit(".", 1)[-1]
    if suffix == "csv":
        raw = pd.read_csv(io.BytesIO(contents), header=None, dtype=object, sep=None, engine="python")
        return [("CSV", raw)]
    if suffix not in {"xlsx", "xls"}:
        raise ValueError(f"Unsupported file type: .{suffix}. Upload CSV/XLS/XLSX.")
    sheets = pd.read_excel(io.BytesIO(contents), sheet_name=None, header=None, dtype=object)
    return [(str(name), raw) for name, raw in sheets.items()]


def read_uploaded_workbook(contents: bytes, filename: str) -> list[dict]:
    parsed = []
    for name, raw in _read_raw_sheets(contents, filename):
        if raw.empty:
            parsed.append({"sheet_name": name, "header_row_index": None, "internal_mapping": {}, "records": [], "row_count": 0})
        else:
            parsed.append(extract_records(raw, name, filename))
    return parsed


# ----------------------------------------------------------------------------
# Collection file -> display rows
# ----------------------------------------------------------------------------
_ALL_COLLECTION_ALIASES = {normalize_header(a) for al in COLLECTION_FIELDS.values() for a in al}


def _collection_header_score(row) -> int:
    return sum(1 for v in row if pd.notna(v) and normalize_header(v) in _ALL_COLLECTION_ALIASES)


def _map_collection_columns(columns) -> dict[str, str]:
    normalized = {c: normalize_header(c) for c in columns}
    used: set[str] = set()
    mapping: dict[str, str] = {}
    # pass 1: exact matches, in alias priority order
    for field, aliases in COLLECTION_FIELDS.items():
        for alias in aliases:
            hit = next((c for c, n in normalized.items() if c not in used and n == normalize_header(alias)), None)
            if hit:
                mapping[field] = hit
                used.add(hit)
                break
    # pass 2: "contains" matches (longest alias first) for fields still missing
    for field, aliases in COLLECTION_FIELDS.items():
        if field in mapping:
            continue
        for alias in sorted(aliases, key=len, reverse=True):
            a = normalize_header(alias)
            if len(a) < 6:  # avoid vague matches on short words such as "date"
                continue
            hit = next((c for c, n in normalized.items() if c not in used and a in n), None)
            if hit:
                mapping[field] = hit
                used.add(hit)
                break
    return mapping


def _cell_text(v: Any) -> str | None:
    if v is None or (not isinstance(v, (list, tuple)) and pd.isna(v)):
        return None
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    s = str(v).strip()
    return s if s and s.lower() not in {"nan", "none", "nat"} else None


def _display_date(v: Any) -> str | None:
    if v is None or pd.isna(v):
        return None
    if isinstance(v, (datetime, date, pd.Timestamp)):
        return pd.Timestamp(v).strftime("%d/%m/%Y")
    s = str(v).strip()
    if not s:
        return None
    parsed = pd.to_datetime(s, errors="coerce", dayfirst=True)
    return s if pd.isna(parsed) else parsed.strftime("%d/%m/%Y")


def extract_collection_details(contents: bytes, filename: str) -> dict:
    """Parse the Collection File into the 12 display fields used by the UI."""
    best = None  # (score, sheet_name, raw, header_idx)
    for name, raw in _read_raw_sheets(contents, filename):
        if raw.empty:
            continue
        for i in range(min(50, len(raw))):
            score = _collection_header_score(raw.iloc[i].tolist())
            if best is None or score > best[0]:
                best = (score, name, raw, i)
    if best is None or best[0] < 3:
        raise ValueError("Could not find the collection table header (expected columns such as Collection Date, Customer Name, Document Number, Collected Amount).")

    _, sheet_name, raw, header_idx = best
    table = _frame_from_header(raw, header_idx)
    mapping = _map_collection_columns(table.columns)

    rows = []
    for _, r in table.iterrows():
        row = {}
        for field in COLLECTION_FIELDS:
            col = mapping.get(field)
            value = r[col] if col in r.index else None
            if field == "collection_date":
                row[field] = _display_date(value)
            elif field in ("document_amount", "collected_amount"):
                row[field] = float(money(value))
            else:
                row[field] = _cell_text(value)
        # skip blank rows and sheet total/footer rows
        if not any(row.get(k) for k in ("collection_number", "customer_name", "document_number")):
            continue
        if (row.get("customer_name") or "").lower().startswith(("total", "grand total")):
            continue
        rows.append(row)

    # Document amounts repeat on every collection line of the same bill, so the
    # document total counts each (customer, document) only once.
    seen, document_total = set(), Decimal("0")
    for row in rows:
        customer_key = (row.get("customer_code") or row.get("customer_name") or "").strip().lower()
        document_key = (row.get("document_number") or "").strip().lower()
        key = (customer_key, document_key)
        if document_key and key in seen:
            continue
        if document_key:
            seen.add(key)
        document_total += money(row["document_amount"])
    collected_total = sum((money(r["collected_amount"]) for r in rows), Decimal("0"))

    return {
        "sheet_name": sheet_name,
        "header_row": header_idx + 1,
        "row_count": len(rows),
        "missing_columns": [f for f in COLLECTION_FIELDS if f not in mapping],
        "totals": {"document_amount": float(round(document_total, 2)), "collected_amount": float(round(collected_total, 2))},
        "rows": rows,
    }


def _match_key(record: dict) -> tuple[str, str]:
    return ((record.get("outlet_id") or "").strip().lower(), (record.get("bill_id") or "").strip().lower())


def reconcile_four_sheets(bank: dict, challan: dict, collection: dict, cig_receipt: dict) -> dict:
    """Collection Sheet is the bill-level anchor; evidence files are not blindly added."""
    collection_rows = [r for sh in collection.get("sheets", []) for r in sh.get("records", [])]
    bank_rows = [r for sh in bank.get("sheets", []) for r in sh.get("records", [])]
    challan_rows = [r for sh in challan.get("sheets", []) for r in sh.get("records", [])]
    cig_rows = [r for sh in cig_receipt.get("sheets", []) for r in sh.get("records", [])]

    bills: dict[tuple[str, str], dict] = {}
    for r in collection_rows:
        key = _match_key(r)
        if not key[1]:
            continue
        item = bills.setdefault(key, {
            "outlet_name": r.get("outlet_name"), "outlet_relative_id": r.get("outlet_id"),
            "salesman_name": r.get("salesman_name"), "salesman_id": r.get("salesman_id"),
            "bill_id": r.get("bill_id"), "bill_date": r.get("bill_date"),
            "document_amount": None, "amount_collected": Decimal("0"), "collection_rows": 0,
        })
        if item["document_amount"] is None and r.get("document_amount") is not None:
            item["document_amount"] = money(r["document_amount"])
        if r.get("collected_amount") is not None:
            item["amount_collected"] += money(r["collected_amount"])
        elif r.get("balance") is not None and r.get("document_amount") is not None:
            item["amount_collected"] += max(Decimal("0"), money(r["document_amount"]) - money(r["balance"]))
        item["collection_rows"] += 1

    def evidence_match(rows, bill):
        matched = []
        outlet_id, bill_id = _match_key(bill)
        for r in rows:
            r_outlet, r_bill = _match_key(r)
            if bill_id and r_bill and bill_id == r_bill and (not outlet_id or not r_outlet or outlet_id == r_outlet):
                matched.append(r)
        return matched

    def evidence_total(rows):
        return sum((money(r.get("transaction_amount")) for r in rows if r.get("transaction_amount") is not None), Decimal("0"))

    results = []
    for bill in bills.values():
        amount = bill["document_amount"]
        collected = bill["amount_collected"]
        balance = max(Decimal("0"), (amount or Decimal("0")) - collected)
        bm = evidence_match(bank_rows, bill)
        cm = evidence_match(challan_rows, bill)
        rm = evidence_match(cig_rows, bill)
        statuses = []
        if amount is None:
            statuses.append("DOCUMENT_AMOUNT_MISSING")
        if collected <= 0:
            statuses.append("UNPAID")
        elif balance > 0:
            statuses.append("PARTIALLY_COLLECTED")
        else:
            statuses.append("FULLY_COLLECTED")
        if collected > 0 and not (bm or cm or rm):
            statuses.append("COLLECTION_NOT_VERIFIED_IN_SUPPORTING_FILES")
        results.append({
            **{k: v for k, v in bill.items() if k != "amount_collected"},
            "document_amount": float(amount) if amount is not None else None,
            "amount_collected": float(collected), "balance": float(balance),
            "bank_matched_rows": len(bm), "bank_evidence_amount": float(evidence_total(bm)),
            "challan_matched_rows": len(cm), "challan_evidence_amount": float(evidence_total(cm)),
            "cig_receipt_matched_rows": len(rm), "cig_receipt_evidence_amount": float(evidence_total(rm)),
            "status": statuses,
        })
    total_document_amount = sum((money(r.get("document_amount")) for r in results), Decimal("0"))
    total_collected_amount = sum((money(r.get("amount_collected")) for r in results), Decimal("0"))
    total_balance = max(Decimal("0"), total_document_amount - total_collected_amount)
    return {
        "bill_count": len(results),
        "totals": {
            "document_amount": float(round(total_document_amount, 2)),
            "amount_collected": float(round(total_collected_amount, 2)),
            "balance": float(round(total_balance, 2)),
        },
        "bills": results,
    }