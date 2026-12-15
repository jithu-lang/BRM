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
      const refresh = async () => {
        for (let attempt = 0; ; attempt += 1) {
          let response
          try {
            response = await fetch(`${API_BASE}/api/auth/refresh`, {
              method: 'POST', credentials: 'include', cache: 'no-store',
            })
          } catch (error) {
            if (attempt >= 3) throw error
            await sleep(500 * (2 ** attempt))
            continue
          }

          if (response.ok) {
            const data = await response.json()
            accessToken = data.access_token
            return data
          }

          // A missing/expired refresh cookie is a real sign-out. A 429 or server/network
          // failure is temporary and must not clear the user's session.
          if (response.status === 401) {
            accessToken = null
            return null
          }
          if (response.status !== 429 && response.status < 500) {
            throw new Error(`Session refresh failed (HTTP ${response.status})`)
          }
          if (attempt >= 3) throw new Error(`Session refresh temporarily unavailable (HTTP ${response.status})`)
          await sleep(retryDelayMs(response, attempt))
        }
      }

      // Refresh cookies are shared between tabs. Serialize rotation where supported so tabs
      // don't invalidate one another with simultaneous refresh requests.
      if (typeof navigator !== 'undefined' && navigator.locks?.request) {
        return navigator.locks.request('brm-auth-refresh', refresh)
      }
      return refresh()
    })().finally(() => { refreshPromise = null })
  }
  return refreshPromise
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
    let response = await sendWithRetry(url, { ...options, onRetry }, send)
    if (response.status === 401 && !String(url).includes('/api/auth/login')) {
      let renewed
      try { renewed = await refreshSession() }
      catch { return response } // transient refresh failure; leave the signed-in state intact
      if (renewed) response = await sendWithRetry(url, { ...options, onRetry }, send)
      else sessionEndedListeners.forEach(listener => listener())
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
