// API client: every request carries the access token; an expired token is renewed with the refresh
// cookie and the request is retried. Only a real "signed out" answer from the server (401 / 403 on
// /api/auth/refresh) ends the session. A server that is restarting, busy (429 / 5xx) or unreachable
// is retried and never signs anybody out.
//
// Several tabs of the app share one refresh cookie. Each renewal rotates that cookie, so two tabs
// renewing at the same moment could leave the browser holding the older token, which the server
// later treats as a copied token and ends every session. Renewals are therefore taken in turn across
// tabs (Web Locks), and the new access token is passed to the other tabs (BroadcastChannel), which
// then skip their own renewal. The token is also renewed shortly before it expires.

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
let renewTimer = null
let tokenExpiresAt = 0 // ms timestamp of the current access token's expiry
let lastShared = { token: null, data: null, at: 0 } // newest token received from another tab
const sessionEndedListeners = new Set()
const tokenListeners = new Set()

const RENEW_BEFORE_EXPIRY_MS = 60 * 1000
const REFRESH_ATTEMPTS = 5
const channel = typeof window !== 'undefined' && 'BroadcastChannel' in window ? new window.BroadcastChannel('brm-auth') : null

export function setAccessToken(token, expiresIn) {
  accessToken = token || null
  scheduleRenewal(token ? expiresIn : 0)
}

export function onSessionEnded(listener) {
  sessionEndedListeners.add(listener)
  return () => sessionEndedListeners.delete(listener)
}

// Called with the refresh / login payload ({access_token, expires_in, user}) whenever this tab gets a
// new token, also one renewed by another tab.
export function onTokenRenewed(listener) {
  tokenListeners.add(listener)
  return () => tokenListeners.delete(listener)
}

function scheduleRenewal(expiresIn) {
  if (typeof window === 'undefined') return
  window.clearTimeout(renewTimer)
  renewTimer = null
  const seconds = Number(expiresIn)
  tokenExpiresAt = seconds ? Date.now() + seconds * 1000 : 0
  if (!seconds) return
  const delay = Math.max(15000, seconds * 1000 - RENEW_BEFORE_EXPIRY_MS)
  renewTimer = window.setTimeout(() => { renewTimer = null; refreshSession() }, delay)
}

function adopt(data) {
  accessToken = data.access_token
  scheduleRenewal(data.expires_in)
  tokenListeners.forEach(listener => listener(data))
}

channel?.addEventListener('message', event => {
  const msg = event.data || {}
  if (msg.type === 'token' && msg.data?.access_token) {
    lastShared = { token: msg.data.access_token, data: msg.data, at: Date.now() }
    adopt(msg.data)
  } else if (msg.type === 'signed-out') {
    accessToken = null
    scheduleRenewal(0)
    sessionEndedListeners.forEach(listener => listener('elsewhere'))
  }
})

export function announceSignedOut() {
  channel?.postMessage({ type: 'signed-out' })
}

export function announceToken(data) {
  if (data?.access_token) channel?.postMessage({ type: 'token', data })
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

// One POST /api/auth/refresh with retries for transient failures.
// -> { data } renewed · { ended: true } the server says the session is over · { unreachable: true }
async function postRefresh() {
  for (let attempt = 0; attempt < REFRESH_ATTEMPTS; attempt += 1) {
    let response = null
    try {
      response = await fetch(`${API_BASE}/api/auth/refresh`, { method: 'POST', credentials: 'include', cache: 'no-store' })
    } catch {
      response = null // network error / server restarting
    }
    if (response?.ok) return { data: await response.json() }
    if (response && (response.status === 401 || response.status === 403)) return { ended: true }
    if (attempt < REFRESH_ATTEMPTS - 1) await wait(response ? retryDelayMs(response, attempt) : 800 * (2 ** attempt))
  }
  return { unreachable: true }
}

function withLock(task) {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : null
  return locks?.request ? locks.request('brm-auth-refresh', task) : task()
}

// One renewal at a time in this tab, and one at a time across the tabs of this browser.
// Resolves to the payload ({access_token, expires_in, user}), or null when the session has ended.
// When the server cannot be reached the promise resolves to { unreachable: true } (still signed in).
export function refreshSession() {
  if (!refreshPromise) {
    const asked = Date.now()
    refreshPromise = withLock(async () => {
      // Another tab renewed while this one waited for the lock: use its token.
      if (lastShared.at >= asked && lastShared.data) return { data: lastShared.data }
      return postRefresh()
    })
      .then(result => {
        if (result.data) {
          adopt(result.data)
          announceToken(result.data)
          return result.data
        }
        if (result.ended) { accessToken = null; scheduleRenewal(0); return null }
        return { unreachable: true }
      })
      .finally(() => { refreshPromise = null })
  }
  return refreshPromise
}

// Timers of hidden tabs and sleeping laptops run late: renew at once when the tab is shown again
// and its token is about to expire (or has).
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && accessToken && tokenExpiresAt
      && Date.now() > tokenExpiresAt - RENEW_BEFORE_EXPIRY_MS) refreshSession()
  })
}

// ---- Throttle and retry ---------------------------------------------------------------------
// MAX_PARALLEL: requests in flight at once; the rest queue (a page opening no longer fires dozens
// of requests together). A 429 pauses every new request until the server's Retry-After has passed,
// then the refused request is sent again with exponential backoff + jitter (up to MAX_RETRIES).
// Identical GETs already in flight are shared instead of sent twice.
const MAX_PARALLEL = 6
const MAX_RETRIES = 4
const MAX_WAIT_MS = 20000
let active = 0
const queue = []
let pausedUntil = 0 // shared cool-down after a 429
const inFlightGets = new Map()

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new window.DOMException('Aborted', 'AbortError')); return }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    function onAbort() { clearTimeout(timer); reject(signal.reason ?? new window.DOMException('Aborted', 'AbortError')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function slot(signal) {
  if (active >= MAX_PARALLEL) await new Promise(resolve => queue.push(resolve))
  active += 1
  const pause = pausedUntil - Date.now()
  if (pause > 0) {
    try { await sleep(pause, signal) } catch (err) { release(); throw err }
  }
}

function release() {
  active -= 1
  const next = queue.shift()
  if (next) next()
}

export function retryDelayMs(response, attempt) {
  const header = response?.headers?.get('Retry-After')
  let ms = 0
  if (header) {
    const seconds = Number(header)
    ms = Number.isFinite(seconds) ? seconds * 1000 : Math.max(0, Date.parse(header) - Date.now()) || 0
  }
  const backoff = 500 * (2 ** attempt)
  return Math.min(MAX_WAIT_MS, Math.max(ms, backoff) + Math.random() * 300)
}

// GET (safe to repeat) retries on 429 and on 502/503/504; other methods only on 429, which the
// server returns before it does any work. options.onRetry(delayMs, attempt, status) lets a page
// show "retrying in …".
async function sendWithRetry(url, options, send) {
  const method = (options.method || 'GET').toUpperCase()
  for (let attempt = 0; ; attempt += 1) {
    await slot(options.signal)
    let response
    try {
      response = await send()
    } finally {
      release()
    }
    const retryable = response.status === 429 || (method === 'GET' && [502, 503, 504].includes(response.status))
    if (!retryable || attempt >= MAX_RETRIES) return response
    const delay = retryDelayMs(response, attempt)
    if (response.status === 429) pausedUntil = Math.max(pausedUntil, Date.now() + delay)
    options.onRetry?.(delay, attempt + 1, response.status)
    await sleep(delay, options.signal)
  }
}

// Same signature as fetch(url, options); returns the Response.
export async function apiFetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase()
  const shareable = method === 'GET' && !options.signal && !options.body
  const key = shareable ? `${url}|${accessToken || ''}` : ''
  if (key && inFlightGets.has(key)) return (await inFlightGets.get(key)).clone()

  const run = (async () => {
    // GET responses carry an ETag: let the browser revalidate (304) instead of bypassing its cache.
    const cache = method === 'GET' && options.cache === 'no-store' ? 'no-cache' : options.cache
    const { onRetry, ...fetchOptions } = options
    const send = () => {
      const headers = new Headers(fetchOptions.headers || {})
      if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
      return fetch(url, { ...fetchOptions, cache, headers, credentials: 'include' })
    }
    const sentWith = accessToken
    let response = await sendWithRetry(url, { ...options, onRetry }, send)
    if (response.status === 401 && !String(url).includes('/api/auth/login')) {
      // Renewed meanwhile (another request or tab): just send it again with the new token.
      if (accessToken && accessToken !== sentWith) return sendWithRetry(url, { ...options, onRetry }, send)
      const renewed = await refreshSession()
      if (renewed?.unreachable) {
        return new window.Response(JSON.stringify({ detail: 'The server cannot be reached right now. You are still signed in — try again in a moment.' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } })
      }
      if (renewed) response = await sendWithRetry(url, { ...options, onRetry }, send)
      else sessionEndedListeners.forEach(listener => listener('expired'))
    }
    return response
  })()

  if (!key) return run
  inFlightGets.set(key, run)
  try {
    return (await run).clone()
  } finally {
    inFlightGets.delete(key)
  }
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