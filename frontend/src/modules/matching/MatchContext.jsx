import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { useReport } from '../../app/ReportProvider'

// What the app is showing: the entries that did NOT match the bank statement ('mismatched', the
// default) or the pairs that did ('matched') — the flip button of the top bar switches it. Also the
// manual matches made in the Bank Statement ⇄ Mismatched review.
const MatchCtx = createContext(null)
const ENDPOINT = `${API_BASE}/api/bank-reconciliation/manual-matches`

// 'mismatched' (default), 'matched' or 'shortage' (excess / shortage: same reference, other amount)
const MODES = new Set(['mismatched', 'matched', 'shortage'])
function modeFromUrl() {
  try { const pairs = new URL(window.location.href).searchParams.get('pairs'); return MODES.has(pairs) ? pairs : 'mismatched' } catch { return 'mismatched' }
}

export function MatchProvider({ children }) {
  const { dataVersion } = useReport()
  const [mode, setModeState] = useState(modeFromUrl)
  const [manual, setManual] = useState([])
  const [manualError, setManualError] = useState('')
  const [lastAction, setLastAction] = useState(null) // { type: 'matched' | 'unmatched', match } for the Undo toast

  const setMode = useCallback(next => {
    setModeState(next)
    try {
      const url = new URL(window.location.href)
      if (next === 'matched' || next === 'shortage') url.searchParams.set('pairs', next); else url.searchParams.delete('pairs')
      window.history.replaceState(null, '', url)
    } catch { /* ignore */ }
  }, [])
  const flip = useCallback(() => setMode(mode === 'matched' ? 'mismatched' : 'matched'), [mode, setMode])

  useEffect(() => {
    let alive = true
    apiFetch(ENDPOINT, { cache: 'no-store' })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        if (alive) { setManual(data.matches || []); setManualError('') }
      })
      .catch(err => { if (alive) setManualError(err?.message || 'Could not load the manual matches.') })
    return () => { alive = false }
  }, [dataVersion])

  // Newly matched: matches made after the reviewer last opened that module show a dot on it.
  const [seenAt, setSeenAt] = useState(() => { try { return window.localStorage.getItem('brm-newmatch-seen') || '' } catch { return '' } })
  const unseenCount = useMemo(() => manual.filter(m => m.matched_at && (!seenAt || m.matched_at > seenAt)).length, [manual, seenAt])
  const markMatchesSeen = useCallback(() => {
    const now = new Date().toISOString()
    setSeenAt(now)
    try { window.localStorage.setItem('brm-newmatch-seen', now) } catch { /* private mode */ }
  }, [])

  const byBook = useMemo(() => new Map(manual.map(m => [m.book.key, m])), [manual])
  const bankKeys = useMemo(() => new Set(manual.map(m => `${m.bank.source}:${m.bank.id}`)), [manual])
  const byBank = useMemo(() => new Map(manual.map(m => [`${m.bank.source}:${m.bank.id}`, m])), [manual])

  // book: list item of the books side; line: bank line of the bank side.
  // journal: { date, party, ref, amount } — the corrected entry ("Create new entry"); the original is
  // kept, marked reversed.
  const createMatch = useCallback(async (book, line, note = '', journal = null) => {
    const response = await apiFetch(ENDPOINT, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({
        book_source: book.source, book_key: book.bookKey, book_date: book.reportDate || null,
        book_party: book.party || null, book_ref: book.reference || null, book_amount: book.amount || null,
        bank_source: line.source, bank_row_id: line.id, bank_date: line.reportDate || line.isoDate, note: note || null,
        ...(journal ? { journal } : {}),
      }),
    })
    const { rawText, data } = await parseResponse(response)
    if (!response.ok) throw new Error(describeError(data, rawText, response.status))
    setManual(prev => [data, ...prev.filter(m => m.book.key !== data.book.key)])
    setLastAction({ type: 'matched', match: data, at: Date.now() })
    return data
  }, [])

  const removeMatch = useCallback(async (uid, { silent = false } = {}) => {
    const response = await apiFetch(`${ENDPOINT}/${encodeURIComponent(uid)}`, { method: 'DELETE', cache: 'no-store' })
    const { rawText, data } = await parseResponse(response)
    if (!response.ok) throw new Error(describeError(data, rawText, response.status))
    const gone = manual.find(m => m.match_uid === uid)
    setManual(prev => prev.filter(m => m.match_uid !== uid))
    setLastAction(silent ? null : { type: 'unmatched', match: gone, at: Date.now() })
  }, [manual])

  const value = useMemo(() => ({
    mode, setMode, flip, manual, byBook, byBank, bankKeys, manualError, createMatch, removeMatch, lastAction, clearLastAction: () => setLastAction(null),
    seenAt, unseenCount, markMatchesSeen,
  }), [mode, setMode, flip, manual, byBook, byBank, bankKeys, manualError, createMatch, removeMatch, lastAction, seenAt, unseenCount, markMatchesSeen])
  return <MatchCtx.Provider value={value}>{children}</MatchCtx.Provider>
}

export function useMatch() {
  const ctx = useContext(MatchCtx)
  if (!ctx) throw new Error('useMatch must be used inside <MatchProvider>')
  return ctx
}

// For shared tables that may also render outside the provider.
export function useMatchOptional() {
  return useContext(MatchCtx)
}
