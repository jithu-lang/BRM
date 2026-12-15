"""Match status of Statement of Account (SOA) entries against the same bank's bank statement.

The rule comes from the prefix of the SOA Voucher Number (CO-26-27/0504 -> CO):

  RE     out of scope: not compared (status "Out of scope", never a mismatch)
  CO     amount only; the instrument number is not checked
  JV     amount + instrument number equal to the bank statement Chq No (C column). Either side:
         an Avensons credit is a bank debit and an Avensons debit is a bank credit
  BP     amount + instrument number equal to the bank statement Chq No (C column);
         Avensons credit -> bank debit
  BRT    amount only (as before)
  DR     cheque bounce: ONE entry in the Avensons book, TWO in the bank statement. The bank
         row whose Remarks START with "reject" and contain the instrument number (same amount),
         plus the original deposit of that cheque (same amount, opposite column, dated on or
         before the reject row). Both bank rows are used by this one entry
  other  amount to amount (Avensons debit -> bank credit and vice versa)

Amount: the SOA is the company's ledger of the bank account, so its Debit (money in) is the bank
statement's Credit and its Credit (money out) the bank statement's Debit.

Instrument number: the SOA InstrumentNumber; when it is blank, the cheque number written in the
SOA Remarks ("TMB Q NO.569920/18.09.26 …" -> 569920). Numbers are compared on their digits, so
"8870 GP 12/9" looks for 8870.

Status:
  Matched         every check of the rule passed
  Amount matched  the amount was found but the instrument check failed or had nothing to check
                  (DR: the reject row was found but not the original deposit, or the reverse)
  Not matched     no bank statement row with that amount
  Out of scope    RE vouchers
Each bank statement row is used by one SOA entry at most (full matches are assigned first).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date

# ---- settings -------------------------------------------------------------------------------
REJECT_PREFIXES = ("reject",)          # DR: bank Remarks must START with one of these (any case)
AMOUNT_TOLERANCE = 0.01                # rupees
WINDOW_DAYS_BEFORE = 7                 # bank rows dated this many days before the voucher date…
WINDOW_DAYS_AFTER = 7                  # …to this many days after it are searched
DR_DEPOSIT_DAYS_BEFORE = 30            # DR: the original deposit may be this many days before the reject row
PREFIX_ALIASES = {"D": "DR"}           # "D 46" debit-note vouchers follow the DR rule

RULES = {
    "RE": {"label": "RE", "out_of_scope": True},
    "CO": {"label": "CO", "reference": None},
    "JV": {"label": "JV", "reference": "chq", "both_sides": True},
    "BP": {"label": "BP", "reference": "chq"},
    "BRT": {"label": "BRT", "reference": None},
    "DR": {"label": "DR", "reference": "remarks", "bounce": True},
}
OTHER_RULE = {"label": "Other", "reference": None}

MATCHED, AMOUNT_ONLY, NOT_MATCHED, OUT_OF_SCOPE = "Matched", "Amount matched", "Not matched", "Out of scope"
STATUSES = (MATCHED, AMOUNT_ONLY, NOT_MATCHED, OUT_OF_SCOPE)

_CHEQUE_IN_REMARKS = re.compile(r"\b(?:q|chq|cheque|ch)\.?\s*(?:no)?\.?\s*[:.\-]?\s*(\d{3,})", re.IGNORECASE)


@dataclass
class SoaEntry:
    id: int
    voucher_number: str | None
    voucher_date: date | None
    debit: float
    credit: float
    instrument_number: str | None
    remarks: str | None


@dataclass
class BankEntry:
    id: int
    day: date | None
    chq_no: str | None
    remarks: str | None
    debit: float
    credit: float
    extra: dict = field(default_factory=dict)  # shown with the match (date, particulars …)


def voucher_prefix(voucher_number: str | None) -> str:
    match = re.match(r"\s*([A-Za-z]+)", str(voucher_number or ""))
    prefix = match.group(1).upper() if match else ""
    return PREFIX_ALIASES.get(prefix, prefix)


def rule_for(voucher_number: str | None) -> tuple[str, dict]:
    prefix = voucher_prefix(voucher_number)
    return (prefix, RULES[prefix]) if prefix in RULES else (prefix, OTHER_RULE)


def _digits(value) -> str:
    return re.sub(r"\D", "", str(value or ""))


def reference_of(entry: SoaEntry) -> str:
    """Instrument number to look for (digits only): InstrumentNumber, else the cheque number in Remarks."""
    runs = re.findall(r"\d+", str(entry.instrument_number or ""))
    if runs:
        return max(runs, key=len).lstrip("0")  # "8870 GP 12/9" -> "8870"
    found = _CHEQUE_IN_REMARKS.search(str(entry.remarks or ""))
    return found.group(1).lstrip("0") if found else ""


def ref_in_chq(ref: str, chq_no) -> bool:
    chq = _digits(chq_no).lstrip("0")
    if not (ref and chq):
        return False
    if chq == ref:
        return True
    # Leading digits are often dropped on one side (branch code / account prefix): allow a suffix match.
    return len(ref) >= 4 and len(chq) >= 4 and (chq.endswith(ref) or ref.endswith(chq))


def ref_in_remarks(ref: str, remarks) -> bool:
    if not ref:
        return False
    for run in re.findall(r"\d+", str(remarks or "")):
        run = run.lstrip("0")
        if run == ref or (len(ref) >= 4 and run.endswith(ref)):
            return True
    return False


def starts_with_reject(remarks) -> bool:
    text = re.sub(r"^[\W_]+", "", str(remarks or "")).lower()
    return any(text.startswith(word) for word in REJECT_PREFIXES)


# Kept for callers of the earlier name.
has_reject_keyword = starts_with_reject


def soa_sides(entry: SoaEntry, both: bool = False) -> list[tuple[float, str]]:
    """[(amount, bank column it is compared with)]: Avensons debit -> bank credit, credit -> bank debit."""
    sides = []
    if entry.debit:
        sides.append((entry.debit, "credit"))
    if entry.credit and (both or not entry.debit):
        sides.append((entry.credit, "debit"))
    return sides or [(0.0, "credit")]


def soa_amount(entry: SoaEntry) -> tuple[float, str]:
    return soa_sides(entry)[0]


def _in_window(entry: SoaEntry, bank: BankEntry) -> bool:
    if not entry.voucher_date or not bank.day:
        return True
    delta = (bank.day - entry.voucher_date).days
    return -WINDOW_DAYS_BEFORE <= delta <= WINDOW_DAYS_AFTER


def _same(value: float, amount: float) -> bool:
    return bool(amount) and abs(value - amount) <= AMOUNT_TOLERANCE


def _reference_ok(rule: dict, ref: str, bank: BankEntry) -> bool:
    if rule.get("reference") == "remarks":
        return ref_in_remarks(ref, bank.remarks)
    if rule.get("reference") == "chq":
        return ref_in_chq(ref, bank.chq_no)
    return True


def inr(amount: float) -> str:
    """Indian digit grouping: 1065070 -> 10,65,070.00."""
    whole, frac = f"{abs(amount):.2f}".split(".")
    head, tail = whole[:-3], whole[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    if head:
        groups.insert(0, head)
    return ("-" if amount < 0 else "") + ",".join([*groups, tail]) + "." + frac


def _why_not(rule: dict, ref: str, side: str) -> str:
    if rule.get("reference") is None:
        return ""
    where = "Remarks" if rule["reference"] == "remarks" else "Chq No"
    if not ref:
        return f"Amount found in bank {side}; the entry has no instrument number to check against {where}."
    return f"Amount found in bank {side}, but no row with instrument {ref} in {where}."


def _bank_dict(chosen: BankEntry | None) -> dict | None:
    if chosen is None:
        return None
    return {
        "id": chosen.id, "date": chosen.day.isoformat() if chosen.day else None,
        "chq_no": chosen.chq_no, "remarks": chosen.remarks,
        "debit": chosen.debit, "credit": chosen.credit, **chosen.extra,
    }


def _by_date(entry: SoaEntry):
    return lambda b: abs((b.day - entry.voucher_date).days) if b.day and entry.voucher_date else 0


def match_entries(soa: list[SoaEntry], bank: list[BankEntry]) -> dict[int, dict]:
    """SOA id -> {status, rule, reference, compared_with, reason, bank[, deposit]}."""
    results: dict[int, dict] = {}
    used: set[int] = set()
    plans = []

    def record(entry, rule, ref, side, status, chosen, reason="", deposit=None):
        results[entry.id] = {
            "status": status,
            "rule": rule["label"],
            "reference": ref or None,
            "compared_with": f"bank {side}" if side else None,
            "reason": reason,
            "bank": _bank_dict(chosen),
            **({"deposit": _bank_dict(deposit)} if deposit is not None else {}),
        }

    for entry in soa:
        prefix, rule = rule_for(entry.voucher_number)
        if rule.get("out_of_scope"):
            record(entry, rule, "", None, OUT_OF_SCOPE, None, f"{prefix} vouchers are out of scope: not compared.")
            continue
        ref = reference_of(entry) if rule.get("reference") else ""
        candidates = []  # (bank row, side) — closest date first
        for amount, side in soa_sides(entry, both=rule.get("both_sides", False)):
            candidates += [(b, side) for b in bank if _same(getattr(b, side), amount) and _in_window(entry, b)]
        candidates.sort(key=lambda pair: _by_date(entry)(pair[0]))
        plans.append((entry, rule, ref, candidates))

    # ---- DR: cheque bounce (reject row + original deposit) -----------------------------------
    for entry, rule, ref, _candidates in plans:
        if not rule.get("bounce"):
            continue
        amount = entry.credit or entry.debit
        rejects = sorted(
            (b for b in bank if b.id not in used and _in_window(entry, b) and starts_with_reject(b.remarks)
             and ref_in_remarks(ref, b.remarks) and (_same(b.debit, amount) or _same(b.credit, amount))),
            key=_by_date(entry))
        reject = rejects[0] if rejects else None
        if reject is None:
            continue
        used.add(reject.id)
        reject_side = "debit" if _same(reject.debit, amount) else "credit"
        deposit_side = "credit" if reject_side == "debit" else "debit"

        def deposit_ok(b, need_ref):
            if b.id in used or not _same(getattr(b, deposit_side), amount):
                return False
            if reject.day and b.day and not (0 <= (reject.day - b.day).days <= DR_DEPOSIT_DAYS_BEFORE):
                return False
            return not need_ref or ref_in_remarks(ref, b.remarks) or ref_in_chq(ref, b.chq_no)

        nearest = (lambda b: abs((reject.day - b.day).days) if reject.day and b.day else 0)
        deposit = min((b for b in bank if deposit_ok(b, True)), key=nearest, default=None) \
            or min((b for b in bank if deposit_ok(b, False)), key=nearest, default=None)
        if deposit is not None:
            used.add(deposit.id)
            record(entry, rule, ref, reject_side, MATCHED, reject,
                   f"Cheque bounce: reject row and the original deposit of {inr(amount)} found.", deposit)
        else:
            record(entry, rule, ref, reject_side, AMOUNT_ONLY, reject,
                   f"Reject row found, but not the original deposit of {inr(amount)} (bank {deposit_side}).")

    # ---- Pass 1: full matches (instrument rules) ------------------------------------------------
    for entry, rule, ref, candidates in plans:
        if entry.id in results or rule.get("reference") is None or rule.get("bounce"):
            continue
        chosen = next(((b, side) for b, side in candidates if b.id not in used and _reference_ok(rule, ref, b)), None)
        if chosen:
            used.add(chosen[0].id)
            record(entry, rule, ref, chosen[1], MATCHED, chosen[0])

    # ---- Pass 2: amount-only rules and amount-only fallbacks ------------------------------------
    for entry, rule, ref, candidates in plans:
        if entry.id in results:
            continue
        chosen = next(((b, side) for b, side in candidates if b.id not in used), None)
        sides = soa_sides(entry, both=rule.get("both_sides", False))
        side_text = " / ".join(side for _, side in sides)
        if chosen is None:
            amount = sides[0][0]
            if not amount:
                reason = "Zero amount."
            elif rule.get("bounce"):
                reason = f"No bank row starting with 'reject' with instrument {ref or '(none)'} and amount {inr(amount)}."
            else:
                reason = f"No bank statement row with {side_text} {inr(amount)}."
            record(entry, rule, ref, side_text, NOT_MATCHED, None, reason)
            continue
        bank_row, side = chosen
        used.add(bank_row.id)
        if rule.get("reference") is None:
            record(entry, rule, ref, side, MATCHED, bank_row)
        elif rule.get("bounce"):
            record(entry, rule, ref, side, AMOUNT_ONLY, bank_row,
                   f"Amount found in bank {side}, but no row starting with 'reject' with instrument {ref or '(none)'} in Remarks.")
        else:
            record(entry, rule, ref, side, AMOUNT_ONLY, bank_row, _why_not(rule, ref, side))
    return results