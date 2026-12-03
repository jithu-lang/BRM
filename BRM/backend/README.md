# Bank Reconciliation Backend

## Setup
```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Update DATABASE_URL in .env to your local PostgreSQL database
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

API docs: http://127.0.0.1:8000/docs

No application tables are created yet. The database health endpoint only tests connectivity.
