from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, Integer, JSON, String

from app.core.database import Base


class TallyUpload(Base):
    __tablename__ = "tally_uploads"

    id = Column(Integer, primary_key=True, index=True)
    original_filename = Column(String(255), nullable=False)
    stored_filename = Column(String(255), nullable=False, unique=True)
    uploaded_by = Column(Integer, nullable=True)
    uploaded_at = Column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
    sheets = Column(JSON, nullable=False, default=list)
