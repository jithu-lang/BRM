import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, describeError, onSessionEnded, parseResponse, refreshSession, setAccessToken } from '../api/client'

const AuthCtx = createContext(null)

// status: 'loading' (checking the refresh cookie) | 'signedOut' | 'signedIn'
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [status, setStatus] = useState('loading')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let alive = true
    let retryTimer
    const checkSession = async () => {
      try {
        const data = await refreshSession()
        if (!alive) return
        if (data?.user) { setUser(data.user); setStatus('signedIn') } else setStatus('signedOut')
      } catch {
        // Keep checking during a temporary outage; a failed network request isn't a sign-out.
        if (alive) retryTimer = setTimeout(checkSession, 10000)
      }
    }
    checkSession()
    return () => { alive = false; clearTimeout(retryTimer) }
  }, [])

  useEffect(() => onSessionEnded(() => {
    setAccessToken(null); setUser(null); setStatus('signedOut')
    setNotice('Your session has ended. Please sign in again.')
  }), [])

  const login = useCallback(async (username, password, role) => {
    const response = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST', credentials: 'include', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, role }),
    })
    const { rawText, data } = await parseResponse(response)
    if (!response.ok) throw new Error(describeError(data, rawText, response.status))
    setAccessToken(data.access_token)
    setUser(data.user); setStatus('signedIn'); setNotice('')
  }, [])

  const logout = useCallback(async () => {
    try { await apiFetch(`${API_BASE}/api/auth/logout`, { method: 'POST' }) } catch { /* signed out locally anyway */ }
    setAccessToken(null); setUser(null); setStatus('signedOut'); setNotice('You have signed out.')
  }, [])

  const value = useMemo(() => ({
    user, status, notice, login, logout, setUser,
    can: {
      admin: user?.role === 'admin',
      edit: user?.role === 'manager' || user?.role === 'admin', // upload, rerun and collection/receipt corrections
      reconcile: user?.role === 'admin',
    },
  }), [user, status, notice, login, logout])

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthCtx)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
