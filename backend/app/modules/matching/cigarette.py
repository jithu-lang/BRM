"""Cigarette receipt register (BRT vouchers) vs collection rows and bank credits. Pure functions."""
from __future__ import annotations

import re
from typing import Any

from app.common.dates import day_month as _dm, fmt_date
from app.common.money import alnum, to_float
from app.modules.matching.references import (
    AMOUNT_TOLERANCE, gkey, parse_cheque_reference, txn_last4, txn_reference,
)


def build_cig_matches(cig_rows: list[Any], collection_rows: list[Any], bank_rows: list[Any], rerun: bool = False) -> dict:
    """Match cigarette receipt register lines (BRT vouchers) to collection rows and bank rows.

    A register bank line carries Ins.No such as '2322 gp 24/10' (last 4 of the UTR,
    instrument, dd/mm) and Ins.Amount.
      * collection: same reference key and the collected amount of the group (or of a
        single row in it) equals Ins.Amount;
      * bank statement: last 4 digits of the UTR equal the register last 4, the credit
        equals Ins.Amount, and the dd/mm agrees with the bank date when one is available.
    Only the BRT number (Vr.No) and its date (Vr.Dt) are surfaced.

    rerun=True (Rerun / the automatic match across dates) uses the same rules: no looser second
    chance. Every module matches on the last 4 digits of the transaction id + amount, or the
    cheque number + amount.
    """
    customers: dict[str, list[str]] = {}
    customer_codes: dict[str, list[str]] = {}
    for r in cig_rows:
        # Customer lines of a voucher: no instrument number and no debit amount (Credit is not used).
        if not getattr(r, "ins_no", None) and not ((to_float(getattr(r, "debit", None)) or 0) > 0) and r.name:
            names = customers.setdefault(r.vr_no, [])
            if r.name not in names:
                names.append(r.name)
            code = str(getattr(r, "code", "") or "").strip()
            codes = customer_codes.setdefault(r.vr_no, [])
            if code and code not in codes:
                codes.append(code)

    groups: dict[str, list[Any]] = {}
    for row in collection_rows:
        key = gkey(getattr(row, "cheque_no", None))
        if key:
            groups.setdefault(key, []).append(row)

    bank_index = []
    bank_credits = []  # every credit line, for the cheque / instrument-number fallback
    for bank in bank_rows:
        credit = to_float(getattr(bank, "credit", None))
        remarks = getattr(bank, "remarks", None) or getattr(bank, "particulars", None)
        txn = txn_reference(remarks) if remarks else None
        last4 = txn_last4(txn) if txn else None
        if credit and credit > 0 and last4:
            dates = {d for d in (_dm(getattr(bank, "value_date", None)), _dm(getattr(bank, "statement_date", None))) if d}
            bank_index.append({"row": bank, "credit": credit, "txn": txn, "last4": last4, "dates": dates,
                               "remarks": str(remarks).strip() if remarks else ""})
        if credit and credit > 0:
            chq_raw = str(getattr(bank, "chq_no", None) or "").strip()
            credit_dates = {d for d in (_dm(getattr(bank, "value_date", None)), _dm(getattr(bank, "statement_date", None))) if d}
            bank_credits.append({
                "row": bank, "credit": credit, "txn": txn, "chq": chq_raw, "dates": credit_dates,
                "chq_key": gkey(chq_raw) if chq_raw else "", "remarks_key": alnum(remarks) if remarks else "",
                "remarks": str(remarks).strip() if remarks else "",
            })

    # Lookups built once (they were scans per register row): bank credits by the last four digits of
    # their reference, and collection groups by (last 4, day, month) of their cheque reference.
    # Lists keep the original order, so the first match picked is the same as before.
    bank_by_last4: dict[str, list[dict]] = {}
    for entry in bank_index:
        bank_by_last4.setdefault(entry["last4"], []).append(entry)
    groups_by_ref: dict[tuple, list[list[Any]]] = {}
    for rows in groups.values():
        other = parse_cheque_reference(rows[0].cheque_no)
        if other and other["day"]:
            groups_by_ref.setdefault((other["last4"], other["day"], other["month"]), []).append(rows)

    def group_hit(rows: list[Any], amount: float) -> list[Any]:
        total = sum(to_float(x.collected_amount) or 0.0 for x in rows)
        if abs(total - amount) <= AMOUNT_TOLERANCE:
            return rows
        single = [x for x in rows if abs((to_float(x.collected_amount) or 0.0) - amount) <= AMOUNT_TOLERANCE]
        return single[:1]

    by_collection: dict[int, dict] = {}
    by_bank: dict[int, dict] = {}
    used_bank: set = set()
    entries = []
    for r in cig_rows:
        ins = str(getattr(r, "ins_no", None) or "").strip()
        debit = to_float(getattr(r, "debit", None)) or 0.0
        amount = debit  # Debit column only; the register's Credit (and Ins.Amount) are ignored
        if not ins or amount <= 0:
            continue
        amounts = [amount]
        parsed = parse_cheque_reference(ins)
        brt = {"vr_no": r.vr_no, "vr_date": fmt_date(r.vr_date or r.ref_date or r.ins_date)}

        candidates = []
        exact = groups.get(gkey(ins))
        if exact:
            candidates.append(exact)
        if parsed and parsed["day"]:
            for rows in groups_by_ref.get((parsed["last4"], parsed["day"], parsed["month"]), []):
                if rows is not exact:
                    candidates.append(rows)
        matched_rows: list[Any] = []
        for rows in candidates:
            hit = [x for x in group_hit(rows, amount) if x.id not in by_collection]
            if hit:
                matched_rows = hit
                break
        for x in matched_rows:
            by_collection[x.id] = brt

        def amount_ok(credit: float, amounts=amounts) -> bool:  # bind this entry's amounts
            return any(abs(credit - a) <= AMOUNT_TOLERANCE for a in amounts)

        bank_entry = None
        bank_by = None
        matched_on_rerun = False
        if parsed:
            day_month = (parsed["day"], parsed["month"]) if parsed["day"] else None
            pool = [e for e in bank_by_last4.get(parsed["last4"], [])
                    if amount_ok(e["credit"]) and getattr(e["row"], "id", None) not in used_bank]
            dated = [e for e in pool if day_month and day_month in e["dates"]]
            pick = dated or pool
            if pick:
                bank_entry, bank_by = pick[0], "UTR last 4 + amount"
        if bank_entry is None:
            # Cheque: the instrument number equals the bank Chq No, or a whole number in the bank
            # remarks (leading zeros ignored, never part of a longer number), and the credit equals
            # the amount.
            ins_key = gkey(ins)
            cheque = _cheque_number(ins)
            if len(ins_key) >= 4 or cheque:
                for e in bank_credits:
                    if getattr(e["row"], "id", None) in used_bank or not amount_ok(e["credit"]):
                        continue
                    if (e["chq_key"] and e["chq_key"] == ins_key) or (cheque and _cheque_in_line(cheque, e)):
                        bank_entry, bank_by = e, "Instrument no + amount"
                        break
        # (No looser second chance on Rerun / the automatic match: the same rule as every module,
        #  last 4 digits of the transaction id + amount, or the cheque number + amount.)
        if bank_entry is not None:
            used_bank.add(getattr(bank_entry["row"], "id", None))
            by_bank[bank_entry["row"].id] = brt

        # Why it did not match the bank statement: remarks and amount are checked separately.
        bank_reason = None
        if bank_entry is None:
            ins_key = gkey(ins)
            remark_hit = (bank_by_last4.get(parsed["last4"]) or [None])[0] if parsed else None
            cheque = _cheque_number(ins)
            if remark_hit is None and (len(ins_key) >= 4 or cheque):
                remark_hit = next((e for e in bank_credits
                                   if (e["chq_key"] and e["chq_key"] == ins_key) or (cheque and _cheque_in_line(cheque, e))), None)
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
            "bank_row_id": getattr(bank_entry["row"], "id", None) if bank_entry else None,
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


def _cheque_number(ins: str) -> str | None:
    """A plain cheque number (digits only, e.g. 001944 -> 1944); None for transfer references."""
    text = str(ins or "").strip()
    return (text.lstrip("0") or "0") if re.fullmatch(r"\d{4,}", text) else None


def _cheque_in_line(number: str, entry: dict) -> bool:
    """The cheque number equals the bank Chq No or a whole number in the remarks (a 4-digit one may
    also be the last 4 digits of the transaction id)."""
    if str(entry.get("chq") or "").strip().lstrip("0") == number:
        return True
    if len(number) <= 4 and entry.get("txn") and txn_last4(entry["txn"]) == number.zfill(4):
        return True  # a 4-digit instrument is the last 4 of the transaction id (as in Tally)
    return any(run.lstrip("0") == number for run in re.findall(r"\d+", entry.get("remarks") or ""))