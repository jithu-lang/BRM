"""Re-apply stored "Rerun all" matches to a freshly built report of one date."""
from __future__ import annotations

from app.modules.carry_forward.evidence import bank_signature, evidence_keys
from app.modules.carry_forward.models import CarryForwardMatch
from app.modules.sources.repository import ROLE_MODELS


def apply_carry_forward_matches(db, collection_details: dict, bank_details: dict,
                                cigarette_details: dict, bank_rows: list) -> int:
    """Mark entries settled by Rerun all as matched, and link the bank rows they used."""
    applied = 0

    rows = collection_details.get("rows") or []
    ids = [r["id"] for r in rows if isinstance(r.get("id"), int)]
    if ids:
        found = {
            m.row_id: m for m in db.query(CarryForwardMatch)
            .filter(CarryForwardMatch.target == "collection", CarryForwardMatch.row_id.in_(ids)).all()
        }
        changed = False
        for r in rows:
            m = found.get(r.get("id"))
            if m and (r.get("bank_particulars") or {}).get("matched") is not True:
                r["bank_particulars"] = {**(m.info or {}), "collection_number": r.get("collection_number")}
                applied += 1
                changed = True
        if changed:
            particulars = [r.get("bank_particulars") or {} for r in rows]
            collection_details["bank_particulars_matched"] = sum(1 for p in particulars if p.get("matched"))
            collection_details["match_summary"] = {
                source: {
                    "matched": sum(1 for p in particulars if p.get("source") == source and p.get("matched")),
                    "total": sum(1 for p in particulars if p.get("source") == source),
                }
                for source in ("challan", "bank_statement")
            }

    entries = cigarette_details.get("entries") or []
    register_ids = [e["row_id"] for e in entries if isinstance(e.get("row_id"), int)]
    if register_ids:
        found = {
            m.row_id: m for m in db.query(CarryForwardMatch)
            .filter(CarryForwardMatch.target == "cigarette", CarryForwardMatch.row_id.in_(register_ids)).all()
        }
        changed = False
        for e in entries:
            m = found.get(e.get("row_id"))
            if m and not e.get("bank_matched"):
                info = {k: v for k, v in (m.info or {}).items() if k != "brt"}
                e.update(info)
                applied += 1
                changed = True
        if changed:
            summary = cigarette_details.setdefault("summary", {})
            summary["bank_matched"] = sum(1 for e in entries if e.get("bank_matched"))

    # Bank statement module of this date: rows used by a Rerun-all match (any date's entry).
    out_rows = bank_details.get("rows") or []
    if out_rows and bank_rows:
        upload_ids = {r.upload_id for r in bank_rows}
        # Bank statements may now be stored in bank-specific tables. Resolve each
        # upload's model so carry-forward evidence works for TMB and HDFC as well
        # as legacy generic bank statement uploads.
        full = []
        for source_role in ("bank_statement", "tmb_bank_statement", "hdfc_bank_statement"):
            model = ROLE_MODELS[source_role]
            full.extend(db.query(model).filter(model.upload_id.in_(upload_ids)).all())
        _, key_of = evidence_keys(full, bank_signature)
        keys = {key_of.get(r.get("bank_row_id")) for r in out_rows} - {None}
        if keys:
            by_key: dict[str, list] = {}
            for m in db.query(CarryForwardMatch).filter(
                CarryForwardMatch.source == "bank_statement", CarryForwardMatch.evidence_key.in_(keys)
            ).all():
                by_key.setdefault(m.evidence_key, []).append(m)
            for r in out_rows:
                if r.get("match_status") == "Matched":
                    continue
                hits = by_key.get(key_of.get(r.get("bank_row_id")))
                if not hits:
                    continue
                numbers, brt = [], None
                for m in hits:
                    info = m.info or {}
                    if m.target == "collection" and info.get("collection_number") and info["collection_number"] not in numbers:
                        numbers.append(info["collection_number"])
                    if m.target == "cigarette" and info.get("brt"):
                        brt = brt or info["brt"]
                r["collection_number"] = ", ".join(numbers) or r.get("collection_number")
                r["brt"] = r.get("brt") or brt
                r["linked_by"] = "carry_forward"
                r["carry_forward_dates"] = sorted({m.report_date.isoformat() for m in hits if m.report_date})
                r["match_status"] = "Matched"
                bank_details["matched"] = (bank_details.get("matched") or 0) + 1
                applied += 1
    return applied
