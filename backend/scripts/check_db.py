"""Quick database connection check (was backend/test_db.py).   python -m scripts.check_db"""
from sqlalchemy import inspect

from app.core.database import check_database_connection, engine

if __name__ == "__main__":
    check_database_connection()
    print("Database connection OK:", engine.url.render_as_string(hide_password=True))
    print("Tables:", ", ".join(sorted(inspect(engine).get_table_names())))
