import React from 'react'
import { formatDay, shiftDay, todayIso, validIso } from '../lib/dates'

export default function DateFilter({ date, onChange, dates }) {
  const today = todayIso()
  return (
    <div className="date-filter" role="group" aria-label="Filter by date">
      <span className="date-filter-label">Report date</span>
      <div className="date-controls">
        <button type="button" className="date-step" aria-label="Previous day" onClick={() => onChange(shiftDay(date, -1))}>‹</button>
        <input className="date-field" type="date" value={date} max="9999-12-31" onChange={e => validIso(e.target.value) && onChange(e.target.value)} aria-label="Report date" />
        <button type="button" className="date-step" aria-label="Next day" onClick={() => onChange(shiftDay(date, 1))}>›</button>
        <button type="button" className="date-today" disabled={date === today} onClick={() => onChange(today)}>Today</button>
      </div>
      <select className="date-saved" value="" onChange={e => e.target.value && onChange(e.target.value)} aria-label="Jump to a saved date" disabled={!dates.length}>
        <option value="">{dates.length ? `Saved dates (${dates.length})` : 'No saved dates yet'}</option>
        {dates.map(d => (
          <option key={d.date} value={d.date}>{formatDay(d.date, false)} · {d.uploads} file{d.uploads === 1 ? '' : 's'}{d.has_report ? ' · report' : ''}</option>
        ))}
      </select>
    </div>
  )
}
