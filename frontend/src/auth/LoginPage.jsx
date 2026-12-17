import React, { useState } from 'react'
import { useAuth } from './AuthProvider'
import avensonsLogo from '../assets/avensons_logo.png'

export default function LoginPage() {
  const { login, notice } = useAuth()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState('salesperson')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e) {
    e.preventDefault()
    if (!username.trim() || !password || busy) return
    setBusy(true); setError('')
    try { await login(username.trim(), password, role) }
    catch (err) { setError(err?.message || 'Sign-in failed.'); setPassword('') }
    finally { setBusy(false) }
  }

  return (
    <div className="login-shell">
      <form className="login-card" onSubmit={submit}>
        <div className="side-brand login-brand">
          <img className="login-brand-logo" src={avensonsLogo} alt="Avensons Ventures" />
          <div><strong>Bank Reconciliation</strong></div>
        </div>
        <h1>Sign in</h1>
        {notice && !error && <div className="notice warn">{notice}</div>}
        {error && <div className="notice error" role="alert">{error}</div>}
        <label className="field-label" htmlFor="login-username">Username</label>
        <input id="login-username" className="role-select" autoComplete="username" autoFocus
          value={username} onChange={e => setUsername(e.target.value)} />
        <label className="field-label" htmlFor="login-password">Password</label>
        <input id="login-password" className="role-select" type="password" autoComplete="current-password"
          value={password} onChange={e => setPassword(e.target.value)} />
        <label className="field-label" htmlFor="login-role">Role</label>
        <select id="login-role" className="role-select" value={role} onChange={e => setRole(e.target.value)}>
          <option value="admin">Administrator</option>
          <option value="manager">Manager</option>
          <option value="salesperson">Salesperson</option>
        </select>
        <button type="submit" className="primary" disabled={busy || !username.trim() || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="helper">Ask an administrator if you need an account or a new password.</p>
      </form>
    </div>
  )
}
