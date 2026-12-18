import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  API_BASE, announceSignedOut, announceToken, apiFetch, describeError, onSessionEnded, onTokenRenewed,
  parseResponse, refreshSession, setAccessToken,
} from '../api/client'

const AuthCtx = createContext(null)
const RETRY_UNREACHABLE_MS = 5000

// status: 'loading' (checking the refresh cookie) | 'signedOut' | 'signedIn'
// A page reload checks the refresh cookie. When the server cannot be reached (restarting, offline)
// the page keeps trying and stays on "Connecting…" instead of showing the sign-in page.
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [status, setStatus] = useState('loading')
  const [notice, setNotice] = useState('')
  const [showLoginSplash, setShowLoginSplash] = useState(false)
  const dismissLoginSplash = useCallback(() => setShowLoginSplash(false), [])

  useEffect(() => {
    let alive = true
    let timer = null
    const check = () => refreshSession().then(data => {
      if (!alive) return
      if (data?.unreachable) {
        setNotice('Cannot reach the server. Retrying…')
        timer = window.setTimeout(check, RETRY_UNREACHABLE_MS)
        return
      }
      setNotice('')
      if (data?.user) { setUser(data.user); setStatus('signedIn') } else setStatus('signedOut')
    })
    check()
    return () => { alive = false; window.clearTimeout(timer) }
  }, [])

  useEffect(() => onSessionEnded(reason => {
    setAccessToken(null); setUser(null); setStatus('signedOut'); setShowLoginSplash(false)
    setNotice(reason === 'elsewhere' ? 'You signed out in another tab.' : 'Your session has ended. Please sign in again.')
  }), [])

  // A token renewed (or a sign-in) in another tab also signs this tab in.
  useEffect(() => onTokenRenewed(data => {
    if (!data?.user) return
    setUser(prev => (prev && prev.id === data.user.id && prev.role === data.user.role ? prev : data.user))
    setStatus('signedIn'); setNotice('')
  }), [])

  const login = useCallback(async (username, password, role) => {
    const response = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST', credentials: 'include', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, role }),
    })
    const { rawText, data } = await parseResponse(response)
    if (!response.ok) throw new Error(describeError(data, rawText, response.status))
    setAccessToken(data.access_token, data.expires_in)
    announceToken(data)
    try { window.sessionStorage.setItem('brm-signed-in-now', '1') } catch { /* private mode */ } // the app opens on Upload
    setUser(data.user); setStatus('signedIn'); setNotice(''); setShowLoginSplash(true)
  }, [])

  const logout = useCallback(async () => {
    try { await apiFetch(`${API_BASE}/api/auth/logout`, { method: 'POST' }) } catch { /* signed out locally anyway */ }
    announceSignedOut()
    setAccessToken(null); setUser(null); setStatus('signedOut'); setNotice('You have signed out.'); setShowLoginSplash(false)
  }, [])

  const value = useMemo(() => ({
    user, status, notice, login, logout, setUser, showLoginSplash, dismissLoginSplash,
    can: {
      admin: user?.role === 'admin',
      edit: user?.role === 'manager' || user?.role === 'admin', // upload, rerun and collection/receipt corrections
      reconcile: user?.role === 'admin',
    },
  }), [user, status, notice, login, logout, showLoginSplash, dismissLoginSplash])

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthCtx)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}