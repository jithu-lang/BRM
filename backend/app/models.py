"""Imports every model so Base.metadata knows all tables (used by Alembic and scripts)."""
from app.modules.audit.models import AuditLog  # noqa: F401
from app.modules.auth.models import User, UserSession  # noqa: F401
from app.modules.carry_forward.models import CarryForwardMatch  # noqa: F401
from app.modules.reports.models import ReconciliationReport, ReportUpload  # noqa: F401
from app.modules.sources.models import BankStatementRow, ChallanRow, CigaretteReceiptRow, CollectionRow  # noqa: F401
from app.modules.sources.bank_account_models import (  # noqa: F401
    HdfcBankStatementRow, HdfcReceiptRow, TmbBankStatementRow, TmbReceiptRow,
)
from app.modules.uploads.models import SheetColumn, UploadDate, UploadedFile, UploadedSheet
from app.modules.tally.models import TallyUpload  # noqa: F401
from app.modules.same_remarks.models import BankRemarkReview  # noqa: F401
from app.modules.manual_matches.models import ManualMatch  # noqa: F401

__all__ = [
    "AuditLog", "User", "UserSession", "CarryForwardMatch", "ReconciliationReport", "ReportUpload",
    "BankStatementRow", "ChallanRow", "CigaretteReceiptRow", "CollectionRow",
    "TmbReceiptRow", "HdfcReceiptRow", "TmbBankStatementRow", "HdfcBankStatementRow",
    "SheetColumn", "UploadDate", "UploadedFile", "UploadedSheet", "TallyUpload", "BankRemarkReview",
]