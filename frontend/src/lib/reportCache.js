import { API_BASE, apiFetch } from '../api/client'

// Saved report of each date, fetched once per data version and shared by every view (the page's
// date range, the review desk, Books). A long range re-opened, or the same dates viewed in two
// tables, costs no new requests.
const cache = new Map()
export function readReport(day, version) {
  const key = `${day}|${version}`
  if (!cache.has(key)) {
    if (cache.size > 400) cache.clear()
    cache.set(key, apiFetch(`${API_BASE}/api/bank-reconciliation/state?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => data?.report || null)
      .catch(() => { cache.delete(key); return null }))
  }
  return cache.get(key)
}

// Many dates at a time, a few requests in flight (a 150-day range does not open 150 connections).
export async function readReports(days, version, parallel = 6) {
  const out = new Array(days.length)
  let next = 0
  const worker = async () => {
    while (next < days.length) {
      const i = next++
      out[i] = { day: days[i], report: await readReport(days[i], version) }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, days.length) }, worker))
  return out
}
