import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useReport } from '../app/ReportProvider'
import { NAV } from '../app/constants'
import { formatDay, shiftDay, todayIso, validIso } from '../lib/dates'

import Icon from './Icons'
import ReportDateStrip from './ReportDateStrip'

// Opens the page search (the top bar's search button; Ctrl+F does the same).
export function openFind() { window.dispatchEvent(new window.CustomEvent('brm-open-find')) }

// The filtering card under the page title, shared by every module:
//   Location     scopes the entries of every module (and the upload tracker)
//   Report date  the date being viewed (‹ › Today, saved dates)
//   Date range   several report dates viewed together (a From–To range or individually picked dates)
// Search (top bar button or Ctrl+F) opens the find bar under this card.
// minimal: no filtering card, only the find bar (opened by the top bar's search button or Ctrl+F).
export default function GlobalBar({ showDates = true, dateControl = null, minimal = false }) {
  const { locations, selectedLocation, setSelectedLocation } = useReport()
  const [findOpen, setFindOpen] = useState(false)

  useEffect(() => {
    const open = () => {
      setFindOpen(true)
      window.setTimeout(() => document.querySelector('.find-bar input')?.select(), 0)
    }
    const onKey = e => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); open() }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('brm-open-find', open)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('brm-open-find', open) }
  }, [])

  if (minimal) return findOpen ? <FindBar onClose={() => setFindOpen(false)} /> : null
  return (
    <>
      <section className="filter-card global-bar" aria-label="Filtering">
        <h2 className="filter-title">Transaction Filtering</h2>
        <div className="filter-fields">
          <label className={`filter-field global-location ${selectedLocation ? 'active' : ''}`}>
            <span className="filter-label">Location</span>
            <span className="pill-select">
              <Icon name="pin" size={17} />
              <select value={selectedLocation} onChange={e => setSelectedLocation(e.target.value)} aria-label="Location for every module">
                <option value="">All Locations</option>
                {locations.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
              <Icon name="chevron" size={16} className="pill-caret" />
            </span>
          </label>
          {dateControl && <div className="filter-field"><span className="filter-label">Report date</span>{dateControl}</div>}
          {showDates && <div className="filter-field"><span className="filter-label">Date range</span><DateRangeButton /></div>}
          <div className="filter-field filter-search">
            <span className="filter-label">Search</span>
            <button type="button" className={`global-search-btn ${findOpen ? 'active' : ''}`} onClick={() => setFindOpen(open => !open)} aria-expanded={findOpen} title="Search this page (Ctrl+F)">
              <Icon name="search" size={17} /> Find on page <kbd>Ctrl+F</kbd>
            </button>
          </div>
        </div>
      </section>
      {findOpen && <FindBar onClose={() => setFindOpen(false)} />}
    </>
  )
}

// ---- Date range -----------------------------------------------------------------------------
// calendarStrip: the popover is a month strip of days (tap or drag a range, month menus) instead of
// the From–To / Pick dates panel.
export function DateRangeButton({ singlePill = false, calendarStrip = false, splitToday = false, datesValue, onDatesChange, loading: controlLoading }) {
  const report = useReport()
  const { dates } = report
  const controlled = Array.isArray(datesValue) && typeof onDatesChange === 'function'
  const rangeDates = controlled ? datesValue : report.rangeDates
  const setRangeDates = controlled ? onDatesChange : report.setRangeDates
  const rangeActive = rangeDates.length > 1
  const reportDate = controlled ? (rangeDates[rangeDates.length - 1] || report.reportDate) : report.reportDate
  const changeDate = controlled ? day => onDatesChange([day]) : report.changeDate
  const rangeLoading = controlled ? Boolean(controlLoading) : report.rangeLoading
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState('range')
  const [from, setFrom] = useState(() => shiftDay(reportDate, -6))
  const [to, setTo] = useState(reportDate)
  const [picked, setPicked] = useState(() => new Set(rangeDates))
  const [note, setNote] = useState('')
  const boxRef = useRef(null)
  const saved = useMemo(() => [...dates].sort((a, b) => a.date.localeCompare(b.date)), [dates])

  useEffect(() => {
    if (!open) return undefined
    setPicked(new Set(rangeDates.length ? rangeDates : [reportDate]))
    setFrom(rangeDates.length > 1 ? rangeDates[0] : shiftDay(reportDate, -6))
    setTo(reportDate)
    const onDown = e => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false) }
    const onKey = e => {
      if (e.key !== 'Escape') return
      setOpen(false)
      if (calendarStrip) boxRef.current?.querySelector('.table-date-current')?.focus()
    }
    window.addEventListener('mousedown', onDown); window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open, rangeDates, reportDate, calendarStrip])

  function apply(list) {
    const days = [...new Set(list)].filter(validIso).sort()
    if (!days.length) { setNote('No saved report dates in that selection.'); return }
    setNote('')
    setOpen(false)
    if (controlled) { setRangeDates(days); return }
    if (days.length === 1) { setRangeDates([]); changeDate(days[0]); return }
    setRangeDates(days)
  }
  const inRange = (start, end) => saved.filter(d => d.date >= start && d.date <= end).map(d => d.date)
  const quick = (label, start, end) => <button type="button" className="chip" onClick={() => { setFrom(start); setTo(end); apply(inRange(start, end)) }}>{label}</button>
  const today = todayIso()
  const monthStart = `${today.slice(0, 7)}-01`
  const lastMonthEnd = shiftDay(monthStart, -1)
  const lastMonthStart = `${lastMonthEnd.slice(0, 7)}-01`

  const label = rangeActive
    ? shortRange(rangeDates[0], rangeDates[rangeDates.length - 1])
    : 'Date range'
  return (
    <div className={`range-wrap${calendarStrip ? ' range-wrap-strip' : ''}`} ref={boxRef}>
      {singlePill ? (
        <div className={`table-date-pill${splitToday ? ' split-today' : ''}`} role="group" aria-label="Filter by date">
          {/* splitToday: the ‹ date › part in its own pill, Today beside it (Compare) */}
          <span className="table-date-main">
            <button type="button" className="table-date-step" aria-label="Previous date" onClick={() => changeDate(shiftDay(reportDate, -1))}>‹</button>
            <button type="button" className={`table-date-current ${rangeActive ? 'active' : ''}`} onClick={() => setOpen(o => !o)} aria-haspopup="dialog" aria-expanded={open}>
              <Icon name="calendar" size={15} /> {rangeLoading ? 'Loading dates…' : rangeActive ? label : formatDay(reportDate, false)}
            </button>
            <button type="button" className="table-date-step" aria-label="Next date" onClick={() => changeDate(shiftDay(reportDate, 1))}>›</button>
          </span>
          <button type="button" className="table-date-today" disabled={reportDate === todayIso() && !rangeActive} onClick={() => changeDate(todayIso())}>Today</button>
        </div>
      ) : (
        <button type="button" className={`global-range-btn ${rangeActive ? 'active' : ''}`} onClick={() => setOpen(o => !o)} aria-expanded={open}>
          <Icon name="calendar" size={17} /> {rangeLoading ? 'Loading dates…' : label} <Icon name="chevron" size={16} className="pill-caret" />
        </button>
      )}
      {rangeActive && !singlePill && <button type="button" className="range-clear" onClick={() => setRangeDates([])} title="Back to the single report date">✕ Single date</button>}
      {open && calendarStrip && (
        <div className="range-popover report-range-popover" role="dialog" aria-label="Choose report date range">
          <ReportDateStrip current={reportDate} applied={rangeDates} saved={saved} onApply={apply} />
        </div>
      )}
      {open && !calendarStrip && (
        <div className="range-popover" role="dialog" aria-label="Choose report dates">
          <div className="range-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'range'} className={tab === 'range' ? 'active' : ''} onClick={() => setTab('range')}>From – To</button>
            <button type="button" role="tab" aria-selected={tab === 'pick'} className={tab === 'pick' ? 'active' : ''} onClick={() => setTab('pick')}>Pick dates</button>
          </div>
          {tab === 'range' ? (
            <>
              <div className="range-fields">
                <label>From<input type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} /></label>
                <label>To<input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} /></label>
              </div>
              <div className="range-quick">
                {quick('Last 7 days', shiftDay(today, -6), today)}
                {quick('This month', monthStart, today)}
                {quick('Last month', lastMonthStart, lastMonthEnd)}
              </div>
              <p className="range-help">{validIso(from) && validIso(to) && from <= to ? `${inRange(from, to).length} saved report ${inRange(from, to).length === 1 ? 'date' : 'dates'} in this range.` : 'Choose a valid range.'}</p>
              <div className="range-actions">
                <button type="button" className="primary" disabled={!(validIso(from) && validIso(to) && from <= to)} onClick={() => apply(inRange(from, to))}>Show these dates</button>
              </div>
            </>
          ) : (
            <>
              <div className="range-pick-head">
                <button type="button" className="link-btn" onClick={() => setPicked(new Set(saved.map(d => d.date)))}>All</button>
                <button type="button" className="link-btn" onClick={() => setPicked(new Set())}>None</button>
                <span>{picked.size} selected</span>
              </div>
              <ul className="range-pick-list">
                {[...saved].reverse().map(d => (
                  <li key={d.date}>
                    <label>
                      <input type="checkbox" checked={picked.has(d.date)} onChange={() => setPicked(prev => {
                        const next = new Set(prev); if (next.has(d.date)) next.delete(d.date); else next.add(d.date); return next
                      })} />
                      <span>{formatDay(d.date, false)}</span>
                      <small>{d.uploads} file{d.uploads === 1 ? '' : 's'}{d.has_report ? ' · report' : ''}</small>
                    </label>
                  </li>
                ))}
                {!saved.length && <li className="range-help">No saved dates yet.</li>}
              </ul>
              <div className="range-actions">
                <button type="button" className="primary" disabled={!picked.size} onClick={() => apply([...picked])}>Show {picked.size || ''} {picked.size === 1 ? 'date' : 'dates'}</button>
              </div>
            </>
          )}
          {note && <p className="range-note">{note}</p>}
        </div>
      )}
    </div>
  )
}

// ---- Find on page (Ctrl+F) --------------------------------------------------------------------
// "01 Apr – 30 Nov 2026": the year once when both ends share it.
function shortRange(first, last) {
  if (!validIso(first) || !validIso(last)) return 'Date range'
  if (first === last) return formatDay(first, false)
  const end = formatDay(last, false)
  const start = first.slice(0, 4) === last.slice(0, 4) ? formatDay(first, false).replace(/\s*\d{4}$/, '') : formatDay(first, false)
  return `${start} – ${end}`
}

const HIGHLIGHTS = typeof window !== 'undefined' && window.CSS && 'highlights' in window.CSS && typeof window.Highlight === 'function'

function clearHighlights() {
  if (!HIGHLIGHTS) return
  window.CSS.highlights.delete('brm-find')
  window.CSS.highlights.delete('brm-find-current')
}

function findRanges(root, query) {
  const needle = query.toLowerCase()
  const ranges = []
  const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent || parent.closest('.find-bar, script, style, option, select, textarea')) return window.NodeFilter.FILTER_REJECT
      if (!node.nodeValue || !node.nodeValue.toLowerCase().includes(needle)) return window.NodeFilter.FILTER_SKIP
      const style = window.getComputedStyle(parent)
      if (style.display === 'none' || style.visibility === 'hidden') return window.NodeFilter.FILTER_REJECT
      return window.NodeFilter.FILTER_ACCEPT
    },
  })
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.toLowerCase()
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      const range = document.createRange()
      range.setStart(node, at); range.setEnd(node, at + needle.length)
      ranges.push(range)
    }
  }
  return ranges
}

function FindBar({ onClose }) {
  const report = useReport()
  const [query, setQuery] = useState('')
  const [count, setCount] = useState(0)
  const [index, setIndex] = useState(0)
  const ranges = useRef([])
  const inputRef = useRef(null)

  const paint = useCallback(current => {
    if (!HIGHLIGHTS) return
    const all = ranges.current
    window.CSS.highlights.set('brm-find', new window.Highlight(...all))
    if (all[current]) window.CSS.highlights.set('brm-find-current', new window.Highlight(all[current]))
    else window.CSS.highlights.delete('brm-find-current')
  }, [])

  const goTo = useCallback(next => {
    const all = ranges.current
    if (!all.length) return
    const i = ((next % all.length) + all.length) % all.length
    setIndex(i)
    paint(i)
    const element = all[i].startContainer.parentElement
    element?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
  }, [paint])

  const run = useCallback((keepPlace = false) => {
    const root = document.querySelector('main.page') || document.body
    ranges.current = query.trim() ? findRanges(root, query.trim()) : []
    setCount(ranges.current.length)
    const i = keepPlace ? Math.min(index, Math.max(0, ranges.current.length - 1)) : 0
    setIndex(i)
    if (!ranges.current.length) { clearHighlights(); return }
    paint(i)
    if (!keepPlace) goTo(i)
  }, [query, index, paint, goTo])

  // Search as you type (short pause), and again when the page content changes.
  useEffect(() => {
    const timer = window.setTimeout(() => run(false), 140)
    return () => window.clearTimeout(timer)
  }, [query]) // on query change only: `run` changes with the current match too
  useEffect(() => {
    const root = document.querySelector('main.page')
    if (!root || !window.MutationObserver) return undefined
    let timer = 0
    const observer = new window.MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(() => run(true), 300) })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); window.clearTimeout(timer) }
  }, [run])
  useEffect(() => { inputRef.current?.focus(); return clearHighlights }, [])

  // Matches in the other modules (entries of the selected date / dates and location).
  const elsewhere = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q.length < 2) return []
    const has = list => (list || []).filter(item => JSON.stringify(item).toLowerCase().includes(q)).length
    const counts = {
      collection: has(report.rows), receipt: has(report.cigEntries), bank: has(report.bankRows),
      partial: has(report.partialRows), excess: has(report.excessRows),
    }
    return Object.entries(counts).filter(([key, n]) => n > 0 && key !== report.view)
      .map(([key, n]) => ({ key, n, label: NAV.find(item => item.key === key)?.label || key }))
  }, [query, report.rows, report.cigEntries, report.bankRows, report.partialRows, report.excessRows, report.view])

  function close() { clearHighlights(); onClose() }

  return (
    <div className="find-bar" role="search">
      <span className="find-icon" aria-hidden="true"><Icon name="search" size={18} /></span>
      <input ref={inputRef} value={query} placeholder="Find on this page…" aria-label="Find on this page"
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); goTo(index + (e.shiftKey ? -1 : 1)) }
          if (e.key === 'Escape') { e.preventDefault(); close() }
        }} />
      <span className="find-count" aria-live="polite">{query.trim() ? (count ? `${index + 1} of ${count}` : 'No matches') : ''}</span>
      <button type="button" className="find-step" onClick={() => goTo(index - 1)} disabled={!count} aria-label="Previous match (Shift+Enter)">↑</button>
      <button type="button" className="find-step" onClick={() => goTo(index + 1)} disabled={!count} aria-label="Next match (Enter)">↓</button>
      {elsewhere.length > 0 && (
        <span className="find-elsewhere">Also in:{' '}
          {elsewhere.map(item => (
            <button key={item.key} type="button" className="chip" onClick={() => report.setView(item.key)}>{item.label} · {item.n}</button>
          ))}
        </span>
      )}
      {!HIGHLIGHTS && count > 0 && <span className="find-note">Your browser cannot highlight matches; ↑ ↓ scroll to them.</span>}
      <button type="button" className="find-close" onClick={close} aria-label="Close search (Esc)">×</button>
    </div>
  )
}
