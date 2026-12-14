"""Same Remarks: group bank statement lines whose Remarks text is the same.

A Remarks text such as "EBANK 1009" can belong to several different transactions (with different
amounts, or sometimes the same amount), so matching on the remarks alone is unsafe. This module
lists every such group for a date range, shows what each line was matched to by the
reconciliation, suggests collection / receipt entries of the same date and amount, and lets a
reviewer map a line by hand. Saving a review gives the line a unique review id
(SR-yymmdd-BANK-XXXXXX); a later review of the same line keeps its id.
"""
from __future__ import annotations

import re
import secrets
from datetime import date, datetime, timezone

from fastapi import HTTPException

from app.modules.audit import service as audit
from app.modules.bank_accounts.lines import BANK_ROLES, bank_lines, link_of, report_links
from app.modules.reports.models import ReconciliationReport
from app.modules.same_remarks.models import BankRemarkReview

AMOUNT_TOLERANCE = 0.01
MAPPED_TYPES = {"collection": "Collection number", "receipt": "BRT / receipt", "other": "Other"}
MAX_CANDIDATES = 8


def remarks_key(text: str) -> str:
    """Remarks compared ignoring case, spacing and punctuation: "EBANK 1009", "eBank-1009" -> "EBANK 1009"."""
    return " ".join(re.sub(r"[^0-9A-Za-z]+", " ", str(text or "")).upper().split())


def _amount(line: dict) -> float:
    return line["credit"] or line["debit"]


def _review_json(review: BankRemarkReview | None) -> dict | None:
    if review is None:
        return None
    return {
        "review_uid": review.review_uid, "mapped_type": review.mapped_type,
        "mapped_type_label": MAPPED_TYPES.get(review.mapped_type, review.mapped_type),
        "mapped_ref": review.mapped_ref, "note": review.note,
        "reviewed_by": review.reviewed_by_name,
        "reviewed_at": review.reviewed_at.isoformat() if review.reviewed_at else None,
        "updated_at": review.updated_at.isoformat() if review.updated_at else None,
    }


def _candidates(payload: dict | None, amount: float) -> list[dict]:
    """Collection entries and receipt (BRT) entries of the line's date with the same amount."""
    if not isinstance(payload, dict) or not amount:
        return []
    out: list[dict] = []
    for row in (payload.get("collection_details") or {}).get("rows") or []:
        collected = row.get("collected_amount")
        if collected is not None and abs(float(collected or 0) - amount) <= AMOUNT_TOLERANCE and row.get("collection_number"):
            out.append({"type": "collection", "ref": row["collection_number"],
                        "label": " · ".join(str(v) for v in (row.get("customer_name"), row.get("document_number"), row.get("cheque_no")) if v),
                        "matched": bool((row.get("bank_particulars") or {}).get("matched"))})
    for entry in (payload.get("cigarette_details") or {}).get("entries") or []:
        value = entry.get("amount", entry.get("debit"))
        if value is not None and abs(float(value or 0) - amount) <= AMOUNT_TOLERANCE and entry.get("vr_no"):
            out.append({"type": "receipt", "ref": entry["vr_no"],
                        "label": " · ".join(str(v) for v in (entry.get("customer"), entry.get("ins_no")) if v),
                        "matched": bool(entry.get("bank_matched"))})
    out.sort(key=lambda c: c["matched"])  # unmatched entries first: the likely ones
    return out[:MAX_CANDIDATES]


def same_remark_groups(db, start: date, end: date, include_single_amount: bool = True) -> dict:
    lines = [line for line in bank_lines(db, start, end) if remarks_key(line["remarks"])]
    groups: dict[str, list[dict]] = {}
    for line in lines:
        groups.setdefault(remarks_key(line["remarks"]), []).append(line)
    groups = {key: items for key, items in groups.items() if len(items) >= 2}

    days = {line["report_date"] for items in groups.values() for line in items}
    links = report_links(db, days)
    payloads = dict(db.query(ReconciliationReport.report_date, ReconciliationReport.payload)
                    .filter(ReconciliationReport.report_date.in_(sorted(days))).all()) if days else {}
    reviews = {}
    if groups:
        keys = [(line["role"], line["id"]) for items in groups.values() for line in items]
        ids = sorted({row_id for _, row_id in keys})
        for review in db.query(BankRemarkReview).filter(BankRemarkReview.bank_row_id.in_(ids)).all():
            reviews[(review.bank_role, review.bank_row_id)] = review

    out = []
    for key, items in groups.items():
        items.sort(key=lambda line: (line["date"], line["bank"], line["row_number"] or 0))
        amounts = sorted({round(_amount(line), 2) for line in items})
        rows = []
        for line in items:
            link = link_of(links, line)
            review = reviews.get((line["role"], line["id"]))
            rows.append({
                "key": f"{line['role']}:{line['id']}",
                "bank_role": line["role"], "bank": line["bank"], "bank_row_id": line["id"],
                "upload_id": line["upload_id"], "file_name": line["file_name"],
                "date": line["date"].isoformat(), "report_date": line["report_date"].isoformat(),
                "remarks": line["remarks"], "chq_no": line["chq_no"],
                "credit": line["credit"], "debit": line["debit"], "amount": _amount(line),
                "same_amount_in_group": sum(1 for other in items if abs(_amount(other) - _amount(line)) <= AMOUNT_TOLERANCE) > 1,
                "collection_number": link.get("collection_number"), "brt": link.get("brt"),
                "match_status": link.get("match_status") or "Not reconciled",
                "review": _review_json(review),
                "candidates": _candidates(payloads.get(line["report_date"]), _amount(line)),
            })
        out.append({
            "remarks_key": key, "remarks": items[0]["remarks"], "count": len(items),
            "amounts": amounts, "same_amount": len(amounts) == 1,
            "kind": "Same amount" if len(amounts) == 1 else ("Some amounts repeat" if len(amounts) < len(items) else "Different amounts"),
            "total": round(sum(_amount(line) for line in items), 2),
            "reviewed": sum(1 for row in rows if row["review"]), "rows": rows,
        })
    if not include_single_amount:
        out = [group for group in out if not group["same_amount"]]
    out.sort(key=lambda g: (g["reviewed"] == g["count"], -g["count"], g["remarks_key"]))
    lines_total = sum(group["count"] for group in out)
    return {
        "start": start.isoformat(), "end": end.isoformat(),
        "summary": {"groups": len(out), "lines": lines_total,
                    "reviewed": sum(group["reviewed"] for group in out),
                    "to_review": lines_total - sum(group["reviewed"] for group in out),
                    "same_amount_groups": sum(1 for g in out if g["same_amount"])},
        "groups": out,
    }


def _new_uid(db, day: date | None, bank: str) -> str:
    stamp = (day or date.today()).strftime("%y%m%d")
    for _ in range(20):
        uid = f"SR-{stamp}-{bank.upper()}-{secrets.token_hex(3).upper()}"
        if not db.query(BankRemarkReview.id).filter(BankRemarkReview.review_uid == uid).first():
            return uid
    raise HTTPException(status_code=500, detail="Could not generate a unique review id. Try again.")


def save_review(db, actor, payload) -> dict:
    """Create or update the manual review of one bank line. Returns the review with its unique id."""
    if payload.bank_role not in BANK_ROLES:
        raise HTTPException(status_code=400, detail="Unknown bank statement type.")
    if payload.mapped_type not in MAPPED_TYPES:
        raise HTTPException(status_code=400, detail="Map the entry to a collection number, a BRT / receipt or other.")
    ref = (payload.mapped_ref or "").strip()
    if not ref:
        raise HTTPException(status_code=400, detail="Enter what this bank line maps to.")
    day = date.fromisoformat(payload.report_date)
    line = next((item for item in bank_lines(db, day, day)
                 if item["role"] == payload.bank_role and item["id"] == payload.bank_row_id), None)
    if line is None:
        raise HTTPException(status_code=404, detail="That bank statement line is no longer in the current upload for its date.")

    review = db.query(BankRemarkReview).filter(BankRemarkReview.bank_role == payload.bank_role,
                                               BankRemarkReview.bank_row_id == payload.bank_row_id).first()
    before = _review_json(review)
    now = datetime.now(timezone.utc)
    if review is None:
        review = BankRemarkReview(
            review_uid=_new_uid(db, line["date"], BANK_ROLES[payload.bank_role]),
            bank_role=payload.bank_role, bank_row_id=payload.bank_row_id, upload_id=line["upload_id"],
            line_date=line["date"], remarks=line["remarks"], amount=_amount(line),
            reviewed_by=actor.id, reviewed_by_name=actor.username, reviewed_at=now)
        db.add(review)
    else:
        review.updated_at = now
        review.reviewed_by, review.reviewed_by_name = actor.id, actor.username
    review.mapped_type, review.mapped_ref, review.note = payload.mapped_type, ref[:255], (payload.note or "").strip() or None
    db.flush()
    audit.record(db, actor.actor, "same_remarks.review", entity_type="bank_line",
                 entity_id=f"{payload.bank_role}:{payload.bank_row_id}", report_date=day,
                 before=before, after=_review_json(review), meta={"review_uid": review.review_uid})
    db.commit()
    return _review_json(review)


def delete_review(db, actor, review_uid: str) -> dict:
    review = db.query(BankRemarkReview).filter(BankRemarkReview.review_uid == review_uid).first()
    if review is None:
        raise HTTPException(status_code=404, detail="Review not found.")
    before = _review_json(review)
    db.delete(review)
    audit.record(db, actor.actor, "same_remarks.review_delete", entity_type="bank_line",
                 entity_id=f"{review.bank_role}:{review.bank_row_id}", before=before)
    db.commit()
    return {"deleted": review_uid}
