import { useCallback, useEffect, useState } from 'react'

// useState that survives leaving the page and coming back (and a reload of the tab): the value is
// kept in sessionStorage under `key`. Used for the choices made on the Mismatched page and the
// review desk (dates of each table, the tabs, the search, which table is on the left).
export function useSessionState(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      const saved = window.sessionStorage.getItem(key)
      if (saved !== null) return JSON.parse(saved)
    } catch { /* private mode / bad JSON: start fresh */ }
    return typeof initial === 'function' ? initial() : initial
  })
  useEffect(() => {
    try { window.sessionStorage.setItem(key, JSON.stringify(value)) } catch { /* storage full / private mode */ }
  }, [key, value])
  return [value, setValue]
}

// Dates chosen inside one table, kept until the page's own date (or range) changes.
// pageDays: the dates of the page (global calendar). Returns [days, setDays].
export function useTableDays(key, pageDays) {
  const pageKey = pageDays.join(',')
  const [state, setState] = useSessionState(key, () => ({ page: pageKey, days: pageDays }))
  useEffect(() => {
    if (state.page !== pageKey) setState({ page: pageKey, days: pageDays })
  }, [pageKey]) // reset only when the page's dates change
  const days = state.page === pageKey && Array.isArray(state.days) && state.days.length ? state.days : pageDays
  const setDays = useCallback(next => setState(prev => {
    const current = prev.page === pageKey && Array.isArray(prev.days) && prev.days.length ? prev.days : pageDays
    const value = typeof next === 'function' ? next(current) : next
    return { page: pageKey, days: value && value.length ? value : pageDays }
  }), [pageKey]) // pageDays follows pageKey
  return [days, setDays]
}
