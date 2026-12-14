"""read_documents: finding documents in a workbook (one per tab, tabs of one type merged,
repeated headers, bank statements told apart by the bank named above the header)."""
from io import BytesIO

import pandas as pd

from app.modules.uploads.parsing.readers import read_documents

BANK_H = ["Date", "Value Date", "Chq No", "Remarks", "Debit", "Credit", "Balance"]
COLL_H = ["Collection Date", "Collection Number", "Customer Code", "Customer Name", "Salesman Code", "Salesman Name",
          "Doc Date", "Doc Type", "Doc Number", "Doc Amount", "Collected Amount", "Collection Mode", "Cheque No",
          "Cheque Date", "Bank", "Payment Mode"]
CHAL_H = ["S No", "Cheque No", "Cheque Date", "Bank", "Cheque Amount"]
CIG_H = ["Vr No", "Vr Dt", "Type", "Ref No", "Ref Dt", "Code", "Name", "Debit", "Credit", "Vr Narration", "Ins No",
         "Ins Dt", "Ins Amount"]
W = 16
BANK = [BANK_H, ["04/11/2026", "04/11/2026", None, "UPI/630097922026/SHOP/BKID", None, 1500, 90000],
        ["Total", None, None, None, None, 1500, None]]
COLL = [COLL_H, ["04/11/2026", "PY1", "C1", "Shop 1", "S1", "Ravi", "01/11/2026", "INV", "D1", 1500, 1500, "Cheque",
                 "2026gp04/11", "04/11/2026", "SBI", "Credit"]]
CHAL = [CHAL_H, [1, "123456", "04/11/2026", "SBI", 900]]
CIG = [CIG_H, ["BRT1", "04/11/2026", "BRT", None, None, "1UE01", "Bank", 1500, None, "n", "2026gp04/11", "04/11/2026", 1500]]


def workbook(sheets):
    out = BytesIO()
    with pd.ExcelWriter(out, engine="openpyxl") as writer:
        for name, rows in sheets:
            pd.DataFrame([list(r) + [None] * (W - len(r)) for r in rows]).to_excel(writer, sheet_name=name, header=False, index=False)
    return out.getvalue()


def found(sheets):
    return {d["role"]: d for d in read_documents(workbook(sheets), "pack.xlsx")}


def test_single_document_file():
    docs = found([("Sheet1", COLL)])
    assert list(docs) == ["collection_sheet"] and len(docs["collection_sheet"]["records"]) == 1


def test_one_document_per_tab():
    docs = found([("Bank", [["TMB LTD A/C NO.016150050801213"]] + BANK), ("RAW", COLL), ("Challan", CHAL), ("Cig", CIG)])
    assert set(docs) == {"tmb_bank_statement", "collection_sheet", "challan_statement", "cig_receipt_sheet"}
    assert len(docs["tmb_bank_statement"]["records"]) == 1  # the Total line is skipped


def test_tabs_of_the_same_type_are_one_document():
    day2 = ["05/11/2026", "PY2", "C2", "Shop 2", "S1", "Ravi", "01/11/2026", "INV", "D2", 900, 900, "Cheque",
            "3993gp05/11", "05/11/2026", "SBI", "Credit"]
    docs = found([("Day 1", COLL), ("Day 2", [COLL_H, day2])])
    collection = docs["collection_sheet"]
    assert [r["collection_number"] for r in collection["records"]] == ["PY1", "PY2"]
    assert [s["sheet_name"] for s in collection["sheets"]] == ["Day 1", "Day 2"]


def test_repeated_header_is_not_a_row():
    day2 = ["05/11/2026", "PY2", "C2", "Shop 2", "S1", "Ravi", "01/11/2026", "INV", "D2", 900, 750, "Cheque",
            "3993gp05/11", "05/11/2026", "SBI", "Credit"]
    rows = found([("RAW", COLL + [COLL_H, day2])])["collection_sheet"]["records"]
    assert [r["collection_number"] for r in rows] == ["PY1", "PY2"]


def test_bank_statement_without_a_bank_name_says_so():
    import pytest
    from app.modules.uploads.parsing.readers import UnnamedBankStatement
    with pytest.raises(UnnamedBankStatement):
        found([("Bank", BANK)])
    # Recognized documents in the same file still load; the unnamed statement is left out.
    assert set(found([("Bank", BANK), ("RAW", COLL)])) == {"collection_sheet"}
    assert "hdfc_bank_statement" in found([("Bank", [["HDFC BANK LTD"]] + BANK)])
    assert "tmb_bank_statement" in found([("TMB Nov", BANK)])  # the tab name names the bank
