# Avensons Bank Reconciliation - Standalone Scaffold

Separate frontend (React + Vite) and backend (FastAPI) with PostgreSQL connection configured. No reconciliation logic or database tables are implemented yet.


## Run backend
```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Update DATABASE_URL in backend/.env
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

## Run frontend
```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

## API routes
- GET `/api/health`
- GET `/api/health/database`
- POST `/api/bank-reconciliation/upload` (CSV/XLS/XLSX)
- POST `/api/bank-reconciliation/reconcile/{upload_id}` (placeholder)

## PostgreSQL
Create a database named `bank_reconciliation` (or change the DATABASE_URL). No tables are created in this scaffold.
