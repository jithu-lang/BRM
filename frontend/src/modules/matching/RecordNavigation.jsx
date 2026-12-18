import React, { createContext, useContext, useEffect, useRef, useState } from 'react'

const Navigation = createContext(null)
const Pane = createContext(null)

export function RecordNavigation({ moduleKey, children }) {
  const [selection, select] = useState(null)
  return <Navigation.Provider value={{ moduleKey, selection, select }}>{children}</Navigation.Provider>
}

export function RecordPane({ side, children }) {
  return <Pane.Provider value={side}>{children}</Pane.Provider>
}

export function useRecordNavigation() {
  const navigation = useContext(Navigation)
  const side = useContext(Pane)
  if (!navigation || !side) return null
  return { ...navigation, side, target: navigation.selection?.side !== side ? navigation.selection : null }
}

export function moduleRecordKey(moduleKey, row) {
  if (row._cig?.register_row_id != null) return `receipt:${row._cig.register_row_id}`
  const account = row.source_role?.match(/^(tmb|hdfc)_receipt$/)?.[1]
  if (account && (row.row_id ?? row.id) != null) return `${account}:${row.row_id ?? row.id}`
  if (['collection', 'partial', 'excess'].includes(moduleKey) && row.id != null) return `collection:${row.id}`
  return null
}

export function useRecordJump(container, target, available) {
  const lastRow = useRef(null)
  useEffect(() => {
    if (!target || !available || !container.current) return
    const pane = container.current
    const row = pane.querySelector(`[data-compare-record="${window.CSS.escape(target.key)}"]`)
    if (!row || (lastRow.current?.target === target && lastRow.current.row === row)) return
    lastRow.current = { target, row }
    const header = pane.querySelector('thead, .entry-head')?.getBoundingClientRect().height || 0
    const bounds = row.getBoundingClientRect()
    const offset = header + Math.max(0, (pane.clientHeight - header - bounds.height) / 2)
    const top = pane.scrollTop + bounds.top - pane.getBoundingClientRect().top - offset
    pane.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }, [container, target, available])
}

const moduleSources = {
  collection: ['collection'],
  receipt: ['receipt', 'tmb', 'hdfc'],
  tally: ['tally'],
  partial: ['collection'],
  excess: ['collection'],
}

export function comparisonRowProps(navigation, key, date) {
  if (!navigation || !key) return {}
  const source = key.split(':')[0]
  if (navigation.moduleKey !== 'carry' && !moduleSources[navigation.moduleKey]?.includes(source)) return {}
  const { select, side, selection } = navigation
  const open = () => select({ key, date, side })
  const isAction = target => target.closest('button, a, input, select, textarea, [contenteditable]')
  return {
    'data-compare-record': key,
    'data-compare-selected': selection?.key === key ? 'true' : undefined,
    tabIndex: 0,
    onClick: event => { if (!isAction(event.target)) open() },
    onKeyDown: event => {
      if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return
      event.preventDefault()
      open()
    },
  }
}
