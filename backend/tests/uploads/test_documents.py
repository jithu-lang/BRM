"""Finding documents inside a file: single document, one per tab, stacked in one sheet, repeated headers."""
import pandas as pd

from app.modules.uploads.parsing.roles import detect_and_extract_all

BANK_H = ["Date", "Value Date", "Chq No", "Remarks", "Debit", "Credit", "Balance"]
COLL_H = ["Collection Date", "Collection Number", "Customer Code", "Customer Name", "Salesman Code", "Salesman Name",
          "Doc Date", "Doc Type", "Doc Number", "Doc Amount", "Collected Amount", "Collection Mode", "Cheque No",
          "Cheque Date", "Bank", "Payment Mode"]
CHAL_H = ["S No", "Cheque No", "Cheque Date", "Bank", "Cheque Amount"]
CIG_H = ["Vr No", "Vr Dt", "Type", "Ref No", "Ref Dt", "Code", "Name", "Debit", "Credit", "Vr Narration", "Ins No",
         "Ins Dt", "Ins Amount"]
W = 16
BANK = [BANK_H, ["04/11/2026", "04/11/2026", None, "UPI/630097922026/SHOP/BKID", None, 1500, 90000], ["Total", None, None, None, None, 1500, None]]
COLL = [COLL_H, ["04/11/2026", "PY1", "C1", "Shop 1", "S1", "Ravi", "01/11/2026", "INV", "D1", 1500, 1500, "Cheque",
                 "2026gp04/11", "04/11/2026", "SBI", "Credit"]]
CHAL = [CHAL_H, [1, "123456", "04/11/2026", "SBI", 900]]
CIG = [CIG_H, ["BRT1", "04/11/2026", "BRT", None, None, "BK", "Bank", 1500, None, "n", "2026gp04/11", "04/11/2026", 1500]]


def frame(rows):
    return pd.DataFrame([list(r) + [None] * (W - len(r)) for r in rows])


def found(sheets):
    return {d.role: d for d in detect_and_extract_all(b"", "pack.xlsx", sheets=sheets)}


def test_single_document_file():
    docs = found([("Sheet1", frame(COLL))])
    assert list(docs) == ["collection_sheet"] and len(docs["collection_sheet"].rows) == 1


def test_one_document_per_tab_and_derived_tab_imported_once():
    docs = found([("Bank", frame(BANK)), ("RAW", frame(COLL)), ("WITHOUT CIG", frame(COLL)),
                  ("Challan", frame(CHAL)), ("Cig", frame(CIG))])
    assert set(docs) == {"bank_statement", "collection_sheet", "challan_statement", "cig_receipt_sheet"}
    assert docs["collection_sheet"].sheet_name == "RAW" and docs["collection_sheet"].skipped_sheets == ["WITHOUT CIG"]
    assert len(docs["bank_statement"].rows) == 1  # the Total line has no date and is skipped


def test_all_documents_stacked_in_one_sheet():
    blank = [[None] * W]
    docs = found([("Sheet1", frame([["Daily pack"]] + BANK + blank + COLL + blank + [["Challan"]] + CHAL + blank + CIG))])
    assert {role: len(d.rows) for role, d in docs.items()} == {
        "bank_statement": 1, "collection_sheet": 1, "challan_statement": 1, "cig_receipt_sheet": 1}
    assert docs["challan_statement"].rows[0]["cheque_no"] == "123456"  # no register lines mixed into the challan


def test_repeated_header_with_different_column_order():
    swapped = COLL_H[:9] + ["Collected Amount", "Doc Amount"] + COLL_H[11:]
    day2 = ["05/11/2026", "PY2", "C2", "Shop 2", "S1", "Ravi", "01/11/2026", "INV", "D2", 750, 900, "Cheque",
            "3993gp05/11", "05/11/2026", "SBI", "Credit"]
    rows = found([("RAW", frame(COLL + [swapped, day2]))])["collection_sheet"].rows
    assert [r["collection_number"] for r in rows] == ["PY1", "PY2"]  # the repeated header is not a row
    assert float(rows[1]["collected_amount"]) == 750 and float(rows[1]["doc_amount"]) == 900
