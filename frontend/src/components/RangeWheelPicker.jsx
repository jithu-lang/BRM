import React, { useEffect, useMemo, useRef, useState } from 'react'
import { formatDay, todayIso } from '../lib/dates'

// Date / range picker of every date control: a light card with the month in large type and every
// day of that month in one row, its weekday above it (as the month strip), in the theme of the
// tables (light greens). ‹ › or the month / year menus (or the mouse wheel on the days) change month.
//
// Choosing (as in World Time Buddy): press on a day and drag to the other end of the range, or
// click one day and then the other end; Shift + click extends. "Last month" applies the whole of
// last month at once. Apply applies the choice.
//
// current  the day to start on;  applied  the dates applied now;  saved  [{ date }] with report files
// onApply(start, end)  start <= end;  onCancel()
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WD = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const utc = day => Date.parse(`${day}T00:00:00Z`)
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000)
const pad = n => String(n).padStart(2, '0')
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

export default function RangeWheelPicker({ current, applied = [], saved = [], onApply, onCancel }) {
  const firstApplied = applied[0] || current
  const lastApplied = applied[applied.length - 1] || current
  const [view, setView] = useState(lastApplied.slice(0, 7)) // 'YYYY-MM' shown
  const [start, setStart] = useState(firstApplied)
  const [end, setEnd] = useState(lastApplied)
  const [dragFrom, setDragFrom] = useState(null)
  const [nextIsEnd, setNextIsEnd] = useState(false) // after a click (no drag): the next click sets the other end
  const grid = useRef(null)
  const wheelAcc = useRef(0)
  const savedSet = useMemo(() => new Set(saved.map(d => d.date)), [saved])
  const today = todayIso()

  const lo = start <= end ? start : end
  const hi = start <= end ? end : start
  const length = daysBetween(lo, hi) + 1
  const savedIn = saved.filter(d => d.date >= lo && d.date <= hi).length

  const [vYear, vMonth] = view.split('-').map(Number) // vMonth 1..12
  const shiftView = delta => {
    const d = new Date(vYear, vMonth - 1 + delta, 1)
    setView(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`)
  }
  const days = useMemo(() => {
    const count = new Date(vYear, vMonth, 0).getDate()
    return Array.from({ length: count }, (_, i) => `${view}-${pad(i + 1)}`)
  }, [view, vYear, vMonth])
  const years = []
  for (let y = vYear - 5; y <= vYear + 2; y += 1) years.push(y)

  // Mouse wheel on the days: the next / previous month.
  useEffect(() => {
    const el = grid.current
    if (!el) return undefined
    const onWheel = e => {
      e.preventDefault()
      wheelAcc.current += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (Math.abs(wheelAcc.current) >= 120) {
        const step = wheelAcc.current > 0 ? 1 : -1
        wheelAcc.current = 0
        setView(v => { const [y, m] = v.split('-').map(Number); const d = new Date(y, m - 1 + step, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}` })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const endRef = useRef(end)
  endRef.current = end
  useEffect(() => {
    if (!dragFrom) return undefined
    const up = () => { setNextIsEnd(endRef.current === dragFrom); setDragFrom(null) }
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [dragFrom])

  const pressDay = (e, day) => {
    e.preventDefault()
    if (e.shiftKey) { setEnd(day); setNextIsEnd(false); return }
    if (nextIsEnd && start === end && day !== start) { setEnd(day); setNextIsEnd(false); return }
    setStart(day); setEnd(day); setDragFrom(day); setNextIsEnd(false)
  }
  const enterDay = day => { if (dragFrom) setEnd(day) }

  const lastMonth = () => {
    const d = new Date(`${today}T00:00:00`)
    const first = iso(new Date(d.getFullYear(), d.getMonth() - 1, 1))
    const last = iso(new Date(d.getFullYear(), d.getMonth(), 0))
    setStart(first); setEnd(last); setView(first.slice(0, 7))
    onApply(first, last)
  }

  // Heading: the month shown, with the chosen day(s) when they fall in it, otherwise its year.
  const inView = d => d.slice(0, 7) === view
  const dayPart = d => (inView(d) ? String(Number(d.slice(8, 10))) : `${MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3)} ${Number(d.slice(8, 10))}`)
  const big = !(inView(lo) || inView(hi)) ? String(vYear) : length === 1 ? dayPart(lo) : `${dayPart(lo)}–${dayPart(hi)}`

  return (
    <div className="rw-card rw-flat" onKeyDown={e => {
      if (e.key === 'PageUp') { e.preventDefault(); shiftView(-1) }
      if (e.key === 'PageDown') { e.preventDefault(); shiftView(1) }
      if (e.key === 'Enter') { e.preventDefault(); onApply(lo, hi) }
    }}>
      <div className="rw-top">
        <div className="rw-modes">
          <span className="active" aria-hidden="true">Monthly</span>
          <button type="button" className="rw-quick" onClick={lastMonth}>Last month</button>
        </div>
        <div className="rw-heading">
          <button type="button" className="rw-jump" aria-label="Previous month" onClick={() => shiftView(-1)}>‹</button>
          <h3 aria-live="polite"><span>{MONTHS[vMonth - 1]}</span> <b>{big}</b></h3>
          <button type="button" className="rw-jump" aria-label="Next month" onClick={() => shiftView(1)}>›</button>
        </div>
        <div className="rw-menus">
          <select value={vMonth} aria-label="Month" onChange={e => setView(`${vYear}-${pad(Number(e.target.value))}`)}>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
          <select value={vYear} aria-label="Year" onChange={e => setView(`${e.target.value}-${pad(vMonth)}`)}>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          <button type="button" className="rw-today" data-tip="Go to today" aria-label="Go to today" onClick={() => { setView(today.slice(0, 7)); setStart(today); setEnd(today); setNextIsEnd(false) }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M4 10h16M9 3v4M15 3v4" /><circle cx="12" cy="15" r="1.6" /></svg>
          </button>
        </div>
      </div>

      <div className="rw-month-row" ref={grid} role="listbox" aria-multiselectable="true" tabIndex={0}
        aria-label="Days of the month: press and drag across days to choose a range, or click two days"
        style={{ '--days': days.length }}>
        {WD.map(day => <span key={day} className="rw-weekday" aria-hidden="true">{day}</span>)}
        {Array.from({ length: new Date(vYear, vMonth - 1, 1).getDay() }, (_, i) => <span key={`blank-${i}`} className="rw-blank" aria-hidden="true" />)}
        {days.map(day => {
          const wd = new Date(`${day}T00:00:00`).getDay()
          const inRange = day >= lo && day <= hi
          const classes = ['rw-cell', inRange && 'in', day === lo && 'lo', day === hi && 'hi', day === today && 'today', savedSet.has(day) && 'saved', wd === 0 && 'sun']
          return (
            <button key={day} type="button" role="option" aria-selected={inRange} tabIndex={-1} data-day={day}
              className={classes.filter(Boolean).join(' ')}
              title={`${formatDay(day, false)}${savedSet.has(day) ? ' · report files saved' : ''}`}
              onPointerDown={e => pressDay(e, day)} onPointerEnter={() => enterDay(day)}>
              <b>{Number(day.slice(8, 10))}</b>
            </button>
          )
        })}
      </div>

      <div className="rw-foot">
        <span className="rw-summary">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
          Selected {length > 1 ? 'range' : 'date'} <b>{length > 1 ? `${formatDay(lo, false)} – ${formatDay(hi, false)}` : formatDay(lo, false)}</b> ({length} {length === 1 ? 'day' : 'days'})
          <small>{savedIn ? ` · ${savedIn} with files` : ' · no files saved'}</small>
        </span>
        <span className="rw-actions">
          <button type="button" className="rw-cancel" onClick={() => { setStart(firstApplied); setEnd(lastApplied); setView(lastApplied.slice(0, 7)); setNextIsEnd(false) }}>Reset</button>
          {onCancel && <button type="button" className="rw-cancel" onClick={onCancel}>Cancel</button>}
          <button type="button" className="rw-apply" onClick={() => onApply(lo, hi)}><span aria-hidden="true">✓</span> Apply {length > 1 ? 'range' : 'date'}</button>
        </span>
      </div>
    </div>
  )
}
