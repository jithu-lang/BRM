"""Manual matches: a reviewer pairs a book entry that the reconciliation left unmatched with a bank
statement line (Bank Statement ⇄ Mismatched review). The pair gets a unique id (MM-yymmdd-XXXXXX),
is written to the audit log, and from then on the entry is shown as Matched (manual) instead of
mismatched. Deleting the match (Unmatch / Undo) puts both back in the review."""
from __future__ import annotations

import secrets
from datetime import date, datetime, timezone

from fastapi import HTTPException

from app.modules.audit import service as audit
from app.modules.bank_accounts.lines import bank_lines
from app.modules.uploads.service import latest_uploads_for_date
from app.modules.manual_matches.models import ManualMatch

BOOK_SOURCES = {"collection", "receipt", "tmb", "hdfc", "tally"}
BANK_SOURCES = {"bank_statement": "bank_statement", "tmb": "tmb_bank_statement", "hdfc": "hdfc_bank_statement"}
MAX_DAYS = 400


def to_json(m: ManualMatch) -> dict:
    num = lambda v: float(v) if v is not None else None  # noqa: E731
    return {
        "match_uid": m.match_uid,
        "book": {"source": m.book_source, "key": m.book_key, "date": m.book_date.isoformat() if m.book_date else None,
                 "party": m.book_party, "ref": m.book_ref, "amount": num(m.book_amount)},
        "bank": {"source": m.bank_source, "id": m.bank_row_id, "date": m.bank_date.isoformat() if m.bank_date else None,
                 "remarks": m.bank_remarks, "chq_no": m.bank_chq_no, "amount": num(m.bank_amount)},
        "kind": m.kind or "match",
        "journal": ({"date": m.new_date.isoformat() if m.new_date else None, "party": m.new_party,
                     "ref": m.new_ref, "amount": num(m.new_amount)} if (m.kind or "match") == "journal" else None),
        "note": m.note, "matched_by": m.matched_by_name,
        "matched_at": m.matched_at.isoformat() if m.matched_at else None,
    }


def list_matches(db, start: date | None, end: date | None) -> dict:
    query = db.query(ManualMatch)
    if start and end:
        # a match belongs to the range when its book entry OR its bank line is dated inside it
        query = query.filter(((ManualMatch.book_date >= start) & (ManualMatch.book_date <= end))
                             | ((ManualMatch.bank_date >= start) & (ManualMatch.bank_date <= end)))
    rows = query.order_by(ManualMatch.matched_at.desc()).limit(5000).all()
    return {"matches": [to_json(m) for m in rows]}


def _new_uid(db, day: date | None) -> str:
    stamp = (day or date.today()).strftime("%y%m%d")
    for _ in range(20):
        uid = f"MM-{stamp}-{secrets.token_hex(3).upper()}"
        if not db.query(ManualMatch.id).filter(ManualMatch.match_uid == uid).first():
            return uid
    raise HTTPException(status_code=500, detail="Could not create a unique match id. Try again.")


def create_match(db, actor, payload) -> dict:
    if payload.book_source not in BOOK_SOURCES:
        raise HTTPException(status_code=400, detail="Unknown book entry type.")
    role = BANK_SOURCES.get(payload.bank_source)
    if role is None:
        raise HTTPException(status_code=400, detail="Unknown bank statement type.")
    book_key = payload.book_key.strip()
    if not book_key:
        raise HTTPException(status_code=400, detail="The book entry has no key.")
    existing = db.query(ManualMatch).filter(ManualMatch.book_key == book_key).first()
    if existing is not None:
        raise HTTPException(status_code=409, detail=f"This entry is already matched by hand ({existing.match_uid}).")
    bank_day = date.fromisoformat(payload.bank_date)
    roles = {role}
    if role == "bank_statement":
        # The date's bank statement is usually a TMB / HDFC upload; its lines are listed under that bank.
        alias = (latest_uploads_for_date(db, bank_day).get("bank_statement") or {}).get("source_role")
        if alias:
            roles.add(alias)
    line = next((item for item in bank_lines(db, bank_day, bank_day)
                 if item["role"] in roles and item["id"] == payload.bank_row_id), None)
    if line is None:
        raise HTTPException(status_code=404, detail="That bank statement line is no longer in the current upload for its date.")
    book_day = date.fromisoformat(payload.book_date) if payload.book_date else None
    journal = getattr(payload, "journal", None)
    note = (payload.note or "").strip() or None
    if journal is not None:
        if journal.amount is None or journal.amount <= 0:
            raise HTTPException(status_code=400, detail="The new entry needs an amount.")
        if not note:
            raise HTTPException(status_code=400, detail="Write a note: why the entry is reversed and re-entered.")
    match = ManualMatch(
        match_uid=_new_uid(db, book_day or bank_day),
        book_source=payload.book_source, book_key=book_key, book_date=book_day,
        book_party=(payload.book_party or "")[:255] or None, book_ref=(payload.book_ref or "")[:255] or None,
        book_amount=payload.book_amount,
        bank_source=payload.bank_source, bank_row_id=payload.bank_row_id, bank_date=line["date"],
        bank_remarks=line["remarks"], bank_chq_no=(line["chq_no"] or None),
        bank_amount=line["credit"] or line["debit"],
        note=note,
        kind="journal" if journal is not None else "match",
        new_date=date.fromisoformat(journal.date) if journal is not None and journal.date else None,
        new_party=((journal.party or "")[:255] or None) if journal is not None else None,
        new_ref=((journal.ref or "")[:255] or None) if journal is not None else None,
        new_amount=journal.amount if journal is not None else None,
        matched_by=actor.id, matched_by_name=actor.username, matched_at=datetime.now(timezone.utc),
    )
    db.add(match)
    db.flush()
    action = "manual_match.journal" if journal is not None else "manual_match.create"
    audit.record(db, actor.actor, action, entity_type="book_entry", entity_id=book_key,
                 report_date=book_day or bank_day, after=to_json(match), meta={"match_uid": match.match_uid})
    db.commit()
    return to_json(match)


def delete_match(db, actor, match_uid: str) -> dict:
    match = db.query(ManualMatch).filter(ManualMatch.match_uid == match_uid).first()
    if match is None:
        raise HTTPException(status_code=404, detail="Manual match not found.")
    before = to_json(match)
    db.delete(match)
    audit.record(db, actor.actor, "manual_match.delete", entity_type="book_entry", entity_id=match.book_key,
                 report_date=match.book_date or match.bank_date, before=before, meta={"match_uid": match_uid})
    db.commit()
    return {"deleted": match_uid}
