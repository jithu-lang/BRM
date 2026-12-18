
from datetime import date, datetime
from pathlib import Path

import pandas as pd

from app.modules.uploads.parsing.raw_sheets import drop_duplicate_sheets


def clean(value):
    if pd.isna(value):
        return ""
    if isinstance(value, (datetime, date)):
        return value.strftime("%d-%b-%y")
    return str(value).strip()


def is_date(value):
    if not value:
        return False

    try:
        pd.to_datetime(value, dayfirst=True, errors="raise")
        return True
    except (ValueError, TypeError):
        return False


def parse_workbook(path: Path):
    workbook = pd.read_excel(
        path,
        sheet_name=None,
        header=None,
        dtype=object,
    )

    results = []

    # The same sheet twice in one workbook: read it once (otherwise every voucher shows twice).
    for sheet_name, frame in drop_duplicate_sheets(list(workbook.items())):
        header_index = None

        # Find the actual report header.
        for index, row in frame.iterrows():
            values = [clean(v).lower() for v in row.tolist()]

            if all(
                any(label in value for value in values)
                for label in (
                    "date",
                    "particulars",
                    "vch type",
                    "vch no",
                    "debit",
                    "credit",
                )
            ):
                header_index = index
                break

        if header_index is None:
            continue

        transactions = []

        for _, row in frame.iloc[header_index + 1:].iterrows():
            values = [clean(v) for v in row.tolist()]

            if not any(values):
                continue

            # A genuine transaction must have a date and Dr/Cr.
            if (
                len(values) >= 7
                and is_date(values[0])
                and values[1].lower() in ("dr", "cr")
            ):
                vch_type = values[3].strip()

                # Ignore report totals and summary rows.
                if vch_type.lower() in (
                    "total",
                    "grand total",
                ):
                    continue

                transaction = {
                    "date": values[0],
                    "dr_cr": values[1],
                    "particulars": values[2],
                    "vch_type": vch_type,
                    "vch_no": values[4],
                    "debit": values[5],
                    "credit": values[6],
                    "narration": "",
                }

                transactions.append(transaction)

            elif transactions:
                # Attach narration only when it appears in column C
                # and the remaining transaction columns are empty.
                narration = values[2] if len(values) > 2 else ""

                other_values = values[:2] + values[3:]

                if narration and not any(other_values):
                    previous = transactions[-1]["narration"]

                    transactions[-1]["narration"] = (
                        f"{previous} {narration}".strip()
                    )

        if transactions:
            results.append({
                "sheet_name": str(sheet_name),
                "transactions": transactions,
                "transaction_count": len(transactions),
            })

    if not results:
        raise ValueError(
            "No Cheque in Hand Book report was found in this workbook."
        )

    return results
