from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace as Row

from app.modules.matching.bank import build_bank_particulars

DAY = datetime(2026, 10, 26)


def bank(id, remarks, credit, day=DAY):
    return Row(id=id, remarks=remarks, particulars=None, credit=Decimal(credit), value_date=day, statement_date=day)


def collection(id, cheque, amount, number="PY1"):
    return Row(id=id, cheque_no=cheque, collected_amount=Decimal(amount), collection_number=number, cheque_date=DAY)


def test_transfer_matches_last4_and_amount():
    result = build_bank_particulars([collection(1, "2026gp26/10", "1500")], [bank(10, "UPI/630097922026/SHOP/BKID", "1500")], [])
    assert result[1]["matched"] is True
    assert result[1]["bank_row_id"] == 10


def test_group_of_rows_sharing_one_credit():
    rows = [collection(1, "2026gp26/10", "1000"), collection(2, "2026gp26/10", "500")]
    result = build_bank_particulars(rows, [bank(10, "UPI/630097922026/SHOP/BKID", "1500")], [])
    assert result[1]["matched"] and result[2]["matched"]


def test_two_credits_with_same_last4_and_amount_are_ambiguous():
    banks = [bank(10, "UPI/630097922026/A/BKID", "1500"), bank(11, "UPI/630097932026/B/BKID", "1500")]
    result = build_bank_particulars([collection(1, "2026gp26/10", "1500")], banks, [])
    assert result[1]["status"] == "ambiguous" and result[1]["matched"] is False


def test_rerun_resolves_by_date():
    banks = [bank(10, "UPI/630097922026/A/BKID", "1500"), bank(11, "UPI/630097932026/B/BKID", "1500", datetime(2026, 10, 27))]
    result = build_bank_particulars([collection(1, "2026gp26/10", "1500")], banks, [], rerun=True)
    assert result[1]["matched"] is True and result[1]["bank_row_id"] == 10


def test_numeric_cheque_matches_challan():
    challan = Row(id=50, cheque_no="0012345", cheque_amount=Decimal("900"), cheque_date=DAY, bank="SBI", serial_no="1")
    result = build_bank_particulars([collection(1, "12345", "900")], [], [challan])
    assert result[1]["source"] == "challan" and result[1]["matched"] is True
    assert result[1]["challan_row_id"] == 50
