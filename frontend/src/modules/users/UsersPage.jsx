import React, { useCallback, useEffect, useState } from 'react'
import { apiJson } from '../../api/client'
import { useAuth } from '../../auth/AuthProvider'

const ROLES = [
  { key: 'admin', label: 'Administrator', hint: 'Full access across modules; manages users and audit logs. Amounts remain locked.' },
  { key: 'manager', label: 'Manager', hint: 'Uploads and deletes files; edits/deletes food collection and receipt entries; can rerun carry forward.' },
  { key: 'salesperson', label: 'Salesperson', hint: 'Views all records without editing, deleting or uploading.' },
]
const EMPTY_NEW = { username: '', full_name: '', password: '', role: 'manager' }

function formatTime(value) {
  if (!value) return 'Never'
  const dt = new Date(value)
  return Number.isNaN(dt.getTime()) ? String(value) : dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default function UsersPage() {
  const { user: me } = useAuth()
  const [users, setUsers] = useState([])
  const [draft, setDraft] = useState(EMPTY_NEW)
  const [resetFor, setResetFor] = useState(null)
  const [resetPassword, setResetPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try { setUsers(await apiJson('/api/auth/users')) } catch (err) { setError(err.message) }
  }, [])
  useEffect(() => { load() }, [load])

  async function run(action, done) {
    setBusy(true); setError(''); setMessage('')
    try { await action(); setMessage(done); await load() }
    catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  function create(e) {
    e.preventDefault()
    run(async () => {
      await apiJson('/api/auth/users', { method: 'POST', body: { ...draft, full_name: draft.full_name || null } })
      setDraft(EMPTY_NEW)
    }, `User ${draft.username} created.`)
  }

  const update = (u, changes, done) => run(() => apiJson(`/api/auth/users/${u.id}`, { method: 'PATCH', body: changes }), done)

  function submitReset(e) {
    e.preventDefault()
    const u = resetFor
    run(async () => {
      await apiJson(`/api/auth/users/${u.id}`, { method: 'PATCH', body: { password: resetPassword } })
      setResetFor(null); setResetPassword('')
    }, `Password of ${u.username} changed. Their open sessions were signed out.`)
  }

  return (
    <>
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>Add a user</h2>
            <p className="helper">Passwords need at least 10 characters with upper-case, lower-case letters and a digit. Changing a role or password signs that user out everywhere.</p>
          </div>
        </div>
        <form className="user-form" onSubmit={create}>
          <label>Username<input value={draft.username} onChange={e => setDraft({ ...draft, username: e.target.value })} autoComplete="off" required /></label>
          <label>Full name<input value={draft.full_name} onChange={e => setDraft({ ...draft, full_name: e.target.value })} /></label>
          <label>Password<input type="password" value={draft.password} onChange={e => setDraft({ ...draft, password: e.target.value })} autoComplete="new-password" required /></label>
          <label>Role
            <select value={draft.role} onChange={e => setDraft({ ...draft, role: e.target.value })}>
              {ROLES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          </label>
          <button type="submit" className="primary" disabled={busy || !draft.username.trim() || draft.password.length < 10}>Add user</button>
        </form>
        <ul className="role-hints">{ROLES.map(r => <li key={r.key}><b>{r.label}:</b> {r.hint}</li>)}</ul>
      </section>

      <section className="panel register-panel">
        <div className="register-heading">
          <div><h2>Users</h2><p className="helper">Deactivate instead of deleting, so the audit trail keeps the name.</p></div>
          <div className="chip">{users.length} users</div>
        </div>
        {message && <div className="notice success">{message}</div>}
        {error && <div className="notice error">{error}</div>}
        <div className="table-wrap">
          <table className="bill-table">
            <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Actions</th></tr></thead>
            <tbody>
              {users.map(u => {
                const self = u.id === me?.id
                return (
                  <tr key={u.id}>
                    <td><div className="cell"><b>{u.username}{self ? ' (you)' : ''}</b><span className="sub">{u.full_name || ''}</span></div></td>
                    <td>
                      <select className="date-saved" value={u.role} disabled={busy || self}
                        onChange={e => update(u, { role: e.target.value }, `${u.username} is now ${e.target.value}.`)}>
                        {ROLES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                      </select>
                    </td>
                    <td><span className={`badge ${u.is_active ? 'ok' : 'muted'}`}>{u.is_active ? 'Active' : 'Deactivated'}</span></td>
                    <td>{formatTime(u.last_login_at)}</td>
                    <td>
                      <div className="row-actions">
                        <button type="button" className="outline" disabled={busy} onClick={() => { setResetFor(u); setResetPassword('') }}>Reset password</button>
                        {!self && (
                          <button type="button" className="outline" disabled={busy}
                            onClick={() => update(u, { is_active: !u.is_active }, `${u.username} ${u.is_active ? 'deactivated' : 'reactivated'}.`)}>
                            {u.is_active ? 'Deactivate' : 'Reactivate'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
              {!users.length && <tr><td className="empty" colSpan={5}>No users.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {resetFor && (
        <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) setResetFor(null) }}>
          <form className="modal" role="dialog" aria-modal="true" aria-label="Reset password" onSubmit={submitReset}>
            <h3>New password for {resetFor.username}</h3>
            <label>New password<input type="password" autoFocus value={resetPassword} onChange={e => setResetPassword(e.target.value)} autoComplete="new-password" /></label>
            <p className="helper">Their open sessions are signed out. Give them the new password in person or by phone.</p>
            <div className="modal-actions">
              <button type="button" className="secondary" onClick={() => setResetFor(null)} disabled={busy}>Cancel</button>
              <button type="submit" className="primary" disabled={busy || resetPassword.length < 10}>Save</button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}
