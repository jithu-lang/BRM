"""Turn stored rows + matching results into the report payload every page shows."""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from app.common.dates import fmt_date
from app.common.money import alnum, to_float
from app.modules.matching.bank import build_bank_particulars
from app.modules.matching.cigarette import build_cig_matches
from app.modules.matching.references import AMOUNT_TOLERANCE, txn_last4, txn_reference
from app.modules.sources.models import BankStatementRow, ChallanRow, CollectionRow
from app.modules.uploads.parsing.values import json_value


def to_reconciliation_records(role: str, rows: list[Any]) -> list[dict]:
    """Adapt persisted role rows to the canonical reconciliation fields."""
    records = []
    for row in rows:
        if role == "bank_statement":
            transaction_id = txn_reference(row.remarks or row.particulars)
            transaction_last4 = txn_last4(transaction_id) if transaction_id else None
            record = {
                "transaction_date": row.statement_date or row.value_date,
                "reference": transaction_id or row.chq_no or row.py_no or row.remarks or row.particulars,
                "transaction_id": transaction_id,
                "transaction_id_last4": transaction_last4,
                "transaction_amount": row.credit,
                "bill_id": row.py_no,
                "debit_amount": row.debit,
                "balance": row.balance,
            }
        elif role == "collection_sheet":
            record = {
                "outlet_name": row.customer_name,
                "outlet_id": row.customer_code,
                "salesman_name": row.salesman_name,
                "salesman_id": row.salesman_code,
                "bill_id": row.doc_number,
                "bill_date": row.doc_date,
                "document_amount": row.doc_amount,
                "collected_amount": row.collected_amount,
            }
        elif role == "challan_statement":
            record = {
                "reference": row.cheque_no,
                "transaction_date": row.cheque_date,
                "transaction_amount": row.cheque_amount,
            }
        else:
            cig_amounts = [row.debit]  # the cigarette register is read by its Debit amount only (Credit is ignored)
            cig_amount = next((amount for amount in cig_amounts if amount is not None and amount != 0), None)
            if cig_amount is None:
                cig_amount = next((amount for amount in cig_amounts if amount is not None), None)
            record = {
                "bill_id": row.ref_no,
                "reference": row.ref_no or row.ins_no or row.vr_no,
                "outlet_id": row.code,
                "outlet_name": row.name,
                "transaction_date": row.vr_date or row.ref_date or row.ins_date,
                "transaction_amount": cig_amount,
            }
        for field in ("document_amount", "collected_amount", "transaction_amount"):
            if record.get(field) is not None:
                record[field] = float(record[field])
        records.append(record)
    return records


def bank_statement_details_from_rows(
    bank_rows: list[Any], collection_rows: list[Any], particulars: dict[int, dict],
    brt_by_bank: dict[int, dict] | None = None,
    pending: bool = False,
) -> dict:
    """Every column of the uploaded bank sheet plus the linked collection number and BRT no/date.

    pending=True means the Food Collection File is not uploaded yet, so an unlinked credit is
    "Pending" (waiting for the file) rather than "Unmatched".
    """
    links: dict[int, list[str]] = {}
    for row in collection_rows:
        info = particulars.get(row.id) or {}
        bank_id = info.get("bank_row_id")
        if info.get("matched") and bank_id is not None and row.collection_number:
            numbers = links.setdefault(bank_id, [])
            if row.collection_number not in numbers:
                numbers.append(row.collection_number)
    by_number = {alnum(r.collection_number): r.collection_number for r in collection_rows if r.collection_number}

    columns: list[str] = []
    rows_out = []
    matched_count = 0
    for bank in bank_rows:
        values = bank.raw_json if isinstance(getattr(bank, "raw_json", None), dict) else None
        if values is None:  # uploads made before raw_json existed
            fallback = {
                "Date": bank.statement_date, "Value Date": bank.value_date, "Chq No": bank.chq_no,
                "Remarks": bank.remarks, "PY No": bank.py_no, "Particulars": bank.particulars,
                "Debit": bank.debit, "Credit": bank.credit, "Balance": bank.balance,
            }
            values = {k: json_value(v) for k, v in fallback.items() if v is not None}
        for name in values:
            if name not in columns:
                columns.append(name)

        numbers = list(links.get(bank.id, []))
        linked_by = "match" if numbers else None
        if not numbers and bank.py_no and alnum(bank.py_no) in by_number:
            numbers, linked_by = [by_number[alnum(bank.py_no)]], "py_no"
        credit = to_float(bank.credit) or 0.0
        if numbers:
            status = "Matched"
            matched_count += 1
        else:
            status = ("Pending" if pending else "Unmatched") if credit > 0 else "—"
        rows_out.append({
            "bank_row_id": bank.id,
            "row_number": bank.row_number,
            "values": values,
            "py_no": bank.py_no,
            "collection_number": ", ".join(numbers) or None,
            "linked_by": linked_by,
            "brt": (brt_by_bank or {}).get(bank.id),
            "match_status": status,
        })
    return {"columns": columns, "row_count": len(rows_out), "matched": matched_count, "rows": rows_out}


def collection_details_from_rows(
    rows: list[CollectionRow],
    header_row: int | None = None,
    bank_rows: list[BankStatementRow] | None = None,
    challan_rows: list[ChallanRow] | None = None,
    rerun: bool = False,
    cig_rows: list[Any] | None = None,
    missing_roles: set[str] | None = None,
) -> dict:
    """Build every module's data (collection, bank, carry forward, partial, excess) from stored rows.

    missing_roles lists the source files not uploaded for this date. Entries that can only be
    matched against a missing file are marked Pending instead of Unmatched.
    """
    missing = set(missing_roles or ())
    # Endpoint-facing collection details contain only cheque-mode collection rows.
    rows = [row for row in rows if "cheque" in str(row.collection_mode or "").strip().lower()]
    baseline = build_bank_particulars(rows, bank_rows or [], challan_rows or [], rerun=False) if rerun else None
    particulars = build_bank_particulars(rows, bank_rows or [], challan_rows or [], rerun=rerun)
    newly_matched = (
        sum(1 for rid, p in particulars.items() if p.get("matched") and not (baseline.get(rid) or {}).get("matched"))
        if baseline is not None else 0
    )
    # Pending: a collection row whose only possible match is in a file that is not uploaded yet.
    for info in particulars.values():
        if info.get("matched") is False and (
            (info.get("source") == "challan" and "challan_statement" in missing)
            or (info.get("source") == "bank_statement" and "bank_statement" in missing)
        ):
            waiting = "Challan File" if info.get("source") == "challan" else "Bank Statement"
            info.update({"matched": None, "status": "Pending", "reason": f"Waiting for the {waiting}"})
    cig = build_cig_matches(cig_rows or [], rows, bank_rows or [], rerun=rerun)
    if "bank_statement" in missing:  # register entries are matched against the bank statement only
        for entry in cig["entries"]:
            if not entry["bank_matched"]:
                entry["pending"] = True
                entry["bank_reason"] = "Waiting for the Bank Statement"
    brt_by_bank = dict(cig["by_bank"])
    for row in rows:  # a bank row linked to a collection that has a BRT shares that BRT
        brt = cig["by_collection"].get(row.id)
        bank_id = (particulars.get(row.id) or {}).get("bank_row_id")
        if brt and bank_id is not None:
            brt_by_bank.setdefault(bank_id, brt)
    match_summary = {
        source: {
            "matched": sum(1 for p in particulars.values() if p["source"] == source and p["matched"]),
            "total": sum(1 for p in particulars.values() if p["source"] == source),
        }
        for source in ("challan", "bank_statement")
    }

    display_rows = []
    document_totals = {}
    collected_total = Decimal("0")
    bills: dict[tuple[str, str], dict] = {}
    for row in rows:
        customer = (row.customer_code or "").strip() or (row.customer_name or "").strip()
        key = (customer.lower(), (row.doc_number or "").strip().lower())
        if key[1] and key not in document_totals and row.doc_amount is not None:
            document_totals[key] = Decimal(row.doc_amount)
        elif not key[1]:
            document_totals[(key[0], f"__row_{row.id}")] = Decimal(row.doc_amount or 0)
        collected_total += Decimal(row.collected_amount or 0)

        doc_amount = Decimal(row.doc_amount or 0)
        collected = Decimal(row.collected_amount or 0)

        if key[1]:
            bill = bills.setdefault(key, {
                "customer_name": row.customer_name, "customer_code": row.customer_code,
                "salesman_name": row.salesman_name, "salesman_code": row.salesman_code,
                "doc_date": fmt_date(row.doc_date), "document_type": row.doc_type,
                "document_number": row.doc_number, "document_amount": doc_amount,
                "collected": Decimal("0"), "collection_numbers": [], "cheque_numbers": [], "row_count": 0,
                "row_ids": [],
            })
            bill["collected"] += collected
            bill["row_count"] += 1
            bill["row_ids"].append(row.id)
            if row.collection_number and row.collection_number not in bill["collection_numbers"]:
                bill["collection_numbers"].append(row.collection_number)
            if row.cheque_no and row.cheque_no not in bill["cheque_numbers"]:
                bill["cheque_numbers"].append(row.cheque_no)

        display_rows.append({
            "id": row.id,
            "collection_date": fmt_date(row.collection_date),
            "collection_number": row.collection_number,
            "customer_name": row.customer_name,
            "customer_code": row.customer_code,
            "salesman_name": row.salesman_name,
            "salesman_code": row.salesman_code,
            "salesman_type": row.salesman_type,
            "doc_date": fmt_date(row.doc_date),
            "document_type": row.doc_type,
            "document_number": row.doc_number,
            "payment_mode": row.payment_mode,
            "document_amount": float(doc_amount),
            "collected_amount": float(collected),
            "collection_mode": row.collection_mode,
            "balance": float(doc_amount - collected),
            "cheque_no": row.cheque_no,
            "brt": cig["by_collection"].get(row.id),
            "bank_particulars": {**(particulars.get(row.id) or {}), "collection_number": row.collection_number},
        })
    document_total = sum(document_totals.values(), Decimal("0"))

    # Partially paid / excess, per bill (customer + document number).
    tolerance = Decimal(str(AMOUNT_TOLERANCE))
    partially_paid, excess = [], []
    for bill in bills.values():
        document_amount, collected = bill["document_amount"], bill["collected"]
        brts, seen_brt = [], set()
        for rid in bill["row_ids"]:
            brt = cig["by_collection"].get(rid)
            if brt and brt["vr_no"] not in seen_brt:
                seen_brt.add(brt["vr_no"])
                brts.append(brt)
        base = {
            "brts": brts,
            "customer_name": bill["customer_name"], "customer_code": bill["customer_code"],
            "salesman_name": bill["salesman_name"], "salesman_code": bill["salesman_code"],
            "doc_date": bill["doc_date"], "document_type": bill["document_type"],
            "document_number": bill["document_number"], "collection_numbers": bill["collection_numbers"],
            "cheque_numbers": bill["cheque_numbers"], "row_count": bill["row_count"],
            "source_role": "collection_sheet", "source_row_id": bill["row_ids"][0] if bill["row_ids"] else None,
        }
        if collected > 0 and document_amount > 0 and collected < document_amount - tolerance:
            partially_paid.append({
                **base,
                "document_amount": float(document_amount),
                "collected_amount": float(collected),
                "balance": float(document_amount - collected),
                "percent_collected": float(round(collected / document_amount * 100, 1)),
            })
        elif collected > document_amount + tolerance:
            excess.append({
                **base, "kind": "Bill over-collected",
                "base_amount": float(document_amount), "received_amount": float(collected),
                "excess_amount": float(collected - document_amount),
            })

    # Instrument (challan / bank credit) larger than what the collection file shows.
    seen_groups: set[str] = set()
    for row in rows:
        info = particulars.get(row.id) or {}
        group_key = alnum(row.cheque_no)
        amount, group_amount = info.get("amount"), info.get("collection_group_amount")
        if not group_key or group_key in seen_groups or amount is None or group_amount is None:
            continue
        if amount > group_amount + AMOUNT_TOLERANCE:
            seen_groups.add(group_key)
            excess.append({
                "brts": [cig["by_collection"][row.id]] if row.id in cig["by_collection"] else [],
                "customer_name": row.customer_name, "customer_code": row.customer_code,
                "salesman_name": row.salesman_name, "salesman_code": row.salesman_code,
                "doc_date": None, "document_type": None, "document_number": None,
                "collection_numbers": [row.collection_number] if row.collection_number else [],
                "cheque_numbers": [row.cheque_no], "row_count": 1,
                "kind": "Challan above collected" if info.get("source") == "challan" else "Bank credit above collected",
                "base_amount": float(group_amount), "received_amount": float(amount),
                "excess_amount": float(amount - group_amount),
            })

    present_fields = {
        "collection_date": any(row.collection_date for row in rows),
        "collection_number": any(row.collection_number for row in rows),
        "customer_name": any(row.customer_name for row in rows),
        "customer_code": any(row.customer_code for row in rows),
        "salesman_name": any(row.salesman_name for row in rows),
        "salesman_code": any(row.salesman_code for row in rows),
        "salesman_type": any(row.salesman_type for row in rows),
        "doc_date": any(row.doc_date for row in rows),
        "document_type": any(row.doc_type for row in rows),
        "document_number": any(row.doc_number for row in rows),
        "payment_mode": any(row.payment_mode for row in rows),
        "document_amount": any(row.doc_amount is not None for row in rows),
        "collected_amount": any(row.collected_amount is not None for row in rows),
        "collection_mode": any(row.collection_mode for row in rows),
        "cheque_no": any(row.cheque_no for row in rows),
    }
    return {
        "sheet_name": rows[0].sheet_name if rows else None,
        "header_row": header_row,
        "row_count": len(display_rows),
        "bank_particulars_matched": sum(1 for p in particulars.values() if p["matched"]),
        "match_summary": match_summary,
        "rerun": rerun,
        "rerun_newly_matched": newly_matched,
        "missing_columns": [field for field, present in present_fields.items() if not present],
        "totals": {
            "document_amount": float(round(document_total, 2)),
            "collected_amount": float(round(collected_total, 2)),
        },
        "rows": display_rows,
        "partially_paid": partially_paid,
        "excess": excess,
        "bank_statement": bank_statement_details_from_rows(
            bank_rows or [], rows, particulars, brt_by_bank, pending="collection_sheet" in missing,
        ),
        "cigarette": {"entries": cig["entries"], "summary": cig["summary"]},
    }
