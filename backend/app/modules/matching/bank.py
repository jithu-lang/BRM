"""Collection rows vs bank credits (transfers) and challans (numeric cheques). Pure functions."""
from __future__ import annotations

import re
from typing import Any

from app.common.dates import day_month as _dm, fmt_date
from app.common.money import alnum, to_float
from app.modules.matching.references import (
    AMOUNT_TOLERANCE, parse_cheque_reference, txn_code, txn_last4, txn_reference,
)

_DATE_VALUE_REFERENCE_RE = re.compile(
    r"^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?)?|"
    r"\d{1,2}[-/.]\d{1,2}[-/.]\d{4})$"
)


def _is_date_value_reference(value: str) -> bool:
    """A date accidentally stored in Cheque No. is not a bank transaction reference."""
    return bool(_DATE_VALUE_REFERENCE_RE.fullmatch(value.strip()))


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
        "date": fmt_date(getattr(bank, "value_date", None) or getattr(bank, "statement_date", None)),
        "value_date": fmt_date(getattr(bank, "value_date", None)),
        "instrument_number": (getattr(bank, "remarks", None) or getattr(bank, "particulars", None)) if matched else None,
        "amount": entry["credit"],
        "collection_group_amount": group_total,
        "amount_matches": abs(entry["credit"] - group_total) <= AMOUNT_TOLERANCE,
        "bank_row_id": getattr(bank, "id", None) if matched else None,
        "parsed_reference": parsed,
    }


def _txn_identity(entry: dict) -> tuple:
    """One bank transaction, however many copies of its line are pooled (the same line can sit in
    the plain bank statement table and in the TMB / HDFC table, or in a re-uploaded file). A UPI /
    NEFT / IMPS id is unique, so the full id plus the credit identifies the transaction."""
    return (alnum(entry["txn"]), round(entry["credit"], 2))


def _distinct(entries: list[dict]) -> list[dict]:
    """Copies of one transaction collapse onto the first one."""
    seen: set = set()
    out = []
    for entry in entries:
        ident = _txn_identity(entry)
        if ident not in seen:
            seen.add(ident)
            out.append(entry)
    return out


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
    against the uploaded documents using last four digits + amount + the dd/mm in
    the reference compared with the bank statement dates (value date / date): the
    date only picks between credits that already agree on code and amount. A
    challan whose amount differs is never matched on its date alone.
    """
    challan_index: dict[str, list[Any]] = {}
    for challan in challan_rows:
        cheque = str(getattr(challan, "cheque_no", None) or "").strip()
        if cheque.isdigit():
            normalized = cheque.lstrip("0") or "0"
            challan_index.setdefault(normalized, []).append(challan)

    bank_index: list[dict[str, Any]] = []
    for bank in bank_rows:
        credit = to_float(getattr(bank, "credit", None))
        remarks = getattr(bank, "remarks", None) or getattr(bank, "particulars", None)
        txn = txn_reference(remarks) if remarks else None
        last4 = txn_last4(txn) if txn else None
        # Credit of 0 is valid in the data but cannot reconcile to a collected payment.
        if credit is not None and credit > 0 and txn and last4:
            dates = {d for d in (_dm(getattr(bank, "value_date", None)), _dm(getattr(bank, "statement_date", None))) if d}
            bank_index.append({"row": bank, "credit": credit, "txn": txn, "last4": last4, "dates": dates})
    # Bank credits by the last four digits of their reference, in statement order: one lookup per
    # collection row instead of a scan of every bank line.
    by_last4: dict[str, list[dict[str, Any]]] = {}
    for entry in bank_index:
        by_last4.setdefault(entry["last4"], []).append(entry)

    # Sum collection amounts by cheque/reference, allowing one bank payment to
    # settle multiple invoice rows. Ignore blank cheques rather than group them.
    totals: dict[str, float] = {}
    for row in collection_rows:
        reference = str(getattr(row, "cheque_no", None) or "").strip()
        if _is_date_value_reference(reference):
            continue
        key = alnum(reference)
        if key:
            totals[key] = totals.get(key, 0.0) + (to_float(getattr(row, "collected_amount", None)) or 0.0)

    result: dict[int, dict] = {}
    matched_group_transactions: dict[str, dict] = {}
    for row in collection_rows:
        cheque = str(getattr(row, "cheque_no", None) or "").strip()
        if _is_date_value_reference(cheque):
            result[row.id] = {
                "source": "collection_file", "status": "unmatched", "matched": False,
                "kind": "Cheque / reference number", "reference": None,

               "reason": "The collection/food collection file has a date in the cheque/reference field; no transaction was matched. Correct the reference to reconcile this entry.",

            }
            continue
        key = alnum(cheque)
        if not key:
            result[row.id] = {
                "source": None, "status": "unmatched", "matched": False, "kind": None,
                "reference": None, "reason": "No cheque / reference number in the food collection file",
            }
            continue
        group_total = totals.get(key, 0.0)
        row_amount = to_float(getattr(row, "collected_amount", None)) or 0.0

        if re.fullmatch(r"\d+", cheque):
            challan_hits = challan_index.get(cheque.lstrip("0") or "0", [])
            challan = next(
                (c for c in challan_hits if to_float(getattr(c, "cheque_amount", None)) is not None
                 and abs((to_float(c.cheque_amount) or 0.0) - group_total) <= AMOUNT_TOLERANCE),
                challan_hits[0] if challan_hits else None,
            )
            if challan is None:
                result[row.id] = {
                    "source": "challan", "status": "unmatched", "matched": False,
                    "kind": "Cheque no", "reference": cheque,
                    "reason": "Cheque number not found in challan file",
                }
                continue
            challan_amount = to_float(getattr(challan, "cheque_amount", None))
            amount_matches = challan_amount is not None and abs(challan_amount - group_total) <= AMOUNT_TOLERANCE
            result[row.id] = {
                "source": "challan", "status": "matched" if amount_matches else "amount_mismatch", "matched": amount_matches,
                "kind": "Cheque no", "reference": getattr(challan, "cheque_no", None),
                "challan_row_id": getattr(challan, "id", None),
                "collection_number": getattr(row, "collection_number", None),
                "date": fmt_date(getattr(challan, "cheque_date", None)),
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
            code = parsed["last4"] if parsed else txn_code(cheque)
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
                code_hits = by_last4.get(code, [])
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
            # Copies of the same transaction are not "more than one credit".
            amount_candidates = _distinct([
                candidate for candidate in by_last4.get(code, [])
                if abs(candidate["credit"] - group_total) <= AMOUNT_TOLERANCE
            ])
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
    # A transaction settled in the first pass is used, whichever copy of its line was picked.
    used_txns = {_txn_identity(e) for e in bank_index if getattr(e["row"], "id", None) in used_bank_ids}
    group_choice: dict[str, dict] = {}
    for row in collection_rows:
        info = result.get(row.id)
        if not info or info.get("matched"):
            continue
        cheque = str(getattr(row, "cheque_no", None) or "").strip()
        key = alnum(cheque)
        if not key:
            continue
        group_total = totals.get(key, 0.0)

        if info.get("source") == "bank_statement":
            parsed = info.get("parsed_reference") or parse_cheque_reference(cheque)
            if not parsed or parsed.get("day") is None:
                info["reason"] = (info.get("reason") or "Mismatch") + " · no dd/mm found in the reference to validate"
                continue
            if key in group_choice:
                entry = group_choice[key]
            else:
                day_month = (parsed["day"], parsed["month"])
                candidates = [e for e in by_last4.get(parsed["last4"], []) if day_month in e["dates"]]
                free = [e for e in candidates
                        if getattr(e["row"], "id", None) not in used_bank_ids and _txn_identity(e) not in used_txns]
                # Same rule as every module: the amount must be equal too. The date only chooses
                # between credits that already agree on the last 4 digits and the amount.
                pick = _distinct([e for e in free if abs(e["credit"] - group_total) <= AMOUNT_TOLERANCE])
                if len(pick) != 1:
                    info["reason"] = (
                        f"Rerun: no bank credit ending {parsed['last4']} dated {parsed['date']} for {group_total:,.2f}"
                        if not pick else
                        f"Rerun: {len(pick)} bank rows end {parsed['last4']} and are dated {parsed['date']}"
                    )
                    continue
                entry = pick[0]
                group_choice[key] = entry
                used_bank_ids.add(getattr(entry["row"], "id", None))
                used_txns.add(_txn_identity(entry))
            result[row.id] = _bank_result(
                row, entry, group_total, parsed, status="matched", matched=True,
                matched_by=f"Rerun · last 4 ({parsed['last4']}) + amount + date ({parsed['date']})",
            )

        # A challan whose amount differs stays a mismatch (cheque number + amount, as everywhere).

    return result