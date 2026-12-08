import React, { useCallback, useEffect, useState } from 'react'
import { apiJson } from '../../api/client'
import Stats from '../../components/Stats'

const PAGE_SIZE = 50
const EMPTY_FILTERS = { username: '', action: '', status: '', date_from: '', date_to: '', include_requests: false }

const ACTION_LABELS = {
  'auth.login': 'Signed in', 'auth.login_failed': 'Sign-in failed', 'auth.logout': 'Signed out',
  'auth.refresh_reuse_detected': 'Copied session token detected', 'upload.create': 'Uploaded a file',
  'upload.delete': 'Deleted a file', 'report.reconcile': 'Reconciled a date', 'report.rerun': 'Reran a date',
  'carry.edit': 'Corrected an entry', 'carry.delete': 'Deleted an entry', 'carry.undo': 'Undid a correction', 'carry.redo': 'Redid a correction',
  'carry.rerun_all': 'Rerun all', 'user.create': 'Created a user', 'user.update': 'Changed a user',
  'user.password_change': 'Changed own password', 'session.revoke': 'Signed out a session', 'http.request': 'Request',
}

function formatTime(value) {
  if (!value) return '—'
  const dt = new Date(value)
  return Number.isNaN(dt.getTime()) ? String(value) : dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function Details({ row }) {
  const parts = [['Before', row.before], ['After', row.after], ['Details', row.meta]].filter(([, v]) => v && Object.keys(v).length)
  if (!parts.length && !row.request_id) return <span className="none">—</span>
  return (
    <details className="audit-details">
      <summary>Show</summary>
      {parts.map(([label, value]) => (
        <div key={label}><b>{label}</b><pre>{JSON.stringify(value, null, 2)}</pre></div>
      ))}
      <div className="tiny">Request {row.request_id || '—'} · IP {row.ip || '—'}</div>
    </details>
  )
}

export default function AuditPage() {
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [applied, setApplied] = useState(EMPTY_FILTERS)
  const [page, setPage] = useState(1)
  const [data, setData] = useState({ items: [], total: 0 })
  const [actions, setActions] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setError('')
    const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) })
    Object.entries(applied).forEach(([key, value]) => { if (value) query.set(key, String(value)) })
    try { setData(await apiJson(`/api/audit-logs?${query}`)) }
    catch (err) { setError(err.message) }
    finally { setLoading(false) }
  }, [applied, page])

  useEffect(() => { load() }, [load])
  useEffect(() => { apiJson('/api/audit-logs/actions').then(d => setActions(d.actions || [])).catch(() => {}) }, [])

  const set = key => e => setFilters(prev => ({ ...prev, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
  function apply(e) { e.preventDefault(); setPage(1); setApplied(filters) }
  function reset() { setFilters(EMPTY_FILTERS); setApplied(EMPTY_FILTERS); setPage(1) }
  const pages = Math.max(1, Math.ceil((data.total || 0) / PAGE_SIZE))
  const failures = (data.items || []).filter(r => r.status === 'failure').length

  return (
    <section className="panel register-panel">
      <div className="register-heading">
        <div>
          <h2>Audit logs</h2>
          <p className="helper">Every sign-in, upload, reconciliation, correction and admin change, newest first. Rows are never edited or deleted.</p>
        </div>
        <div className="chip">{(data.total || 0).toLocaleString('en-IN')} entries</div>
      </div>
      <form className="register-toolbar audit-filters" onSubmit={apply}>
        <input className="register-search" placeholder="User name" value={filters.username} onChange={set('username')} />
        <select className="date-saved" value={filters.action} onChange={set('action')} aria-label="Action">
          <option value="">All actions</option>
          {actions.map(a => <option key={a} value={a}>{ACTION_LABELS[a] || a}</option>)}
        </select>
        <select className="date-saved" value={filters.status} onChange={set('status')} aria-label="Status">
          <option value="">Success and failure</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
        </select>
        <label className="audit-date">From <input type="date" value={filters.date_from} onChange={set('date_from')} /></label>
        <label className="audit-date">To <input type="date" value={filters.date_to} onChange={set('date_to')} /></label>
        <label className="audit-check"><input type="checkbox" checked={filters.include_requests} onChange={set('include_requests')} /> Include raw requests</label>
        <button type="submit" className="rerun">Apply</button>
        <button type="button" className="outline" onClick={reset}>Reset</button>
      </form>
      {error && <div className="notice error">{error}</div>}
      <Stats items={[['On this page', (data.items || []).length.toLocaleString('en-IN')], ['Failures on this page', failures.toLocaleString('en-IN')], ['Page', `${page} of ${pages}`]]} />
      <div className="table-wrap">
        <table className="bill-table audit-table">
          <thead>
            <tr><th>Time</th><th>User</th><th>Action</th><th>Item</th><th>Report date</th><th>Status</th><th>Details</th></tr>
          </thead>
          <tbody>
            {(data.items || []).map(row => (
              <tr key={row.id}>
                <td>{formatTime(row.at)}</td>
                <td><div className="cell"><b>{row.username || '—'}</b><span className="sub">{row.role || ''}</span></div></td>
                <td><div className="cell"><b>{ACTION_LABELS[row.action] || row.action}</b><span className="tiny">{row.action}</span></div></td>
                <td><div className="cell"><span className="sub">{row.entity_type || '—'}</span><span className="wrap">{row.entity_id || ''}</span></div></td>
                <td>{row.report_date || '—'}</td>
                <td><span className={`badge ${row.status === 'failure' ? 'bad' : 'ok'}`}>{row.status}</span></td>
                <td><Details row={row} /></td>
              </tr>
            ))}
            {!loading && !(data.items || []).length && <tr><td className="empty" colSpan={7}>No audit entries match these filters.</td></tr>}
            {loading && <tr><td className="empty" colSpan={7}>Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="pager">
        <button type="button" className="outline" disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)}>‹ Newer</button>
        <span className="row-count">Page {page} of {pages}</span>
        <button type="button" className="outline" disabled={page >= pages || loading} onClick={() => setPage(p => p + 1)}>Older ›</button>
      </div>
    </section>
  )
}
