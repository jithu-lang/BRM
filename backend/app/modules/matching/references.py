"""Reference parsing shared by the matching engines: bank transaction ids, collection cheque
references (<last4><instrument><dd/mm>) and normalised group keys."""
from __future__ import annotations

import re
from typing import Any

from app.common.money import alnum

AMOUNT_TOLERANCE = 0.01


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


def txn_code(cheque: str) -> str | None:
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


def txn_reference(remarks: str) -> str | None:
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


def txn_last4(transaction_id: str) -> str | None:
    digits = re.sub(r"\D", "", str(transaction_id or ""))
    return digits[-4:] if len(digits) >= 4 else None


def gkey(value: Any) -> str:
    """Normalised cheque/reference key: '2322 gp 24/10' == '2322gp24/10'; leading zeros ignored for numbers."""
    key = alnum(value)
    return (key.lstrip("0") or "0") if key.isdigit() else key
