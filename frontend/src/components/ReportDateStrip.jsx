import { useState } from 'react'
import { todayIso } from '../lib/dates'
import DialDatePicker from './DialDatePicker'

export default function ReportDateStrip({ current, applied, saved, onApply }) {
  const [note, setNote] = useState('')
  const today = todayIso()
  const savedDates = saved.map(item => item.date).filter(Boolean)
  const currentYear = Number(today.slice(0, 4))
  const boundaries = [...savedDates, current, today].filter(Boolean).sort()
  // Keep the dial navigable beyond uploaded report dates so users can browse past and future
  // months; the range still includes older saved reports if they fall outside this window.
  const minDate = [`${currentYear - 5}-01-01`, boundaries[0] || today].sort()[0]
  const maxDate = [`${currentYear + 5}-12-31`, boundaries.at(-1) || today].sort().at(-1)
  const start = applied[0] || current || today
  const end = applied.at(-1) || start

  function applyRange({ start: rangeStart, end: rangeEnd }) {
    const dates = savedDates.filter(date => date >= rangeStart && date <= rangeEnd)
    if (rangeStart === rangeEnd) {
      setNote('')
      onApply(dates.length ? dates : [rangeStart])
      return
    }
    if (!dates.length) {
      setNote('')
      onApply([rangeStart, rangeEnd])
      return
    }
    setNote('')
    onApply(dates)
  }

  return (
    <div className="report-date-dial">
      <DialDatePicker value={{ start, end }} today={today} minDate={minDate} maxDate={maxDate}
        onApply={applyRange}
        onReset={() => { setNote(''); onApply([today]) }} />
      {note && <p className="report-date-dial-note" role="status">{note}</p>}
    </div>
  )
}
