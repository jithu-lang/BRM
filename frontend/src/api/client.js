// API client: every request carries the access token; an expired token is renewed once with the
// refresh cookie and the request is retried. When renewal fails the app returns to the sign-in page.

function resolveApiBase() {
  const configured = import.meta.env.VITE_API_BASE_URL // '' means "same origin" (API behind the same web server)
  if (configured !== undefined) return String(configured).replace(/\/+$/, '')
  if (typeof window === 'undefined') return 'http://localhost:8000'
  // Same host name as the page (localhost stays localhost), so the refresh cookie is same-site.
  const { protocol, hostname } = window.location
  return `${protocol}//${hostname || 'localhost'}:8000`
}

export const API_BASE = resolveApiBase()

let accessToken = null
let refreshPromise = null
const sessionEndedListeners = new Set()

export function setAccessToken(token) { accessToken = token || null }

export function onSessionEnded(listener) {
  sessionEndedListeners.add(listener)
  return () => sessionEndedListeners.delete(listener)
}

// One refresh at a time, shared by every request that is waiting for it.
export function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const response = await fetch(`${API_BASE}/api/auth/refresh`, { method: 'POST', credentials: 'include', cache: 'no-store' })
        if (!response.ok) { accessToken = null; return null }
        const data = await response.json()
        accessToken = data.access_token
        return data
      } catch {
        return null
      }
    })().finally(() => { refreshPromise = null })
  }
  return refreshPromise
}

// Same signature as fetch(url, options); returns the Response.
export async function apiFetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase()
  // GET responses carry an ETag: let the browser revalidate (304) instead of bypassing its cache.
  const cache = method === 'GET' && options.cache === 'no-store' ? 'no-cache' : options.cache
  const send = () => {
    const headers = new Headers(options.headers || {})
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
    return fetch(url, { ...options, cache, headers, credentials: 'include' })
  }
  let response = await send()
  if (response.status === 401 && !String(url).includes('/api/auth/login')) {
    const renewed = await refreshSession()
    if (renewed) response = await send()
    else sessionEndedListeners.forEach(listener => listener())
  }
  return response
}

export async function parseResponse(response) {
  const rawText = await response.text()
  try { return { rawText, data: rawText ? JSON.parse(rawText) : {} } }
  catch { return { rawText, data: { raw_response: rawText } } }
}

export function describeError(data, rawText, status) {
  if (typeof data?.detail === 'string') return data.detail
  if (data?.detail) return JSON.stringify(data.detail, null, 2)
  return rawText || `HTTP ${status}`
}

// JSON helper for the simpler pages: throws Error(message) on failure.
export async function apiJson(path, { method = 'GET', body } = {}) {
  const response = await apiFetch(`${API_BASE}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  })
  const { rawText, data } = await parseResponse(response)
  if (!response.ok) {
    const error = new Error(describeError(data, rawText, response.status))
    error.status = response.status
    throw error
  }
  return data
}
