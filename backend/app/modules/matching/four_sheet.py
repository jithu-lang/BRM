"""Bill-level four-way summary: Collection Sheet is the anchor, the other three are evidence."""
from __future__ import annotations

from decimal import Decimal

from app.common.money import money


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
