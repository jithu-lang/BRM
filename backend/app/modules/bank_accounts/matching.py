"""Match status of Statement of Account (SOA) entries against the same bank's bank statement.

The rule comes from the prefix of the SOA Voucher Number (CO-26-27/0504 -> CO):

  CO     amount + instrument number found in the bank statement Remarks
  DR     amount + instrument number found in the bank statement Remarks, and those Remarks
         contain a rejection keyword ("reject")
  JV     amount + instrument number equal to the bank statement Chq No
  BP     same as JV
  other  amount only (e.g. BRT receipts)

Amount: the SOA is the company's ledger of the bank account, so its Debit (money in) is the
bank statement's Credit. Entries booked on the SOA Credit side (BP payments, DR bounced cheques,
some JVs) have 0 in Debit; they are compared with the bank statement's Debit instead, the mirror
of the same rule. Change BANK_SIDE_FOR_SOA_CREDIT to "credit" to compare those with Credit too.

Instrument number: the SOA InstrumentNumber; when it is blank, the cheque number written in the
SOA Remarks ("TMB Q NO.569920/18.09.26 …" -> 569920). Numbers are compared on their digits, so
"8870 GP 12/9" looks for 8870.

Status:
  Matched         every check of the rule passed
  Amount matched  the amount was found but the instrument check failed or had nothing to check
  Not matched     no bank statement row with that amount
Each bank statement row is used by one SOA entry at most (full matches are assigned first).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date

# ---- settings -------------------------------------------------------------------------------
REJECT_KEYWORDS = ("reject",)          # DR: bank Remarks must contain one of these (any case)
AMOUNT_TOLERANCE = 0.01                # rupees
WINDOW_DAYS_BEFORE = 7                 # bank rows dated this many days before the voucher date…
WINDOW_DAYS_AFTER = 7                  # …to this many days after it are searched
BANK_SIDE_FOR_SOA_CREDIT = "debit"     # see module docstring
PREFIX_ALIASES = {"D": "DR"}           # "D 46" debit-note vouchers follow the DR rule

RULES = {
    "CO": {"label": "CO", "reference": "remarks"},
    "DR": {"label": "DR", "reference": "remarks", "reject": True},
    "JV": {"label": "JV", "reference": "chq"},
    "BP": {"label": "BP", "reference": "chq"},
}
OTHER_RULE = {"label": "Other", "reference": None}

MATCHED, AMOUNT_ONLY, NOT_MATCHED = "Matched", "Amount matched", "Not matched"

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


def has_reject_keyword(remarks) -> bool:
    text = str(remarks or "").lower()
    return any(word in text for word in REJECT_KEYWORDS)


def soa_amount(entry: SoaEntry) -> tuple[float, str]:
    """(amount, bank column it is compared with)."""
    if entry.debit:
        return entry.debit, "credit"
    return entry.credit, BANK_SIDE_FOR_SOA_CREDIT


def _in_window(entry: SoaEntry, bank: BankEntry) -> bool:
    if not entry.voucher_date or not bank.day:
        return True
    delta = (bank.day - entry.voucher_date).days
    return -WINDOW_DAYS_BEFORE <= delta <= WINDOW_DAYS_AFTER


def _reference_ok(rule: dict, ref: str, bank: BankEntry) -> bool:
    if rule["reference"] == "remarks":
        ok = ref_in_remarks(ref, bank.remarks)
    elif rule["reference"] == "chq":
        ok = ref_in_chq(ref, bank.chq_no)
    else:
        return True
    return ok and (not rule.get("reject") or has_reject_keyword(bank.remarks))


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
    if rule["reference"] is None:
        return ""
    where = "Remarks" if rule["reference"] == "remarks" else "Chq No"
    if not ref:
        return f"Amount found in bank {side}; the entry has no instrument number to check against {where}."
    extra = " with a 'rejected' remark" if rule.get("reject") else ""
    return f"Amount found in bank {side}, but no row with instrument {ref} in {where}{extra}."


def match_entries(soa: list[SoaEntry], bank: list[BankEntry]) -> dict[int, dict]:
    """SOA id -> {status, rule, reference, compared_with, reason, bank}."""
    results: dict[int, dict] = {}
    used: set[int] = set()
    plans = []
    for entry in soa:
        prefix, rule = rule_for(entry.voucher_number)
        amount, side = soa_amount(entry)
        ref = reference_of(entry) if rule["reference"] else ""
        same_amount = [
            b for b in bank
            if amount and abs(getattr(b, side) - amount) <= AMOUNT_TOLERANCE and _in_window(entry, b)
        ]
        # Closest date first, so the nearest bank row wins.
        same_amount.sort(key=lambda b: abs((b.day - entry.voucher_date).days) if b.day and entry.voucher_date else 0)
        plans.append((entry, prefix, rule, amount, side, ref, same_amount))

    def record(entry, rule, ref, side, status, chosen, reason=""):
        results[entry.id] = {
            "status": status,
            "rule": rule["label"],
            "reference": ref or None,
            "compared_with": f"bank {side}",
            "reason": reason,
            "bank": None if chosen is None else {
                "id": chosen.id, "date": chosen.day.isoformat() if chosen.day else None,
                "chq_no": chosen.chq_no, "remarks": chosen.remarks,
                "debit": chosen.debit, "credit": chosen.credit, **chosen.extra,
            },
        }

    # Pass 1: full matches.
    for entry, _prefix, rule, _amount, side, ref, candidates in plans:
        if rule["reference"] is None:
            continue
        chosen = next((b for b in candidates if b.id not in used and _reference_ok(rule, ref, b)), None)
        if chosen:
            used.add(chosen.id)
            record(entry, rule, ref, side, MATCHED, chosen)
    # Pass 2: amount-only rule (other prefixes) and amount-only fallbacks.
    for entry, _prefix, rule, amount, side, ref, candidates in plans:
        if entry.id in results:
            continue
        chosen = next((b for b in candidates if b.id not in used), None)
        if chosen is None:
            reason = "Zero amount." if not amount else f"No bank statement row with {side} {inr(amount)}."
            record(entry, rule, ref, side, NOT_MATCHED, None, reason)
            continue
        used.add(chosen.id)
        if rule["reference"] is None:
            record(entry, rule, ref, side, MATCHED, chosen)
        else:
            record(entry, rule, ref, side, AMOUNT_ONLY, chosen, _why_not(rule, ref, side))
    return results