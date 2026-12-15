"""Header aliases used to identify the four supported source documents."""
import re

ROLE_LABELS = {
    "bank_statement": "Bank Statement", "collection_sheet": "Collection File",
    "challan_statement": "Challan File", "cig_receipt_sheet": "Cigarette Receipts",
    "tmb_receipt": "TMB Statement of Account", "hdfc_receipt": "HDFC Statement of Account",
    "tmb_bank_statement": "TMB Bank Statement", "hdfc_bank_statement": "HDFC Bank Statement",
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
     "tmb_receipt": {
        "account": ["account"], "ou_name": ["ouname", "ou name", "operating unit name", "location"],
        "voucher_date": ["voucher date", "voucher dt"], "voucher_number": ["voucher number", "voucher no"],
        "voucher_type": ["type", "voucher type"], "ref_no": ["ref no", "reference no", "reference number"],
        "ref_date": ["ref dt", "ref date", "reference date"], "remarks": ["remarks", "remark"],
        "particulars": ["particulars", "particular"], "opening": ["opening", "opening balance"],
        "debit": ["debit"], "credit": ["credit"], "closing": ["closing", "closing balance"],
        "allocation": ["allocation"], "allocation_type": ["allocation type"],
        "instrument_number": ["instrumentnumber", "instrument number", "instrument no"],
        "instrument_date": ["instrumentdate", "instrument date", "instrument dt"],
    },
}
# TMB and HDFC Statements of Account have the same headers; the upload type selected
# in the Upload page supplies the bank. Bank statement roles reuse the normal statement headers.
ROLE_HEADERS["hdfc_receipt"] = dict(ROLE_HEADERS["tmb_receipt"])
ROLE_HEADERS["tmb_bank_statement"] = dict(ROLE_HEADERS["bank_statement"])
ROLE_HEADERS["hdfc_bank_statement"] = dict(ROLE_HEADERS["bank_statement"])
# Additional headings used by HDFC Excel bank statements.
ROLE_HEADERS["hdfc_bank_statement"]["chq_no"] += [
    "chq ref no",
    "chq ref number",
    "chq./ref.no.",
]

ROLE_HEADERS["hdfc_bank_statement"]["value_date"] += [
    "value dt",
]

ROLE_HEADERS["hdfc_bank_statement"]["debit"] += [
    "withdrawal amt",
]

ROLE_HEADERS["hdfc_bank_statement"]["credit"] += [
    "deposit amt",
]
MIN_HEADER_MATCHES = {
    "bank_statement": 4,
    "collection_sheet": 10,
    "challan_statement": 4,
    "cig_receipt_sheet": 8,
    "tmb_receipt": 8,
    "hdfc_receipt": 8,
    "tmb_bank_statement": 4,
    "hdfc_bank_statement": 4,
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
    """Detect the four core documents from headers that are not bank-specific."""
    normalized = {normalize_header(h) for h in headers}
    scores = {}
    for role in ("bank_statement", "collection_sheet", "challan_statement", "cig_receipt_sheet"):
        fields = ROLE_HEADERS[role]
        aliases = {normalize_header(alias) for values in fields.values() for alias in values}
        scores[role] = len(normalized & aliases)
    ranked = sorted(scores.items(), key=lambda pair: pair[1], reverse=True)
    role, score = ranked[0]
    return role if score >= MIN_HEADER_MATCHES[role] and score > ranked[1][1] else None


def identify_bank(values):
    """Return TMB/HDFC when a filename or pre-header context identifies the bank."""
    text = " ".join(str(value or "") for value in values).lower()
    if "hdfc" in text:
        return "hdfc"
    if any(token in text for token in ("tmb", "tmbl", "tamilnad", "mercantile")):
        return "tmb"
    return None


def is_statement_of_account(headers):
    """SOA sheets have a distinctive OUName column plus the receipt header fields."""
    normalized = {normalize_header(header) for header in headers}
    has_ou_name = bool(normalized & {"ouname", "ou name", "operating unit name"})
    return has_ou_name and matches_role(headers, "tmb_receipt")

def matches_role(headers, role):
    """Check an explicitly selected upload type against a row of spreadsheet headers."""
    fields = ROLE_HEADERS.get(role)
    if not fields:
        return False
    normalized = {normalize_header(h) for h in headers}
    aliases = {normalize_header(alias) for names in fields.values() for alias in names}
    score = len(normalized & aliases)
    if role == "tmb_bank_statement":
        hdfc_only_headers = {
            "chq ref no",
            "chq ref number",
            "value dt",
            "withdrawal amt",
            "deposit amt",
        }
        if normalized & hdfc_only_headers:
            return False
    if role.endswith("_bank_statement"):
        role = "bank_statement"
    if role == "bank_statement":
        distinguishing = ("value_date", "chq_no", "particulars", "balance", "debit")
        if not any(normalize_header(alias) in normalized for field in distinguishing for alias in fields[field]):
            return False
    return score >= MIN_HEADER_MATCHES.get(role, 4)