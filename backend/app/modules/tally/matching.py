"""Tally (Cheque in Hand Book) receipts ↔ bank statement credits, with the same rules as the Food
Collection module (matching/bank.py), then the collection number / BRT of the matched line.

Instrument number of a Receipt voucher: the cheque number corrected on the Tally page
(cheque_number), else the token after "Cheque no" in the narration ("Cheque no 0802NF0211"),
else a reference written in the particulars.

Like Food Collection, receipts with the same instrument are one deposit: their amounts are added
up (group total) and the bank credit must equal that total.

  Transfer reference  <last 4 digits of the transaction id><mode><dd/mm>  e.g. 0802NF0211, 7480GP0211
                      -> a bank CREDIT whose transaction id (from the Remarks: UPI/…, NEFT/…, IMPS/…)
                         ends in those 4 digits and whose amount equals the group total. Several
                         candidates: the one dated on the reference's dd/mm, else the nearest date.
  Cheque number       digits only, e.g. 001944
                      -> a bank CREDIT with that number in its Chq No or Remarks (leading zeros
                         ignored) and the group total as amount.
  Status
    Matched         instrument and amount found (each bank line settles one instrument group)
    Amount matched  no instrument match; a credit of the same amount near the voucher date
                    (to review by hand)
    Not matched     nothing found — the reason says what was missing
Bank credits dated DAYS_BEFORE days before to DAYS_AFTER days after the voucher date are searched.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from app.common.money import alnum
from app.modules.bank_accounts.lines import bank_lines, link_of, report_links
from app.modules.matching.references import parse_cheque_reference, txn_code, txn_last4, txn_reference

DAYS_BEFORE = 3
DAYS_AFTER = 7
AMOUNT_TOLERANCE = 0.01
MATCHED, AMOUNT_ONLY, NOT_MATCHED = "Matched", "Amount matched", "Not matched"

_DATE_FORMATS = ("%d-%b-%y", "%d-%b-%Y", "%d/%m/%Y", "%d/%m/%y", "%d-%m-%Y", "%d-%m-%y", "%Y-%m-%d", "%d.%m.%Y")
# "Cheque no 0802NF0211", "Chq No: 001944", "Cheque 7480gp02/11" -> the whole token
_CHEQUE = re.compile(r"\b(?:cheque|chq|ch)\.?\s*(?:no\.?|number|#)?\s*[:.#-]?\s*([A-Za-z0-9][A-Za-z0-9/.\-]*)", re.IGNORECASE)
_TRANSFER = re.compile(r"\b(?:utr|neft|rtgs|imps|upi|ref(?:erence)?|txn|trf)\b\.?\s*(?:no\.?|number|#)?\s*[:./#-]?\s*([A-Z]{0,6}\d{4,}[A-Za-z0-9/]*)", re.IGNORECASE)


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


def instrument_of(txn: dict) -> str:
    """The instrument number as written: corrected cheque number, else the narration, else particulars."""
    corrected = str(txn.get("cheque_number") or "").strip()
    if corrected:
        return corrected
    for text in (txn.get("narration"), txn.get("particulars")):
        text = str(text or "")
        for pattern in (_CHEQUE, _TRANSFER):
            found = pattern.search(text)
            if found and re.search(r"\d{3,}", found.group(1)):
                return found.group(1).strip(" .-/")
    numbers = re.findall(r"\d{4,}", str(txn.get("narration") or ""))
    return max(numbers, key=len) if numbers else ""


def classify(instrument: str) -> dict:
    """kind: transfer (letters in it: last 4 of the transaction id) | cheque (digits only) | none."""
    value = (instrument or "").strip()
    if not value:
        return {"kind": "none"}
    if re.search(r"[A-Za-z]", value):
        parsed = parse_cheque_reference(value)
        code = parsed["last4"] if parsed else txn_code(value)
        if not code:
            return {"kind": "none"}
        return {"kind": "transfer", "code": code, "dm": (parsed["day"], parsed["month"]) if parsed and parsed["day"] else None}
    digits = re.sub(r"\D", "", value).lstrip("0")
    return {"kind": "cheque", "number": digits} if digits else {"kind": "none"}


def is_receipt(txn: dict) -> bool:
    return str(txn.get("vch_type") or "").strip().casefold() == "receipt"


def _runs(text) -> list[str]:
    return [run.lstrip("0") for run in re.findall(r"\d+", str(text or "")) if run.lstrip("0")]


def _cheque_in(number: str, line: dict) -> bool:
    chq = re.sub(r"\D", "", str(line.get("chq_no") or "")).lstrip("0")
    if chq and chq == number:
        return True
    return any(run == number or (len(number) >= 4 and run.endswith(number)) for run in _runs(line.get("remarks")))


def match_transactions(db, transactions: list[dict]) -> dict:
    receipts = []
    for index, txn in enumerate(transactions):
        if not is_receipt(txn):
            continue
        written = instrument_of(txn)
        receipts.append({
            "index": index, "txn": txn, "day": parse_date(txn.get("date")),
            "amount": parse_amount(txn.get("debit")) or parse_amount(txn.get("credit")),
            "instrument": written, "key": alnum(written).lstrip("0") if written else "", **classify(written),
        })

    # Receipts with the same instrument are one deposit (as in Food Collection).
    groups: dict[str, list[dict]] = {}
    for receipt in receipts:
        if receipt["key"]:
            groups.setdefault(receipt["key"], []).append(receipt)
    for members in groups.values():
        total = round(sum(m["amount"] for m in members), 2)
        for member in members:
            member["group_total"], member["group_size"] = total, len(members)
    for receipt in receipts:
        receipt.setdefault("group_total", receipt["amount"])
        receipt.setdefault("group_size", 1)

    dated = [r["day"] for r in receipts if r["day"]]
    lines = bank_lines(db, min(dated) - timedelta(days=DAYS_BEFORE), max(dated) + timedelta(days=DAYS_AFTER)) if dated else []
    credits = [line for line in lines if line["credit"] > 0]
    for line in credits:
        txn = txn_reference(line["remarks"])
        line["_last4"] = txn_last4(txn) if txn else None
    by_last4: dict[str, list[dict]] = {}
    for line in credits:
        if line["_last4"]:
            by_last4.setdefault(line["_last4"], []).append(line)
    links = report_links(db, {line["report_date"] for line in credits})

    def in_window(receipt, line) -> bool:
        return receipt["day"] is None or -DAYS_BEFORE <= (line["date"] - receipt["day"]).days <= DAYS_AFTER

    def same_amount(line, receipt) -> bool:
        return abs(line["credit"] - receipt["group_total"]) <= AMOUNT_TOLERANCE or (
            receipt["group_size"] > 1 and abs(line["credit"] - receipt["amount"]) <= AMOUNT_TOLERANCE)

    def order(receipt):
        def rank(line):
            dm_hit = 0 if receipt.get("dm") and (line["date"].day, line["date"].month) == receipt["dm"] else 1
            distance = abs((line["date"] - receipt["day"]).days) if receipt["day"] else 0
            return (dm_hit, distance)
        return rank

    used: set[tuple] = set()
    chosen: dict[int, tuple[str, dict | None, str]] = {}   # receipt index -> (status, line, how)
    group_line: dict[str, dict] = {}                        # instrument key -> the line of its deposit
    near_miss: dict[int, dict] = {}                         # instrument found, amount differs

    # Pass 1: instrument + amount (the Food Collection rule)
    for receipt in sorted(receipts, key=lambda r: (r["day"] or date.min)):
        key = receipt["key"]
        if key and key in group_line:
            chosen[receipt["index"]] = (MATCHED, group_line[key], chosen_how(receipt))
            continue
        if receipt["kind"] == "transfer":
            hits = [line for line in by_last4.get(receipt["code"], []) if in_window(receipt, line)]
            if not hits:  # remarks without a recognisable transaction id: any number ending in the code
                hits = [line for line in credits if in_window(receipt, line) and any(run.endswith(receipt["code"].lstrip("0") or "0") and len(run) >= 4 for run in _runs(line["remarks"]))]
        elif receipt["kind"] == "cheque":
            hits = [line for line in credits if in_window(receipt, line) and _cheque_in(receipt["number"], line)]
        else:
            continue
        free = [line for line in hits if (line["role"], line["id"]) not in used]
        good = sorted((line for line in free if same_amount(line, receipt)), key=order(receipt))
        if good:
            line = good[0]
            used.add((line["role"], line["id"]))
            if key and abs(line["credit"] - receipt["group_total"]) <= AMOUNT_TOLERANCE:
                group_line[key] = line  # the deposit of the whole group: the other receipts share it
            chosen[receipt["index"]] = (MATCHED, line, chosen_how(receipt))
        elif free:
            near_miss[receipt["index"]] = sorted(free, key=order(receipt))[0]

    # Pass 2: amount only, near the voucher date (to review)
    for receipt in receipts:
        if receipt["index"] in chosen:
            continue
        found = sorted((line for line in credits if (line["role"], line["id"]) not in used and in_window(receipt, line)
                        and abs(line["credit"] - receipt["amount"]) <= AMOUNT_TOLERANCE), key=order(receipt)) if receipt["amount"] else []
        if found:
            used.add((found[0]["role"], found[0]["id"]))
            chosen[receipt["index"]] = (AMOUNT_ONLY, found[0], "Amount and date only")
        else:
            chosen[receipt["index"]] = (NOT_MATCHED, None, "")

    rows = []
    summary = {MATCHED: 0, AMOUNT_ONLY: 0, NOT_MATCHED: 0}
    for receipt in receipts:
        status, line, how = chosen[receipt["index"]]
        summary[status] += 1
        link = link_of(links, line) if line else {}
        rows.append({
            "index": receipt["index"], **receipt["txn"],
            "amount": receipt["amount"], "voucher_date": receipt["day"].isoformat() if receipt["day"] else None,
            "instrument": receipt["instrument"] or None,
            "match": {
                "status": status, "reason": _reason(receipt, status, line, near_miss.get(receipt["index"])),
                "matched_by": how or None,
                "kind": {"transfer": "Transaction ID (last 4 digits)", "cheque": "Cheque number"}.get(receipt["kind"]),
                "group_total": receipt["group_total"], "group_size": receipt["group_size"],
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


def chosen_how(receipt) -> str:
    if receipt["kind"] == "transfer":
        return f"Last 4 digits {receipt['code']} of the transaction id + amount"
    return f"Cheque number {receipt['number']} + amount"


def _reason(receipt, status, line, near) -> str:
    group = f" (total of {receipt['group_size']} receipts with this instrument)" if receipt["group_size"] > 1 else ""
    total = f"{receipt['group_total']:,.2f}"
    if status == MATCHED:
        return f"{chosen_how(receipt)}{group} found in the {line['bank']} statement."
    if status == AMOUNT_ONLY:
        if receipt["kind"] == "none":
            return "No instrument number in the voucher; a credit of the same amount near the voucher date. Check it by hand."
        return f"Instrument {receipt['instrument']} not found; a credit of the same amount near the voucher date. Check it by hand."
    if not receipt["amount"]:
        return "Zero amount."
    if near is not None:
        what = f"ending in {receipt['code']}" if receipt["kind"] == "transfer" else f"with cheque {receipt['number']}"
        return f"The bank credit {what} is {near['credit']:,.2f}, but the receipts total {total}{group}."
    if receipt["kind"] == "transfer":
        return f"No bank credit with a transaction id ending in {receipt['code']} and amount {total}{group}."
    if receipt["kind"] == "cheque":
        return f"No bank credit with cheque {receipt['number']} and amount {total}{group}."
    return f"No instrument number, and no bank credit of {total} near the voucher date."