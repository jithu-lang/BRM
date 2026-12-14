from app.modules.matching.references import gkey, parse_cheque_reference, txn_last4, txn_reference


def test_parse_cheque_reference_with_date():
    assert parse_cheque_reference("2026gp26/10") == {"last4": "2026", "instrument": "GP", "day": 26, "month": 10, "date": "26/10"}


def test_parse_cheque_reference_compact_date():
    parsed = parse_cheque_reference("0041gp2710")
    assert (parsed["last4"], parsed["day"], parsed["month"]) == ("0041", 27, 10)


def test_parse_cheque_reference_rejects_plain_cheque():
    assert parse_cheque_reference("123456") is None


def test_txn_reference_upi_and_neft():
    assert txn_reference("UPI/630097929397/NAME/BKID/UPI") == "630097929397"
    assert txn_reference("NEFT/NEWCOLOMBOSTORES/HDFCH01356006057") == "HDFCH01356006057"
    assert txn_last4("HDFCH01356006057") == "6057"


def test_group_key_ignores_spacing_and_leading_zeros():
    assert gkey("2322 gp 24/10") == gkey("2322gp2410")
    assert gkey("000123") == "123"
