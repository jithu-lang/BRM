"""Low-level spreadsheet loading, independent of document role parsing."""
from io import BytesIO

import pandas as pd


def read_raw_sheets(contents: bytes, filename: str):
    """Return worksheet names and unprocessed frames for supported upload formats."""
    suffix = filename.lower().rsplit(".", 1)[-1]
    if suffix == "csv":
        return [("Sheet1", pd.read_csv(BytesIO(contents), header=None, dtype=object))]
    if suffix == "xlsx":
        return list(pd.read_excel(BytesIO(contents), sheet_name=None, header=None, dtype=object).items())
    if suffix == "xls":
        return list(pd.read_excel(BytesIO(contents), sheet_name=None, header=None, dtype=object, engine="xlrd").items())
    raise ValueError("Only CSV, XLSX and XLS files are supported.")
