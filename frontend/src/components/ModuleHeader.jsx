import React, { useContext } from 'react'
import { DateCtx } from '../app/DateContext'
import { useOptionalReport } from '../app/ReportProvider'
import { formatDay } from '../lib/dates'
import { tipProps } from './HoverTip'

// Compact module heading: the title, the date (or date range) and location as small tags, and one
// short count on the right. The longer explanation (subtitle) is kept for the ⓘ hover tip only,
// so the page stays light.
export default function ModuleHeader({ title, subtitle, chip, tag }) {
  const reportDate = useContext(DateCtx)
  const report = useOptionalReport()
  const range = report?.rangeActive ? report.rangeDates : null
  const dateLabel = range
    ? `${formatDay(range[0], false)} – ${formatDay(range[range.length - 1], false)}`
    : reportDate ? formatDay(reportDate, false) : ''
  const label = tag ?? dateLabel
  return (
    <div className="register-heading compact-heading">
      <h2>
        {title}
        {subtitle && <span className="info-dot" tabIndex={0} aria-label={subtitle} {...tipProps(title, subtitle)}>i</span>}
        {label && <span className={`date-tag ${range ? 'range' : ''}`}>{label}</span>}
        {report?.selectedLocation && <span className="date-tag location">{report.selectedLocation}</span>}
      </h2>
      {chip && <span className="count-pill">{chip}</span>}
    </div>
  )
}
