from sqlalchemy import JSON, Column, Date, DateTime, ForeignKey, Integer, String, UniqueConstraint
from app.core.database import Base


class UploadedFile(Base):
    __tablename__ = "uploaded_files"
    id = Column(Integer, primary_key=True, index=True)
    upload_id = Column(String(100), nullable=False, unique=True, index=True)
    original_filename = Column(String(500), nullable=False)
    stored_filename = Column(String(255), nullable=True)
    file_type = Column(String(50), nullable=True)
    file_size = Column(Integer, nullable=False, default=0)
    uploaded_at = Column(DateTime(timezone=True), nullable=False)
    role = Column(String(50), nullable=True, index=True)
    report_date = Column(Date, nullable=True, index=True)
    uploaded_by = Column(Integer, nullable=True)


class UploadedSheet(Base):
    __tablename__ = "uploaded_sheets"
    id = Column(Integer, primary_key=True)
    upload_id = Column(String(100), ForeignKey("uploaded_files.upload_id", ondelete="CASCADE"), nullable=False, index=True)
    sheet_name = Column(String(255), nullable=False)
    sheet_index = Column(Integer, nullable=False, default=0)
    header_row = Column(Integer, nullable=True)
    columns_json = Column(JSON, nullable=True)


class SheetColumn(Base):
    __tablename__ = "sheet_columns"
    id = Column(Integer, primary_key=True)
    sheet_id = Column(Integer, ForeignKey("uploaded_sheets.id", ondelete="CASCADE"), nullable=False, index=True)
    column_index = Column(Integer, nullable=False, default=0)
    column_name = Column(String(500), nullable=False)


class UploadDate(Base):
    __tablename__ = "upload_dates"
    __table_args__ = (UniqueConstraint("upload_id", "report_date", name="uq_upload_dates_upload_date"),)
    id = Column(Integer, primary_key=True)
    upload_id = Column(String(100), ForeignKey("uploaded_files.upload_id", ondelete="CASCADE"), nullable=False, index=True)
    report_date = Column(Date, nullable=False, index=True)
    role = Column(String(50), nullable=False)
