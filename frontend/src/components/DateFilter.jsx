import React, { useEffect, useMemo, useRef, useState } from 'react'
import { formatDay, shiftDay, todayIso, validIso } from '../lib/dates'
import MonthDropdown from './MonthDropdown'

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const monthLabel = date => new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(date)
const dateIso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const monthStart = iso => {
  const [year, month] = iso.split('-').map(Number)
  return new Date(year, month - 1, 1)
}

// compact: only ‹ date › Today (the simple page header); the full control also lists the saved dates.
export default function DateFilter({ date, onChange, dates = [], compact = false }) {
  const today = todayIso()
  const [open, setOpen] = useState(false)
  const [shownMonth, setShownMonth] = useState(() => monthStart(date))
  const pickerRef = useRef(null)
  const wheelTimerRef = useRef(null)

  useEffect(() => {
    if (!open) setShownMonth(monthStart(date))
  }, [date, open])

  useEffect(() => {
    return () => window.clearTimeout(wheelTimerRef.current)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const closeOnOutside = event => {
      if (!pickerRef.current?.contains(event.target)) setOpen(false)
    }
    const closeOnEscape = event => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const calendarDays = useMemo(() => {
    const first = new Date(shownMonth.getFullYear(), shownMonth.getMonth(), 1)
    const start = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay())
    return Array.from({ length: 42 }, (_, index) => {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
      return { date: dateIso(day), day: day.getDate(), inMonth: day.getMonth() === shownMonth.getMonth() }
    })
  }, [shownMonth])

  const moveMonth = amount => setShownMonth(current => new Date(current.getFullYear(), current.getMonth() + amount, 1))
  const selectDay = value => {
    if (validIso(value)) onChange(value)
    setOpen(false)
  }

  return (
    <div className="date-filter" role="group" aria-label="Filter by date">
      <span className="date-filter-label">Report date</span>
      <div className="date-controls">
        <button type="button" className="date-step" aria-label="Previous day" onClick={() => onChange(shiftDay(date, -1))}>‹</button>
        <button type="button" className="date-field date-field-button" aria-haspopup="dialog" aria-expanded={open}
          aria-label={`Report date: ${formatDay(date, false)}. Open calendar`} onClick={() => setOpen(value => !value)}>
          <span>{formatDay(date, false)}</span><span className="date-calendar-icon" aria-hidden="true">▦</span>
        </button>
        <button type="button" className="date-step" aria-label="Next day" onClick={() => onChange(shiftDay(date, 1))}>›</button>
        <button type="button" className="date-today" disabled={date === today} onClick={() => onChange(today)}>Today</button>
        {open && <div className="date-calendar" role="dialog" aria-label="Choose report date" ref={pickerRef}
          onWheel={event => {
            event.preventDefault()
            if (!event.deltaY) return
            const direction = event.deltaY > 0 ? 1 : -1
            window.clearTimeout(wheelTimerRef.current)
            wheelTimerRef.current = window.setTimeout(() => moveMonth(direction), 180)
          }}>
          <div className="date-calendar-head">
            <div>
              <MonthDropdown month={shownMonth.getMonth() + 1}
                onChange={month => setShownMonth(current => new Date(current.getFullYear(), month - 1, 1))} />
              <strong>{shownMonth.getFullYear()}</strong>
            </div>
            <div>
              <button type="button" aria-label="Previous month" onClick={() => moveMonth(-1)}>‹</button>
              <button type="button" aria-label="Next month" onClick={() => moveMonth(1)}>›</button>
            </div>
          </div>
          <div className="date-calendar-grid" role="grid" aria-label={monthLabel(shownMonth)}>
            {WEEKDAYS.map(day => <span className="date-calendar-weekday" role="columnheader" key={day}>{day}</span>)}
            {calendarDays.map(day => (
              <button type="button" role="gridcell" key={day.date}
                className={`date-calendar-day${day.inMonth ? '' : ' outside'}${new Date(`${day.date}T00:00:00`).getDay() === 0 ? ' sunday' : ''}${day.date === date ? ' selected' : ''}${day.date === today ? ' today' : ''}`}
                aria-label={formatDay(day.date, false)} aria-pressed={day.date === date}
                onClick={() => selectDay(day.date)}>{day.day}</button>
            ))}
          </div>
          <div className="date-calendar-foot">
            <button type="button" onClick={() => setOpen(false)}>Close</button>
            <button type="button" onClick={() => selectDay(today)}>Today</button>
          </div>
        </div>}
      </div>
      {!compact && <select className="date-saved" value="" onChange={e => e.target.value && onChange(e.target.value)} aria-label="Jump to a saved date" disabled={!dates.length}>
        <option value="">{dates.length ? `Saved dates (${dates.length})` : 'No saved dates yet'}</option>
        {dates.map(d => (
          <option key={d.date} value={d.date}>{formatDay(d.date, false)} · {d.uploads} file{d.uploads === 1 ? '' : 's'}{d.has_report ? ' · report' : ''}</option>
        ))}
      </select>}
    </div>
  )
}
