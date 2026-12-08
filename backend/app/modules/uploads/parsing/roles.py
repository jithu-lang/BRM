"""Header aliases used to identify the four supported source documents."""
import re

ROLE_LABELS = {
    "bank_statement": "Bank Statement", "collection_sheet": "Collection File",
    "challan_statement": "Challan File", "cig_receipt_sheet": "Cigarette Receipts",
}

# Canonical persisted field -> accepted spreadsheet headings.
ROLE_HEADERS = {
    "bank_statement": {
        "statement_date": ["date", "statement date", "txn date", "transaction date"], "value_date": ["value date"],
        "chq_no": ["chq", "chq no", "cheque no", "cheque number", "check no"],
        "remarks": ["remarks", "remark", "narration"],
        "py_no": ["py no", "py number", "payment no"], "particulars": ["particulars", "particular", "description"],
        "debit": ["debit", "debit amount", "withdrawal"], "credit": ["credit", "credit amount", "deposit"],
        "balance": ["balance", "closing balance"],
    },
    "collection_sheet": {
        "collection_date": ["collection date", "date"], "collection_number": ["collection number", "collection no", "collection #"],
        "collection_source": ["collection source"], "collection_salesman_user": ["collection salesman user"],
        "customer_code": ["customer code", "customer id", "outlet id", "party code"],
        "customer_name": ["customer name", "outlet name", "party name"], "beat": ["beat"],
        "salesman_code": ["salesman code", "salesman id"], "salesman_name": ["salesman name", "salesman"],
        "salesman_type": ["salesman type"],
        "doc_date": ["document date", "doc date", "bill date"], "doc_type": ["document type", "doc type"],
        "doc_number": ["document number", "document no", "doc number", "doc no", "bill number", "bill no"],
        "manual_series_no": ["manual series no", "manual series number"], "cash_invoice": ["cash invoice"],
        "doc_amount": ["document amount", "doc amount", "bill amount"], "discount_amount": ["discount amount"],
        "collected_amount": ["collected amount", "collection amount"],
        "collection_mode": ["collection mode", "mode"], "payment_mode": ["payment mode"], "cheque_no": ["cheque no", "chq no"],
        "retail_finance_provider": ["retail finance provider"], "utr_number": ["utr number", "utr no"],
        "total_collection_in_collection_no": ["total collection in collection no"], "status": ["status"],
        "cheque_date": ["cheque date", "chq date"], "bank": ["bank"], "branch": ["branch"],
        "deposited_bank": ["deposited bank"], "bank_transfer_no": ["bank transfer no", "bank transfer number"],
        "transfer_type": ["transfer type"], "transfer_amount": ["transfer amount"], "transfer_date": ["transfer date"],
        "transfer_bank": ["transfer bank"], "transfer_remarks": ["transfer remarks"],
        "collection_creation_date": ["collection creation date"],
    },
    "challan_statement": {
        "serial_no": ["serial no", "serial number", "sr no", "s no", "s no."], "cheque_no": ["cheque no", "cheque number", "chq no"],
        "cheque_date": ["cheque date", "chq date", "date"], "bank": ["bank"], "cheque_amount": ["cheque amount", "chq amount", "amount"],
    },
    "cig_receipt_sheet": {
        "vr_no": ["vr no", "vr number", "voucher no", "voucher number"], "vr_date": ["vr dt", "vr date", "voucher date", "date"],
        "voucher_type": ["type", "voucher type"], "ref_no": ["ref no", "reference no", "reference number"],
        "ref_date": ["ref dt", "ref date"],
        "code": ["code", "customer code"], "name": ["name", "customer name"], "debit": ["debit"],
        "credit": ["credit"], "vr_narration": ["vr narration", "voucher narration", "narration"],
        "detail_narration": ["detail narration"], "ins_no": ["ins no", "instrument no"],
        "ins_date": ["ins dt", "ins date", "instrument date"], "ins_amount": ["ins amount", "instrument amount"],
    },
}

MIN_HEADER_MATCHES = {
    "bank_statement": 4,
    "collection_sheet": 10,
    "challan_statement": 4,
    "cig_receipt_sheet": 8,
}

def normalize_header(value):
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").strip().lower()).strip()

def is_bank_total_row(values):
    """Identify bank-statement summary rows that must not be treated as transactions."""
    if isinstance(values, dict):
        cells = [normalize_header(value) for value in values.values() if value is not None]
    elif isinstance(values, (list, tuple, set)):
        cells = [normalize_header(value) for value in values if value is not None]
    else:
        cells = [normalize_header(values)]
    normalized = " ".join(cell for cell in cells if cell)
    if re.search(r"\btotal\s+transactions?\b", normalized):
        return True
    # Bank exports also use a single-cell "Total" / "Grand Total" label.
    return any(cell in {"total", "grand total", "subtotal", "sub total"} for cell in cells)

def detect_role(headers):
    normalized = {normalize_header(h) for h in headers}
    scores = {}
    for role, fields in ROLE_HEADERS.items():
        aliases = {normalize_header(a) for values in fields.values() for a in values}
        score = len(normalized & aliases)
        scores[role] = score
    ranked = sorted(scores.items(), key=lambda pair: pair[1], reverse=True)
    role, score = ranked[0]
    minimum = MIN_HEADER_MATCHES[role]
    return role if score >= minimum and (len(ranked) == 1 or score > ranked[1][1]) else None
