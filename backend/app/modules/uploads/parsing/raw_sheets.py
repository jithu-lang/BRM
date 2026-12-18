"""Low-level spreadsheet loading, independent of document role parsing."""
import hashlib
from io import BytesIO

import pandas as pd


def drop_duplicate_sheets(frames):
    """Keep one copy of sheets with identical contents (a workbook with the same sheet twice would
    otherwise store, match and show every row twice). frames: [(sheet name, DataFrame)] in sheet
    order; the first copy is kept."""
    seen = set()
    out = []
    for name, frame in frames:
        trimmed = frame.dropna(how="all").dropna(axis=1, how="all")
        body = trimmed.astype(str).to_csv(index=False, header=False) if not trimmed.empty else ""
        fingerprint = hashlib.sha1(body.encode("utf-8", "replace")).hexdigest()
        if body and fingerprint in seen:
            continue
        seen.add(fingerprint)
        out.append((name, frame))
    return out


def read_raw_sheets(contents: bytes, filename: str):
    """Return worksheet names and unprocessed frames for supported upload formats."""
    suffix = filename.lower().rsplit(".", 1)[-1]
    if suffix == "csv":
        return [("Sheet1", pd.read_csv(BytesIO(contents), header=None, dtype=object))]
    if suffix == "xlsx":
        return drop_duplicate_sheets(list(pd.read_excel(BytesIO(contents), sheet_name=None, header=None, dtype=object).items()))
    if suffix == "xls":
        return drop_duplicate_sheets(list(pd.read_excel(BytesIO(contents), sheet_name=None, header=None, dtype=object, engine="xlrd").items()))
    raise ValueError("Only CSV, XLSX and XLS files are supported.")
