"""Carry forward: correct an entry (edit / undo / redo), list every date's unmatched entries, and
"Rerun all", which matches them against every uploaded bank statement and challan."""
from __future__ import annotations

import logging

from datetime import date, datetime, timezone

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from sqlalchemy import func

from app.common.dates import fmt_date, parse_report_date
from app.common.money import alnum, to_float
from app.core.cache import invalidate_data
from app.modules.audit import service as audit
from app.modules.audit.service import Actor
from app.modules.carry_forward.evidence import (
    as_day, bank_evidence, bank_signature, bank_txn_identity, challan_signature, evidence_keys, is_cig_carry,
    is_collection_carry,
)
from app.modules.carry_forward.models import CarryForwardMatch
from app.modules.matching.bank import build_bank_particulars
from app.modules.matching.cigarette import build_cig_matches
from app.modules.reports import service as reports
from app.modules.reports.models import ReconciliationReport
from app.modules.sources.models import ChallanRow, CigaretteReceiptRow, CollectionRow
from app.modules.sources.repository import ROLE_MODELS

# ---------------------------------------------------------------------------
# Correct an entry (one level of undo / redo per date)
# ---------------------------------------------------------------------------

logger = logging.getLogger("brm.carry_forward")

def _set_row_values(db, upload_ids: dict, target: str, row_id: int, cheque_no) -> dict:
    """Write only the reference of one stored row (no commit); returns what was there before."""
    role = "collection_sheet" if target == "collection" else "cig_receipt_sheet"
    model = ROLE_MODELS[role]
    row = db.query(model).filter(model.id == row_id, model.upload_id == upload_ids.get(role)).first()
    if row is None:
        raise HTTPException(status_code=404, detail="That row is not part of this report's files.")
    if target == "collection":
        before = {"cheque_no": row.cheque_no}
        row.cheque_no = cheque_no
        label = " · ".join(str(x) for x in (row.customer_name, row.doc_number) if x)
    else:
        before = {"cheque_no": row.ins_no}
        row.ins_no = cheque_no
        label = " · ".join(str(x) for x in (row.name, row.vr_no) if x)
    # A corrected entry is validated afresh: drop any earlier "Rerun all" match for it.
    db.query(CarryForwardMatch).filter(
        CarryForwardMatch.target == target, CarryForwardMatch.row_id == row_id,
    ).delete(synchronize_session=False)
    return {"before": before, "label": label, "upload_id": row.upload_id}


def _rebuild(db, actor: Actor, report: ReconciliationReport, day: date, last_edit, redo_edit) -> dict:
    payload = report.payload or {}
    return reports.run_reconciliation(db, actor, dict(report.upload_ids), day, bool(payload.get("rerun")),
                                      last_edit=last_edit, redo_edit=redo_edit)


def edit_entry(db, actor: Actor, report_date: str, target: str, row_id: int, cheque_no: str) -> dict:
    """Correct a typo, re-run the matching and save. The row change and the new report are one
    transaction: if the rebuild fails, nothing is changed."""
    day = parse_report_date(report_date)
    cheque_no = (cheque_no or "").strip()
    if not cheque_no:
        raise HTTPException(status_code=400, detail="The cheque / instrument reference cannot be empty.")
    report = reports.saved_report_or_404(db, day)
    done = _set_row_values(db, dict(report.upload_ids), target, row_id, cheque_no)
    last_edit = {
        "target": target, "row_id": row_id, "label": done["label"],
        "before": done["before"], "after": {"cheque_no": cheque_no},
        "at": datetime.now(timezone.utc).isoformat(),
    }
    audit.record(db, actor, "carry.edit", entity_type=f"{target}_row", entity_id=row_id, report_date=day,
                 before=done["before"], after=last_edit["after"], meta={"label": done["label"]})
    return _rebuild(db, actor, report, day, last_edit, None)


def delete_entry(db, actor: Actor, report_date: str, target: str, row_id: int) -> dict:
    """Delete one source row and rebuild the saved report so every view stays in sync."""
    day = parse_report_date(report_date)
    report = reports.saved_report_or_404(db, day)
    payload = report.payload or {}
    if target == "collection":
        displayed = next((item for item in (payload.get("collection_details", {}).get("rows") or [])
                          if item.get("id") == row_id), None)
        is_mismatch = displayed is not None and (displayed.get("bank_particulars") or {}).get("matched") is False
    else:
        displayed = next((item for item in (payload.get("cigarette_details", {}).get("entries") or [])
                          if item.get("row_id") == row_id), None)
        is_mismatch = displayed is not None and not displayed.get("bank_matched") and not displayed.get("pending")
    if not is_mismatch:
        raise HTTPException(status_code=400, detail="Only mismatch entries can be deleted from carry forward.")
    role = "collection_sheet" if target == "collection" else "cig_receipt_sheet"
    model = ROLE_MODELS[role]
    upload_id = (report.upload_ids or {}).get(role)
    row = db.query(model).filter(model.id == row_id, model.upload_id == upload_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="That row is not part of this report's files.")

    if target == "collection":
        before = {"cheque_no": row.cheque_no, "amount": float(row.collected_amount) if row.collected_amount is not None else None}
        label = " · ".join(str(value) for value in (row.customer_name, row.doc_number) if value)
    else:
        before = {"cheque_no": row.ins_no, "amount": float(row.debit) if row.debit is not None else None}
        label = " · ".join(str(value) for value in (row.name, row.vr_no) if value)

    db.query(CarryForwardMatch).filter(
        CarryForwardMatch.target == target, CarryForwardMatch.row_id == row_id,
    ).delete(synchronize_session=False)
    db.delete(row)
    audit.record(db, actor, "carry.delete", entity_type=f"{target}_row", entity_id=row_id,
                 report_date=day, before=before, meta={"label": label, "upload_id": upload_id})
    return _rebuild(db, actor, report, day, None, None)


def undo_edit(db, actor: Actor, report_date: str) -> dict:
    day = parse_report_date(report_date)
    report = reports.saved_report_or_404(db, day)
    last = (report.payload or {}).get("last_edit")
    if not last:
        raise HTTPException(status_code=400, detail="There is no correction to undo.")
    _set_row_values(db, dict(report.upload_ids), last["target"], last["row_id"], last["before"]["cheque_no"])
    audit.record(db, actor, "carry.undo", entity_type=f"{last['target']}_row", entity_id=last["row_id"], report_date=day,
                 before=last["after"], after=last["before"])
    return _rebuild(db, actor, report, day, None, last)


def redo_edit(db, actor: Actor, report_date: str) -> dict:
    day = parse_report_date(report_date)
    report = reports.saved_report_or_404(db, day)
    redo = (report.payload or {}).get("redo_edit")
    if not redo:
        raise HTTPException(status_code=400, detail="There is no undone correction to redo.")
    _set_row_values(db, dict(report.upload_ids), redo["target"], redo["row_id"], redo["after"]["cheque_no"])
    audit.record(db, actor, "carry.redo", entity_type=f"{redo['target']}_row", entity_id=redo["row_id"], report_date=day,
                 before=redo["before"], after=redo["after"])
    return _rebuild(db, actor, report, day, redo, None)


# ---------------------------------------------------------------------------
# All carry forward (every date)
# ---------------------------------------------------------------------------
def list_all_carry_forward(db) -> dict:
    """Return report-generated carry forward entries for every saved date."""
    reports = db.query(ReconciliationReport).order_by(ReconciliationReport.report_date.desc()).all()
    rows: list[dict] = []
    entries: list[dict] = []
    linked: dict[int, dict] = {}
    per_date: list[dict] = []
    seen_rows: set = set()
    seen_entries: set = set()
    for report in reports:
        payload = report.payload or {}
        day = report.report_date.isoformat()
        all_rows = (payload.get("collection_details") or {}).get("rows") or []
        by_id = {r.get("id"): r for r in all_rows}
        n_collection = n_cigarette = 0
        for r in all_rows:
            rid = r.get("id")
            if is_collection_carry(r) and rid not in seen_rows:
                seen_rows.add(rid)
                rows.append({**r, "report_date": day})
                n_collection += 1
        for e in (payload.get("cigarette_details") or {}).get("entries") or []:
            key = e.get("row_id")
            if not is_cig_carry(e) or key in seen_entries:
                continue
            seen_entries.add(key)
            entries.append({**e, "report_date": day})
            n_cigarette += 1
            # Collection rows the register entry belongs to (for outlet / bill details).
            for cid in e.get("collection_row_ids") or []:
                if cid in by_id and cid not in linked:
                    linked[cid] = {**by_id[cid], "report_date": day}
        if n_collection or n_cigarette:
            per_date.append({"date": day, "collection": n_collection, "cigarette": n_cigarette})

    pending = (
        sum(1 for r in rows if (r.get("bank_particulars") or {}).get("matched") is None)
        + sum(1 for e in entries if e.get("pending"))
    )
    amount = (
        sum(to_float(r.get("collected_amount")) or 0.0 for r in rows)
        + sum(to_float(e.get("amount")) or 0.0 for e in entries)
    )
    last_run = db.query(func.max(CarryForwardMatch.matched_at)).scalar()
    return {
        "rows": rows,
        "cigarette_entries": entries,
        "linked_rows": list(linked.values()),
        "dates": per_date,
        "summary": {
            "collection": len(rows),
            "cigarette": len(entries),
            "entries": len(rows) + len(entries),
            "pending": pending,
            "amount": round(amount, 2),
            "dates": len(per_date),
            "rerun_all_matches": db.query(func.count(CarryForwardMatch.id)).scalar() or 0,
            "last_rerun_all_at": last_run.isoformat() if last_run else None,
        },
    }


# ---------------------------------------------------------------------------
# Rerun all
# ---------------------------------------------------------------------------
def _used_txns(bank_keyed: dict, used_bank: set) -> set:
    """Transactions already settled, so another copy of the same bank line is not used again."""
    return {t for t in (bank_txn_identity(bank_keyed[k]) for k in used_bank if k in bank_keyed) if t}


def _match_evidence(db, actor_id: int | None) -> dict:
    """Match every carry forward entry of every date against all uploaded evidence.

    Evidence already used by a matched entry (in any saved report, or by an earlier Rerun
    all) is excluded, so one bank credit / challan never settles two different entries.
    Returns the counts and the dates whose saved reports must be rebuilt.
    """
    reports = db.query(ReconciliationReport).order_by(ReconciliationReport.report_date).all()
    existing = {(m.target, m.row_id) for m in db.query(CarryForwardMatch.target, CarryForwardMatch.row_id).all()}

    # Bank lines of every bank table (plain / TMB / HDFC statements), with ids unique across them.
    bank_all, bank_pool_id = bank_evidence(db)
    challan_all = db.query(ChallanRow).all()
    bank_keyed, bank_key_of = evidence_keys(bank_all, bank_signature)
    challan_keyed, challan_key_of = evidence_keys(challan_all, challan_signature)
    bank_by_id = {r.id: r for r in bank_all}
    challan_by_id = {r.id: r for r in challan_all}

    used_bank: set[str] = set()
    used_challan: set[str] = set()
    collection_candidates: dict[date, set[int]] = {}
    cigarette_candidates: dict[date, set[int]] = {}
    seen_collection: set[int] = set()
    seen_cigarette: set[int] = set()
    # The entries the saved reports show now. A file uploaded again for a date stores its entries
    # again under new row ids, so a match kept for an older row id belongs to no entry any more.
    live = {"collection": set(), "cigarette": set()}

    for report in reports:
        payload = report.payload or {}
        # A report's bank_row_id values are rows of that date's bank statement upload.
        report_bank_upload = str(((payload.get("uploaded_files") or {}).get("bank_statement") or {}).get("upload_id") or "")

        def bank_key(row_id, upload_id=report_bank_upload):
            return bank_key_of.get(bank_pool_id.get((upload_id, row_id)))

        for r in (payload.get("collection_details") or {}).get("rows") or []:
            if isinstance(r.get("id"), int):
                live["collection"].add(r["id"])
            bp = r.get("bank_particulars") or {}
            if bp.get("matched") is True:
                if bp.get("rerun_all"):
                    continue  # settled across dates: counted from its stored match below
                if bank_key(bp.get("bank_row_id")):
                    used_bank.add(bank_key(bp.get("bank_row_id")))
                if bp.get("challan_row_id") in challan_key_of:
                    used_challan.add(challan_key_of[bp["challan_row_id"]])
                continue
            rid = r.get("id")
            if isinstance(rid, int) and ("collection", rid) not in existing and rid not in seen_collection:
                seen_collection.add(rid)
                collection_candidates.setdefault(report.report_date, set()).add(rid)
        for e in (payload.get("cigarette_details") or {}).get("entries") or []:
            if isinstance(e.get("row_id"), int):
                live["cigarette"].add(e["row_id"])
            if e.get("bank_matched"):
                if e.get("matched_rerun_all"):
                    continue
                if bank_key(e.get("bank_row_id")):
                    used_bank.add(bank_key(e.get("bank_row_id")))
                continue
            rid = e.get("row_id")
            if isinstance(rid, int) and ("cigarette", rid) not in existing and rid not in seen_cigarette:
                seen_cigarette.add(rid)
                cigarette_candidates.setdefault(report.report_date, set()).add(rid)

    # A line matched on its own date wins over an earlier cross-date match of the same line (the
    # own-date file was uploaded later): that cross-date match is undone and its entry checked again.
    affected: set[date] = set()
    released = 0
    for m in db.query(CarryForwardMatch).all():
        if m.row_id not in live.get(m.target, set()):
            # Its entry was replaced by a new upload of that date: free the bank line / challan so
            # the entry as it is stored now can match it (in this same run).
            for day in (m.report_date, m.evidence_date):
                if day:
                    affected.add(day)
            db.delete(m)
            released += 1
            continue
        if not m.evidence_key:
            continue
        same_day = used_bank if m.source == "bank_statement" else used_challan
        if m.evidence_key in same_day:
            if m.report_date:
                affected.add(m.report_date)
                pool = collection_candidates if m.target == "collection" else cigarette_candidates
                pool.setdefault(m.report_date, set()).add(m.row_id)
            if m.evidence_date:
                affected.add(m.evidence_date)
            db.delete(m)
            released += 1
            continue
        (used_bank if m.source == "bank_statement" else used_challan).add(m.evidence_key)
    if released:
        db.flush()

    now = datetime.now(timezone.utc)
    matched = {"collection": 0, "cigarette": 0}
    # Rows of one cheque group may share one bank credit / challan; a different group may not.
    claims: dict[tuple[str, str], tuple] = {}

    # --- Collection entries: transfers vs bank credits, numeric cheques vs challans -------------
    for day in sorted(collection_candidates):
        rows = (
            db.query(CollectionRow)
            .filter(CollectionRow.id.in_(collection_candidates[day]))
            .order_by(CollectionRow.id)
            .all()
        )
        rows = [r for r in rows if str(r.cheque_no or "").strip()]
        if not rows:
            continue
        used_txns = _used_txns(bank_keyed, used_bank)
        bank_pool = [r for k, r in bank_keyed.items() if k not in used_bank and bank_txn_identity(r) not in used_txns]
        challan_pool = [r for k, r in challan_keyed.items() if k not in used_challan]
        particulars = build_bank_particulars(rows, bank_pool, challan_pool, rerun=True)
        for row in rows:
            info = particulars.get(row.id) or {}
            if info.get("matched") is not True:
                continue
            if info.get("source") == "bank_statement":
                evidence = bank_by_id.get(info.get("bank_row_id"))
                key = bank_key_of.get(evidence.id) if evidence else None
                used, kind = used_bank, "bank"
                evidence_day = (evidence.statement_day or as_day(evidence.statement_date)) if evidence else None
                how = info.get("matched_by") or "Last 4 + amount"
                where = "bank statement"
            else:
                evidence = challan_by_id.get(info.get("challan_row_id"))
                key = challan_key_of.get(evidence.id) if evidence else None
                used, kind = used_challan, "challan"
                evidence_day = as_day(evidence.cheque_date) if evidence else None
                how = info.get("matched_by") or "Cheque no + amount"
                where = "challan"
            if evidence is None or key is None:
                continue
            group = (day, alnum(row.cheque_no))
            if key in used and claims.get((kind, key)) != group:
                continue  # this credit / challan already settles another entry
            used.add(key)
            claims[(kind, key)] = group
            how = how.replace("Rerun · ", "")
            stored = {
                **info,
                **({"bank_row_id": evidence.real_id, "bank_upload_id": evidence.upload_id, "bank_role": evidence.role}
                   if kind == "bank" else {}),
                "matched_by": f"Across dates · {how} · {where} {fmt_date(evidence_day) or ''}".strip(),
                "rerun_all": True,
                "evidence_date": evidence_day.isoformat() if evidence_day else None,
                "cross_date": bool(evidence_day and evidence_day != day),
            }
            db.add(CarryForwardMatch(
                target="collection", row_id=row.id, row_upload_id=row.upload_id, report_date=day,
                source=info.get("source"), evidence_row_id=getattr(evidence, "real_id", evidence.id),
                evidence_upload_id=evidence.upload_id,
                evidence_key=key, evidence_date=evidence_day, info=jsonable_encoder(stored), matched_at=now,
                matched_by=actor_id,
            ))
            matched["collection"] += 1
            affected.add(day)
            if evidence_day:
                affected.add(evidence_day)

    # --- Cigarette register entries: matched against bank credits only -------------------------
    for day in sorted(cigarette_candidates):
        register_rows = (
            db.query(CigaretteReceiptRow)
            .filter(CigaretteReceiptRow.id.in_(cigarette_candidates[day]))
            .order_by(CigaretteReceiptRow.id)
            .all()
        )
        if not register_rows:
            continue
        used_txns = _used_txns(bank_keyed, used_bank)
        bank_pool = [r for k, r in bank_keyed.items() if k not in used_bank and bank_txn_identity(r) not in used_txns]
        outcome = build_cig_matches(register_rows, [], bank_pool, rerun=True)
        row_by_id = {r.id: r for r in register_rows}
        for entry in outcome["entries"]:
            if not entry.get("bank_matched"):
                continue
            evidence = bank_by_id.get(entry.get("bank_row_id"))
            key = bank_key_of.get(evidence.id) if evidence else None
            register = row_by_id.get(entry.get("row_id"))
            if evidence is None or key is None or register is None or key in used_bank:
                continue
            used_bank.add(key)
            evidence_day = evidence.statement_day or as_day(evidence.statement_date)
            how = str(entry.get("bank_matched_by") or "Reference + amount").replace("Rerun: ", "")
            stored = {
                "bank_matched": True,
                "pending": False,
                "bank_reason": None,
                "bank_transaction_no": entry.get("bank_transaction_no"),
                "bank_matched_by": f"Across dates · {how} · bank statement {fmt_date(evidence_day) or ''}".strip(),
                "bank_row_number": entry.get("bank_row_number"),
                "bank_row_id": evidence.real_id,
                "bank_upload_id": evidence.upload_id,
                "bank_role": evidence.role,
                "brt": {"vr_no": entry.get("vr_no"), "vr_date": entry.get("vr_date")},
                "matched_rerun_all": True,
                "evidence_date": evidence_day.isoformat() if evidence_day else None,
                "cross_date": bool(evidence_day and evidence_day != day),
            }
            db.add(CarryForwardMatch(
                target="cigarette", row_id=register.id, row_upload_id=register.upload_id, report_date=day,
                source="bank_statement", evidence_row_id=evidence.real_id, evidence_upload_id=evidence.upload_id,
                evidence_key=key, evidence_date=evidence_day, info=jsonable_encoder(stored), matched_at=now,
                matched_by=actor_id,
            ))
            matched["cigarette"] += 1
            affected.add(day)
            if evidence_day:
                affected.add(evidence_day)

    db.flush()
    return {
        "collection_matched": matched["collection"],
        "cigarette_matched": matched["cigarette"],
        "candidates": {
            "collection": sum(len(v) for v in collection_candidates.values()),
            "cigarette": sum(len(v) for v in cigarette_candidates.values()),
        },
        "bank_rows_checked": len(bank_keyed),
        "released": released,
        "challan_rows_checked": len(challan_keyed),
        "affected_dates": sorted(d.isoformat() for d in affected),
    }


def rerun_all(db, actor: Actor, action: str = "carry.rerun_all") -> dict:
    """Match every date's carry forward entries against all evidence, rebuild the reports of the
    dates involved, and return the refreshed all-dates list."""
    outcome = _match_evidence(db, actor.user_id)
    db.commit()  # the matches are kept even if a report below fails to rebuild
    refreshed, failed = [], []
    for iso in outcome["affected_dates"]:
        day = date.fromisoformat(iso)
        report = reports.get_report(db, day)
        if report is None or not report.upload_ids:
            continue  # no saved report yet: the match is applied when that date is reconciled
        payload = report.payload or {}
        try:  # each date commits on its own, so one failing date does not undo the others
            reports.run_reconciliation(db, actor, dict(report.upload_ids), day, bool(payload.get("rerun")),
                                       last_edit=payload.get("last_edit"), redo_edit=payload.get("redo_edit"))
            refreshed.append(iso)
        except Exception:
            db.rollback()
            logger.exception("Rerun all: could not rebuild the report for %s", iso)
            failed.append(iso)
    audit.record(db, actor, action, entity_type="carry_forward", meta={
        **{k: v for k, v in outcome.items() if k != "affected_dates"},
        "affected_dates": outcome["affected_dates"], "refreshed_dates": refreshed, "failed_dates": failed,
    })
    db.commit()
    invalidate_data()
    return {**list_all_carry_forward(db), "rerun_all": {**outcome, "refreshed_dates": refreshed, "failed_dates": failed}}