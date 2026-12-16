import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useReport } from '../../app/ReportProvider'

// Shared state of the compare view (Bank Statement ⇄ Mismatched): the bank statement indexed by
// amount, the open book entries the right box shows, and the amount the user is "tracing" — picked
// on either side, the other side narrows to the rows with the same amount (the likely pair).
const CompareCtx = createContext(null)

export const useCompare = () => useContext(CompareCtx)

// Amounts come as "1,000.00", "₹1,000.00", "1000" or numbers: one key per paisa value.
export const amountKey = value => {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/[^0-9.-]/g, ''))
  return Number.isFinite(n) && n !== 0 ? Math.round(Math.abs(n) * 100) : null
}

// The bank row's own amount: its credit, else its debit (from the Credit / Debit columns).
export function useBankAmount() {
  const { bankColumns = [] } = useReport()
  return useMemo(() => {
    const credit = bankColumns.find(c => c.key === 'bank-credit')
    const debit = bankColumns.find(c => c.key === 'bank-debit')
    return row => amountKey(credit?.text(row)) ?? amountKey(debit?.text(row))
  }, [bankColumns])
}

export function CompareProvider({ active, children }) {
  const { bankRows = [] } = useReport()
  const bankAmount = useBankAmount()
  const [trace, setTrace] = useState(null) // { amount: key, from: 'bank' | 'books', label, id }
  const [bookItems, setBookItems] = useState([])
  const [pairsOnly, setPairsOnly] = useState(false) // both sides: only amounts found on the other side

  useEffect(() => { if (!active) { setTrace(null); setPairsOnly(false) } }, [active])

  // Unlinked bank rows per amount: what an open book entry could still be paired with.
  const bank = useMemo(() => {
    const open = new Map()
    let openCount = 0
    let openTotal = 0
    let linked = 0
    for (const row of bankRows) {
      if (row.match_status === 'Matched') { linked += 1; continue }
      const key = bankAmount(row)
      openCount += 1
      if (key == null) continue
      openTotal += key
      open.set(key, (open.get(key) || 0) + 1)
    }
    return { open, openCount, openTotal: openTotal / 100, linked, total: bankRows.length }
  }, [bankRows, bankAmount])

  // Open book entries per amount (for the bank side's "in books" hint).
  const books = useMemo(() => {
    const byAmount = new Map()
    for (const item of bookItems) {
      const key = amountKey(item.amount)
      if (key != null) byAmount.set(key, (byAmount.get(key) || 0) + 1)
    }
    return byAmount
  }, [bookItems])

  const pairs = useMemo(() => {
    let items = 0
    let amount = 0
    for (const item of bookItems) {
      const key = amountKey(item.amount)
      if (key != null && bank.open.has(key)) { items += 1; amount += key }
    }
    return { items, amount: amount / 100 }
  }, [bookItems, bank])

  const toggleTrace = useCallback(next => {
    setTrace(prev => (prev && next && prev.id === next.id ? null : next))
  }, [])

  const value = useMemo(() => ({
    active, trace, setTrace, toggleTrace, bank, books, pairs, bookItems, setBookItems, bankAmount, pairsOnly, setPairsOnly,
  }), [active, trace, toggleTrace, bank, books, pairs, bookItems, bankAmount, pairsOnly])

  return <CompareCtx.Provider value={active ? value : null}>{children}</CompareCtx.Provider>
}
