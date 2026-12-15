"""Tally (Cheque in Hand) receipts ↔ bank statement lines ↔ collection number / BRT.

For each Receipt voucher of a Tally sheet:
  1. the instrument number is read from the narration (or particulars): a cheque number
     ("Chq No 123456", "Cheque 123456"), a transfer reference (UTR / NEFT / RTGS / IMPS / UPI ...),
     or else the longest number of 4+ digits;
  2. bank statement credits (TMB, HDFC or plain) dated from DAYS_BEFORE days before to DAYS_AFTER
     days after the voucher date are searched:
        Matched         same amount and the instrument number in the line's Chq No or Remarks
        Amount matched  same amount only (closest date); the instrument number did not appear
        Not matched     no credit with that amount
     each bank line is used once (full matches are assigned first);
  3. the matched line's collection number and BRT are taken from the saved reconciliation report
     of its date (the same link the Bank Statement module shows).
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from app.modules.bank_accounts.lines import bank_lines, link_of, reference_in, report_links

DAYS_BEFORE = 3
DAYS_AFTER = 7
AMOUNT_TOLERANCE = 0.01
MATCHED, AMOUNT_ONLY, NOT_MATCHED = "Matched", "Amount matched", "Not matched"

_DATE_FORMATS = ("%d-%b-%y", "%d-%b-%Y", "%d/%m/%Y", "%d/%m/%y", "%d-%m-%Y", "%d-%m-%y", "%Y-%m-%d", "%d.%m.%Y")
_CHEQUE = re.compile(r"\b(?:cheque|chq|ch)\.?\s*(?:no\.?|number|#)?\s*[:.#-]?\s*(\d{3,})", re.IGNORECASE)
_TRANSFER = re.compile(r"\b(?:utr|neft|rtgs|imps|upi|ref(?:erence)?|txn|trf)\b\.?\s*(?:no\.?|number|#)?\s*[:./#-]?\s*([A-Z]{0,6}\d{4,})", re.IGNORECASE)


def parse_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value or "").strip()
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def parse_amount(value) -> float:
    text = re.sub(r"(?i)\s*(dr|cr)\.?$", "", str(value or "")).replace(",", "").strip()
    try:
        return abs(float(text)) if text else 0.0
    except ValueError:
        return 0.0


def instrument_of(txn: dict) -> tuple[str, str]:
    """(instrument number as written, digits to look for)."""
    for text in (txn.get("narration"), txn.get("particulars")):
        text = str(text or "")
        for pattern in (_CHEQUE, _TRANSFER):
            found = pattern.search(text)
            if found:
                raw = found.group(1)
                return raw, re.sub(r"\D", "", raw)
    numbers = re.findall(r"\d{4,}", str(txn.get("narration") or ""))
    if numbers:
        best = max(numbers, key=len)
        return best, best
    return "", ""


def is_receipt(txn: dict) -> bool:
    return str(txn.get("vch_type") or "").strip().casefold() == "receipt"


def match_transactions(db, transactions: list[dict]) -> dict:
    receipts = []
    for index, txn in enumerate(transactions):
        if not is_receipt(txn):
            continue
        day = parse_date(txn.get("date"))
        amount = parse_amount(txn.get("debit")) or parse_amount(txn.get("credit"))
        written, ref = instrument_of(txn)
        receipts.append({"index": index, "txn": txn, "day": day, "amount": amount, "instrument": written, "ref": ref})

    dated = [r["day"] for r in receipts if r["day"]]
    lines = bank_lines(db, min(dated) - timedelta(days=DAYS_BEFORE), max(dated) + timedelta(days=DAYS_AFTER)) if dated else []
    credits = [line for line in lines if line["credit"] > 0]
    links = report_links(db, {line["report_date"] for line in credits})

    def candidates(receipt):
        if not receipt["amount"]:
            return []
        found = [line for line in credits if abs(line["credit"] - receipt["amount"]) <= AMOUNT_TOLERANCE
                 and (receipt["day"] is None or -DAYS_BEFORE <= (line["date"] - receipt["day"]).days <= DAYS_AFTER)]
        found.sort(key=lambda line: abs((line["date"] - receipt["day"]).days) if receipt["day"] else 0)
        return found

    used: set[tuple] = set()
    chosen: dict[int, tuple[str, dict | None]] = {}
    for receipt in receipts:  # pass 1: amount + instrument number
        if not receipt["ref"]:
            continue
        line = next((c for c in candidates(receipt) if (c["role"], c["id"]) not in used and reference_in(receipt["ref"], c)), None)
        if line:
            used.add((line["role"], line["id"]))
            chosen[receipt["index"]] = (MATCHED, line)
    for receipt in receipts:  # pass 2: amount only
        if receipt["index"] in chosen:
            continue
        line = next((c for c in candidates(receipt) if (c["role"], c["id"]) not in used), None)
        if line:
            used.add((line["role"], line["id"]))
        chosen[receipt["index"]] = (AMOUNT_ONLY if line else NOT_MATCHED, line)

    rows = []
    summary = {MATCHED: 0, AMOUNT_ONLY: 0, NOT_MATCHED: 0}
    for receipt in receipts:
        status, line = chosen[receipt["index"]]
        summary[status] += 1
        link = link_of(links, line) if line else {}
        if status == MATCHED:
            reason = f"Amount and instrument {receipt['instrument']} found in the {line['bank']} statement."
        elif status == AMOUNT_ONLY:
            reason = ("No instrument number in the narration; matched on amount and date."
                      if not receipt["ref"] else f"Amount found, but {receipt['instrument']} is not in that line's Chq No or Remarks.")
        else:
            reason = "Zero amount." if not receipt["amount"] else (
                f"No bank credit of {receipt['amount']:,.2f} between {DAYS_BEFORE} days before and {DAYS_AFTER} days after the voucher date.")
        rows.append({
            "index": receipt["index"], **receipt["txn"],
            "amount": receipt["amount"], "voucher_date": receipt["day"].isoformat() if receipt["day"] else None,
            "instrument": receipt["instrument"] or None,
            "match": {
                "status": status, "reason": reason,
                "bank": None if not line else {
                    "bank_statement_id": line["id"],
                    "bank": line["bank"],
                    "date": line["date"].isoformat(),
                    "remarks": line["remarks"],
                    "chq_no": line["chq_no"],
                    "credit": line["credit"],
                    "file_name": line["file_name"],
                },
                "collection_number": link.get("collection_number"),
                "brt": link.get("brt"),
                "bank_match_status": link.get("match_status"),
            },
        })
    return {"rows": rows, "summary": {**summary, "receipts": len(receipts), "bank_lines_searched": len(credits)}}
