import React, { useCallback, useEffect, useState } from 'react'
import { apiJson } from '../../api/client'
import { useAuth } from '../../auth/AuthProvider'

function formatTime(value) {
  if (!value) return '—'
  const dt = new Date(value)
  return Number.isNaN(dt.getTime()) ? String(value) : dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function deviceName(userAgent) {
  const ua = String(userAgent || '')
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : ''
  return [browser, os].filter(Boolean).join(' on ')
}

export default function AccountPage() {
  const { user, logout } = useAuth()
  const [sessions, setSessions] = useState([])
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try { setSessions(await apiJson('/api/auth/sessions')) } catch (err) { setError(err.message) }
  }, [])
  useEffect(() => { load() }, [load])

  async function changePassword(e) {
    e.preventDefault()
    if (next !== repeat) { setError('The new passwords do not match.'); return }
    setBusy(true); setError(''); setMessage('')
    try {
      await apiJson('/api/auth/password', { method: 'POST', body: { current_password: current, new_password: next } })
      setCurrent(''); setNext(''); setRepeat('')
      setMessage('Password changed. Your other devices were signed out.')
      load()
    } catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  async function revoke(session) {
    if (session.current) { logout(); return }
    setBusy(true); setError('')
    try { await apiJson(`/api/auth/sessions/${session.id}`, { method: 'DELETE' }); setMessage('That device was signed out.'); load() }
    catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  return (
    <>
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>{user?.full_name || user?.username}</h2>
            <p className="helper">Signed in as <b>{user?.username}</b> · role <b>{user?.role}</b></p>
          </div>
          <button type="button" className="secondary" onClick={logout}>Sign out</button>
        </div>
        {message && <div className="notice success">{message}</div>}
        {error && <div className="notice error">{error}</div>}
        <form className="user-form" onSubmit={changePassword}>
          <label>Current password<input type="password" value={current} onChange={e => setCurrent(e.target.value)} autoComplete="current-password" /></label>
          <label>New password<input type="password" value={next} onChange={e => setNext(e.target.value)} autoComplete="new-password" /></label>
          <label>Repeat new password<input type="password" value={repeat} onChange={e => setRepeat(e.target.value)} autoComplete="new-password" /></label>
          <button type="submit" className="primary" disabled={busy || !current || next.length < 10 || !repeat}>Change password</button>
        </form>
      </section>

      <section className="panel register-panel">
        <div className="register-heading">
          <div><h2>Signed-in devices</h2><p className="helper">Sign out any device you do not recognise. A session lasts until it has been unused for the configured number of days.</p></div>
          <div className="chip">{sessions.length} active</div>
        </div>
        <div className="table-wrap">
          <table className="bill-table">
            <thead><tr><th>Device</th><th>IP address</th><th>Signed in</th><th>Last active</th><th></th></tr></thead>
            <tbody>
              {sessions.map(s => (
                <tr key={s.id}>
                  <td><div className="cell"><b>{deviceName(s.user_agent)}{s.current ? ' (this device)' : ''}</b><span className="tiny">{s.user_agent || ''}</span></div></td>
                  <td>{s.ip || '—'}</td>
                  <td>{formatTime(s.created_at)}</td>
                  <td>{formatTime(s.last_used_at)}</td>
                  <td><button type="button" className="outline" disabled={busy} onClick={() => revoke(s)}>Sign out</button></td>
                </tr>
              ))}
              {!sessions.length && <tr><td className="empty" colSpan={5}>No active sessions.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
