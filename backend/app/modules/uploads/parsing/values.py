from datetime import date, datetime
from decimal import Decimal


def json_value(value):
    if value is None:
        return None
    # Pandas NaT is also a datetime subclass, so detect missing scalars before
    # the datetime branch or it can escape as the string "NaT".
    try:
        import pandas as pd
        if pd.isna(value):
            return None
    except (ImportError, TypeError, ValueError):
        pass
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if hasattr(value, "item"):
        try:
            return value.item()
        except (ValueError, TypeError):
            pass
    return value
