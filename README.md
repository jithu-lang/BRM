# Avensons Bank Reconciliation (BRM)

A modular monolith: one FastAPI backend and one React (Vite) frontend. The backend is split into
modules with clear boundaries. Every request is signed in. Responses are cached, requests are
rate-limited, and every change is written to an audit log.

```
BRM/
├── backend/
│   ├── app/
│   │   ├── main.py               create_app(): middleware + routers only
│   │   ├── models.py             imports every model (for Alembic)
│   │   ├── core/                 config, database, security, cache, rate_limit, middleware, errors, logging
│   │   ├── common/               dates.py, money.py (helpers shared by all modules)
│   │   └── modules/
│   │       ├── auth/             users, sign-in, refresh-token sessions, roles
│   │       ├── audit/            audit trail + /api/audit-logs
│   │       ├── uploads/          file upload / delete, parsing/ (readers, role detection, cell values)
│   │       ├── sources/          the 4 imported row tables + repository (date filter in SQL)
│   │       ├── matching/         pure matching logic: references, bank, cigarette, four_sheet
│   │       ├── reports/          build / save / read the report of a date
│   │       └── carry_forward/    corrections (edit/undo/redo), all-dates list, Rerun all
│   ├── alembic/versions/         0001 baseline · 0002 auth/audit/links · 0003 indexes
│   ├── scripts/                  create_admin.py, check_db.py
│   ├── tests/                    matching + file-parsing unit tests (no database needed)
│   ├── requirements.txt
│   └── .env.example
└── frontend/
    └── src/
        ├── main.jsx              bootstrap: AuthProvider -> LoginPage | App
        ├── api/client.js         fetch wrapper: access token, auto-refresh on 401
        ├── auth/                 AuthProvider, LoginPage
        ├── app/                  App (shell), ReportProvider (state + actions), constants
        ├── components/           DataTable, DateFilter, DropZone, CigSwitch, cells, columns, …
        ├── modules/              upload, collection, bank, carryForward, partial, excess, audit, users, account
        ├── lib/                  format, dates, rows
        └── styles/style.css
```

**Rules that keep the monolith clean**

- Calls go one way: `router → service → repository/models`. Routers do not query the database.
- Modules use each other only through `service.py`, never through another module's router.
- `matching/` is pure: rows in, dicts out, no database and no HTTP.
- `core/` holds no business rules.

## First start on the existing server

1. **Back up the database** first (outside the project folder):
   `pg_dump -Fc brm > /var/backups/brm/before_v2.dump`
2. Copy your values into the new `backend/.env`, using `backend/.env.example` as the template. The new keys are:
   - `JWT_SECRET`: generate it with `python -c "import secrets; print(secrets.token_urlsafe(48))"`
   - `BOOTSTRAP_ADMIN_USERNAME` and `BOOTSTRAP_ADMIN_PASSWORD`: the first admin, created when no user exists yet. The password needs 10+ characters with upper-case, lower-case and a digit. Remove both lines after the first start.
   - `UPLOAD_DIR`: point it at your current upload folder (e.g. the old `backend/uploads`) or move the files to the new location.
3. Install and start the backend:
   ```bash
   cd backend
   python -m venv venv && source venv/bin/activate
   pip install -r requirements.txt
   python -m app.main            # or: uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers
   ```
   At start-up the backend:
   - runs `alembic upgrade head`. The migrations work on the existing database as-is, so no `alembic stamp` is needed, and indexes are built without locking the tables.
   - fills `upload_dates` and `report_uploads` for data saved by the old version.
   - creates the first admin.
4. Build the frontend:
   ```bash
   cd frontend
   npm install
   npm run build                # serve frontend/dist/ as before
   ```
5. Sign in as the admin and create the other users under **Users**.

Set `AUTO_MIGRATE=false` if you prefer to run `alembic upgrade head` yourself.

## Sign-in, tokens and sessions

| | Access token | Refresh token |
|---|---|---|
| Form | JWT (HS256): user id, role, session id | random 48-byte string; only its SHA-256 hash is stored |
| Lifetime | 15 min (`ACCESS_TOKEN_MINUTES`) | 7 days, renewed on use (`REFRESH_TOKEN_DAYS`) |
| Kept in | browser memory, sent as `Authorization: Bearer` | httpOnly cookie, `SameSite=Strict`, path `/api/auth` |

- **Rotation:** every refresh issues a new refresh token.
- **Copied-token detection:** if a token that was already rotated out comes back more than 60 seconds later, every session of that user is signed out. Within 60 seconds it's treated as two tabs renewing at once.
- **Immediate effect:** signing out, a password change or a role change ends sessions at once. The session-active check is cached for at most 30 seconds.
- **Self-service:** each user can see and sign out their devices under **My Account**.
- **Passwords:** hashed with scrypt from the Python standard library.
- **HTTPS:** set `COOKIE_SECURE=true` once the site is served over https.
- **Hosting:** the frontend calls the API on the same host name at port 8000, so the cookie is same-site. Use `localhost` (not `127.0.0.1`) for both in development.

**Roles**

| Role | Can |
|---|---|
| viewer | see every report and page |
| accountant | + upload, reconcile, rerun a date, correct carry forward entries |
| admin | + delete uploads, Rerun all, manage users, read audit logs |

Lost admin password: `cd backend && python -m scripts.create_admin --reset admin`

## Upload files: one document or several

Every row of every sheet is checked against the headers of the four documents. A row that reads as
a header starts a block of that document, and the block runs to the next header row of any document.
That covers these layouts:

| File layout | Result |
|---|---|
| One document per file (as before) | one upload |
| One workbook, one document per tab | every recognized tab is included; tabs for the same role are combined into one upload |
| All documents stacked in one sheet | one upload per document; rows of one document are never read under another's header |
| One document repeated per day in a sheet, even with columns in a different order | each recognized header block is read with its own columns; header lines are not imported |
| The same document on several tabs | all matching tabs are included in the role's upload |

- **Saving:** the physical file is stored once. Each document role gets one upload id with rows from every matching tab and its row-level business dates, so matching, reports and Delete work per role. All documents of a file are saved in one transaction, so either all are saved or none.
- **Statement totals:** bank statement summary rows without a transaction date, including labeled total rows, are skipped.
- **Unrecognised headers:** a document whose header row isn't recognised is not imported. Check the upload log, which lists every document found.

## Response caching

- **What's cached:** the GET endpoints `/state`, `/dates`, `/carry-forward/all`, `/uploads/{id}` and `/restore/latest-uploads`.
  - Storage is Redis when `REDIS_URL` is set, otherwise memory (per worker).
  - Entries expire after `CACHE_TTL_SECONDS`.
- **When it's cleared:** every write (upload, delete, reconcile, rerun, correction, Rerun all) clears all cached report data right after it commits, so a page is never stale.
- **ETags:** every cached response carries an `ETag` with `Cache-Control: private, no-cache`. The browser revalidates and gets `304 Not Modified` when nothing changed.
- **Debugging:** the `X-Cache: HIT|MISS` header shows what happened.

With `WEB_WORKERS > 1`, set `REDIS_URL` so all workers share one cache and one set of limits.

## Rate limiting

Fixed window per signed-in user (per IP before sign-in). Going over returns `429` with `Retry-After`.

| Bucket | Default |
|---|---|
| login | 5 / min per IP + username, 20 / hour per IP |
| refresh | 30 / min |
| upload | 10 / min |
| reconcile, rerun, edit, undo, redo | 60 / min |
| Rerun all | 2 / min |
| reads | 120 / min |
| user admin, password change | 30 / min |
| delete uploaded files | 120 / min |

All limits can be changed in `.env` (`RATE_*`), or switched off with `RATE_LIMIT_ENABLED=false`. The
existing limit on simultaneous uploads (`MAX_CONCURRENT_UPLOADS`) stays.

## Audit logs

The `audit_logs` table only ever gains rows; the application never updates or deletes them. Admins read it under **Audit Logs**.

- **Business events:** each is saved in the same transaction as the change it describes:
  - sign-in and sign-out: `auth.login`, `auth.login_failed`, `auth.logout`, `auth.refresh_reuse_detected`
  - files and reports: `upload.create`, `upload.delete`, `report.reconcile`, `report.rerun`
  - carry forward: `carry.edit` / `undo` / `redo` with the old and new values, `carry.rerun_all`
  - administration: `user.create`, `user.update`, `user.password_change`, `session.revoke`
- **Request log:** every POST / PATCH / DELETE is also recorded as `http.request` with path, status and duration, including failed attempts. These are hidden in the page unless "Include raw requests" is ticked.
- **Context on every row:** user, role, session, IP, browser, and the request id. The same id is in the server log and in the `X-Request-ID` response header.

## Database indexes

Chosen from the queries the code runs; see `alembic/versions/0003_query_indexes.py` and the
`__table_args__` of each model.

- **Imported rows:** `(upload_id, id)` and `(upload_id, business date)` on the four row tables, plus cheque and instrument numbers.
  - The date filter now runs in SQL (`sources/repository.py`) instead of loading every row of an upload into Python.
- **`upload_dates`:** a new table, filled at upload time. `/state` and `/dates` no longer read every row of every upload on each call.
- **`report_uploads`:** a new table. "Which reports used this file" is now one indexed lookup when a file is deleted.
- **Other tables:**
  - `uploaded_files (role, uploaded_at, id)`
  - `user_sessions` (token hash, user)
  - `audit_logs` (time, user, action, item)
  - `carry_forward_matches` (evidence key, upload ids)

## API changes for other clients

All existing paths and response shapes are unchanged. What's new:

- **Authentication:**
  - Every `/api/bank-reconciliation/*` call now needs `Authorization: Bearer <token>` from `POST /api/auth/login`.
  - Errors carry `request_id` next to `detail`.
- **New endpoints:**
  - `/api/auth/*`: login, refresh, logout, me, password, sessions, users
  - `/api/audit-logs`
  - `GET /api/bank-reconciliation/carry-forward/all`
  - `POST /api/bank-reconciliation/carry-forward/rerun-all`

The all-dates Carry Forward response contains unmatched and pending entries from saved
reconciliation reports. A legacy `carry_forward_import` table may still exist in databases, but
version1 does not read, create, alter, or delete it. The compatibility revision `0004` is a no-op;
it remains in the migration chain for databases that already recorded that revision.

## Tests

```bash
cd backend && pytest
```

The matching and file-parsing tests need no database. When the code was moved, the new matching modules were also
compared against the original `role_import.py` on 1,200 generated cases, with identical results.
