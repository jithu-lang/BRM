import React, { useContext } from 'react'
import { DateCtx } from '../app/DateContext'
import { useOptionalReport } from '../app/ReportProvider'
import { formatDay } from '../lib/dates'

// Module title with the date tag: the report date, or the first – last date of the global date range,
// and the global location when one is chosen.
export default function ModuleHeader({ title, subtitle, chip, tag }) {
  const reportDate = useContext(DateCtx)
  const report = useOptionalReport()
  const range = report?.rangeActive ? report.rangeDates : null
  const dateLabel = range
    ? `${formatDay(range[0], false)} – ${formatDay(range[range.length - 1], false)} · ${range.length} dates`
    : reportDate ? formatDay(reportDate, false) : ''
  const label = tag ?? dateLabel
  return (
    <div className="register-heading">
      <div>
        <h2>
          {title} {label && <span className={`date-tag ${range ? 'range' : ''}`}>{label}</span>}
          {report?.selectedLocation && <span className="date-tag location">📍 {report.selectedLocation}</span>}
        </h2>
        <p className="helper">{subtitle}</p>
      </div>
      {chip && <div className="chip">{chip}</div>}
    </div>
  )
}
