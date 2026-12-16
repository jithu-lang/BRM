"""Tally (Cheque in Hand Book) receipts <-> bank statement credits, with the same rules as the Food
Collection module (matching/bank.py), then the collection number / BRT of the matched line.

Instrument number of a Receipt voucher: the cheque number corrected on the Tally page
(cheque_number), else the token after "Cheque no" in the narration ("Cheque no 0802NF0211"),
else a reference written in the particulars.

  Transfer reference  <last 4 digits of the transaction id><mode><dd/mm>  e.g. 0802NF0211, 7480GP0211
                      -> a bank CREDIT whose transaction id (UPI/…, NEFT/…, IMPS/… in the Remarks)
                         ends in those 4 digits. Several candidates: the one dated on the reference's
                         dd/mm first, else the nearest date.
  Cheque number       digits only, e.g. 001944
                      -> a bank CREDIT with that number as its Chq No or as a whole number in the
                         Remarks (leading zeros ignored); a 4-digit number may also be the last 4 digits
                         of the transaction id (2010 -> NEFT/…/SBIN126311202010).

  Receipts with the same instrument are one group. A bank credit settles the whole group, or the
  receipts of it whose amounts add up to the credit (one reference paid in two transfers, or one
  transfer paying several vouchers). The amount must be equal (to the paisa), as in every module.
  The credit may come in up to CODE_DAYS_BEFORE days before the voucher date (cheque-in-hand
  vouchers are often booked days later) or near the reference's dd/mm.
  REJECT / RETURN lines are bounces, never deposits: a receipt whose instrument is on one is
  reported as bounced. A second voucher with the same instrument and amount, whose only bank credit
  is already matched, is reported as a possible duplicate.

  Status
    Matched         instrument and amount found (each bank line settles one instrument group)
    Amount matched  no instrument match; a credit of the same amount near the voucher date
                    (to review by hand)
    Not matched     nothing found — the reason says what was missing (bounced, duplicate, amount differs …)
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from app.common.money import alnum
from app.modules.bank_accounts.lines import bank_lines, link_of, report_links
from app.modules.matching.references import parse_cheque_reference, txn_code, txn_last4, txn_reference

DAYS_BEFORE = 3          # amount-only search, around the voucher date
DAYS_AFTER = 7
CODE_DAYS_BEFORE = 15    # instrument found: the credit may be this many days before the voucher
AMOUNT_TOLERANCE = 0.01
MAX_SUBSET = 14
MATCHED, AMOUNT_ONLY, NOT_MATCHED = "Matched", "Amount matched", "Not matched"

_DATE_FORMATS = ("%d-%b-%y", "%d-%b-%Y", "%d/%m/%Y", "%d/%m/%y", "%d-%m-%Y", "%d-%m-%y", "%Y-%m-%d", "%d.%m.%Y")
# "Cheque no 0802NF0211", "Chq No: 001944", "Cheque 7480gp02/11" -> the whole token
_CHEQUE = re.compile(r"\b(?:cheque|chq|ch)\.?\s*(?:no\.?|number|#)?\s*[:.#-]?\s*([A-Za-z0-9][A-Za-z0-9/.\-]*)", re.IGNORECASE)
# Returned / bounced items are not deposits: "REJECT:000144:FUNDSINSUFFICIENT", "RETURN ..."
_BOUNCE = re.compile(r"\s*(?:REJECT|RETURN|RTN|CHQ\s*RET|BOUNCE)", re.IGNORECASE)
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


def _instrument_in(receipt: dict, line: dict) -> bool:
    if receipt["kind"] == "cheque":
        return _cheque_in(receipt["number"], line)
    if receipt["kind"] == "transfer":
        tail = receipt["code"].lstrip("0") or "0"
        return any(run.endswith(tail) and len(run) >= 4 for run in _runs(line["remarks"]))
    return False


def _cheque_in(number: str, line: dict) -> bool:
    chq = re.sub(r"\D", "", str(line.get("chq_no") or "")).lstrip("0")
    if chq and chq == number:
        return True
    # A 4-digit instrument (2010) is often the last 4 of the transaction id: NEFT/…/SBIN126311202010.
    if len(number) <= 4 and line.get("_last4") == number.zfill(4):
        return True
    return any(run == number for run in _runs(line.get("remarks")))  # a whole number, never part of a longer one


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
    lines = bank_lines(db, min(dated) - timedelta(days=CODE_DAYS_BEFORE), max(dated) + timedelta(days=DAYS_AFTER)) if dated else []
    credits = [line for line in lines if line["credit"] > 0 and not _BOUNCE.match(str(line["remarks"] or ""))]
    bounces = [line for line in lines if _BOUNCE.match(str(line["remarks"] or ""))]
    for line in credits:
        txn = txn_reference(line["remarks"])
        line["_last4"] = txn_last4(txn) if txn else None
    by_last4: dict[str, list[dict]] = {}
    for line in credits:
        if line["_last4"]:
            by_last4.setdefault(line["_last4"], []).append(line)
    links = report_links(db, {line["report_date"] for line in credits})
    for receipt in receipts:
        receipt["ref_day"] = _ref_day(receipt.get("dm"), receipt["day"])

    def in_window(receipt, line) -> bool:
        return receipt["day"] is None or -DAYS_BEFORE <= (line["date"] - receipt["day"]).days <= DAYS_AFTER

    def code_window(receipt, line) -> bool:
        """Instrument found: the money may come in up to CODE_DAYS_BEFORE days before the voucher
        (cheque-in-hand entries are often booked days later), or near the reference's dd/mm."""
        if receipt["day"] is None:
            return True
        gap = (line["date"] - receipt["day"]).days
        if -CODE_DAYS_BEFORE <= gap <= DAYS_AFTER:
            return True
        return receipt["ref_day"] is not None and abs((line["date"] - receipt["ref_day"]).days) <= 2

    def order(receipt):
        def rank(line):
            dm_hit = 0 if receipt.get("dm") and (line["date"].day, line["date"].month) == receipt["dm"] else 1
            distance = abs((line["date"] - receipt["day"]).days) if receipt["day"] else 0
            return (dm_hit, distance)
        return rank

    def candidates(receipt) -> list[dict]:
        if receipt["kind"] == "transfer":
            return [line for line in by_last4.get(receipt["code"], []) if code_window(receipt, line)]
        if receipt["kind"] == "cheque":
            return [line for line in credits if code_window(receipt, line) and _cheque_in(receipt["number"], line)]
        return []

    used: set[tuple] = set()
    chosen: dict[int, tuple[str, dict | None, str]] = {}   # receipt index -> (status, line, how)
    shared: dict[int, list[dict]] = {}                      # receipt index -> the receipts sharing its line
    near_miss: dict[int, dict] = {}                         # instrument found, amount differs
    duplicate_of: dict[int, dict] = {}                      # same instrument + amount already settled
    bounced: dict[int, dict] = {}                           # a REJECT / RETURN line carries the instrument

    def settle(members, line, how):
        used.add((line["role"], line["id"]))
        for member in members:
            chosen[member["index"]] = (MATCHED, line, how)
            shared[member["index"]] = members

    # Pass 1: instrument + amount (the Food Collection rule). Receipts with the same instrument are
    # one group; a bank credit settles the whole group, or the receipts of it whose amounts add up
    # to the credit (a group paid in more than one transfer, or a cheque entered twice).
    order_groups = sorted(groups.values(), key=lambda ms: min((m["day"] or date.min) for m in ms))
    order_groups += [[r] for r in receipts if not r["key"]]
    for members in order_groups:
        members = sorted((m for m in members if m["kind"] in ("transfer", "cheque") and m["amount"]),
                         key=lambda m: (m["day"] or date.min, m["index"]))
        if not members:
            continue
        lead = members[0]
        pool = {}
        for member in members:  # each receipt's own date window: a group can span several days
            for line in candidates(member):
                pool.setdefault((line["role"], line["id"]), line)
        lines_for = sorted((line for key, line in pool.items() if key not in used), key=order(lead))
        for tolerance, label in ((AMOUNT_TOLERANCE, ""),):
            for line in lines_for:
                open_members = [m for m in members if m["index"] not in chosen]
                if not open_members:
                    break
                if (line["role"], line["id"]) in used:
                    continue
                subset = _subset(open_members, line["credit"], tolerance, line["date"])
                if subset:
                    diff = round(line["credit"] - sum(m["amount"] for m in subset), 2)
                    how = chosen_how(lead) + (f" (bank credit differs by {abs(diff):,.2f}: {label})" if abs(diff) > AMOUNT_TOLERANCE else "")
                    settle(subset, line, how)
        for member in members:
            if member["index"] in chosen:
                continue
            free = [line for line in candidates(member) if (line["role"], line["id"]) not in used]
            bounce = next((line for line in bounces if code_window(member, line) and _instrument_in(member, line)), None)
            if bounce is not None:
                bounced[member["index"]] = bounce
            twin = next((other for other in members if other["index"] in chosen and other is not member
                         and abs(other["amount"] - member["amount"]) <= AMOUNT_TOLERANCE
                         and abs(chosen[other["index"]][1]["credit"] - member["amount"]) <= AMOUNT_TOLERANCE), None)
            if twin is not None and bounce is None:
                duplicate_of[member["index"]] = twin
                continue
            if free:
                near_miss[member["index"]] = sorted(free, key=order(member))[0]

    # Pass 2: amount only, near the voucher date (to review)
    for receipt in receipts:
        if receipt["index"] in chosen:
            continue
        if receipt["index"] in duplicate_of or receipt["index"] in bounced:
            chosen[receipt["index"]] = (NOT_MATCHED, None, "")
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
        mates = shared.get(receipt["index"]) or [receipt]
        receipt["share_total"], receipt["share_size"] = round(sum(m["amount"] for m in mates), 2), len(mates)
        rows.append({
            "index": receipt["index"], **receipt["txn"],
            "amount": receipt["amount"], "voucher_date": receipt["day"].isoformat() if receipt["day"] else None,
            "instrument": receipt["instrument"] or None,
            "match": {
                "status": status, "reason": _reason(receipt, status, line, near_miss.get(receipt["index"]), duplicate_of.get(receipt["index"]), how, bounced.get(receipt["index"])),
                "matched_by": how or None,
                "kind": {"transfer": "Transaction ID (last 4 digits)", "cheque": "Cheque number"}.get(receipt["kind"]),
                "group_total": receipt["share_total"], "group_size": receipt["share_size"],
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


def _reason(receipt, status, line, near, twin=None, how="", bounce=None) -> str:
    group = f" (total of {receipt['group_size']} receipts with this instrument)" if receipt["group_size"] > 1 else ""
    total = f"{receipt['group_total']:,.2f}"
    if status == MATCHED:
        shared = f" (shared by {receipt['share_size']} receipts, total {receipt['share_total']:,.2f})" if receipt["share_size"] > 1 else ""
        return f"{how}{shared} found in the {line['bank']} statement."
    if status == AMOUNT_ONLY:
        if receipt["kind"] == "none":
            return "No instrument number in the voucher; a credit of the same amount near the voucher date. Check it by hand."
        return f"Instrument {receipt['instrument']} not found; a credit of the same amount near the voucher date. Check it by hand."
    if not receipt["amount"]:
        return "Zero amount."
    if bounce is not None:
        return f"Bounced: the bank returned it on {bounce['date'].strftime('%d %b')} ({bounce['remarks']}, {bounce['credit'] or bounce['debit']:,.2f})."
    if twin is not None:
        other = twin["txn"]
        return (f"Possible duplicate: voucher {other.get('vch_no') or '?'} ({other.get('date') or '?'}) has the same "
                f"instrument {twin['instrument']} and amount, and the only bank credit for it is already matched to that voucher.")
    if near is not None:
        what = f"ending in {receipt['code']}" if receipt["kind"] == "transfer" else f"with cheque {receipt['number']}"
        diff = near["credit"] - receipt["amount"]
        return (f"The bank credit {what} ({near['date'].strftime('%d %b')}) is {near['credit']:,.2f}, but this receipt is "
                f"{receipt['amount']:,.2f} (difference {diff:+,.2f}){group}.")
    if receipt["kind"] == "transfer":
        return f"No bank credit with a transaction id ending in {receipt['code']} and amount {total}{group}."
    if receipt["kind"] == "cheque":
        return f"No bank credit with cheque {receipt['number']} and amount {total}{group}."
    return f"No instrument number, and no bank credit of {total} near the voucher date."


def _ref_day(dm, voucher_day):
    """The reference's dd/mm as a date in the voucher's year (or the year before, for Dec refs in Jan)."""
    if not dm or voucher_day is None:
        return None
    best = None
    for year in (voucher_day.year - 1, voucher_day.year, voucher_day.year + 1):
        try:
            day = date(year, dm[1], dm[0])
        except ValueError:
            continue
        if best is None or abs((day - voucher_day).days) < abs((best - voucher_day).days):
            best = day
    return best


def _subset(members, target, tolerance, line_day):
    """Receipts whose amounts add up to the bank credit: all of them first, else the best subset
    (most receipts, then nearest to the credit's date). Small groups only (2^n search)."""
    total = sum(m["amount"] for m in members)
    if abs(total - target) <= tolerance:
        return list(members)
    n = len(members)
    if n > MAX_SUBSET or n < 2:
        return None
    best, best_key = None, None
    for mask in range(1, (1 << n) - 1):
        pick = [members[i] for i in range(n) if mask >> i & 1]
        if abs(sum(m["amount"] for m in pick) - target) > tolerance:
            continue
        spread = sum(abs((m["day"] - line_day).days) for m in pick if m["day"])
        key = (-len(pick), spread)
        if best_key is None or key < best_key:
            best, best_key = pick, key
    return best