import React, { useContext } from 'react'
import { DateCtx } from '../app/DateContext'
import { formatDay } from '../lib/dates'

export default function ModuleHeader({ title, subtitle, chip, tag }) {
  const reportDate = useContext(DateCtx)
  const label = tag ?? (reportDate ? formatDay(reportDate, false) : '')
  return (
    <div className="register-heading">
      <div>
        <h2>{title} {label && <span className="date-tag">{label}</span>}</h2>
        <p className="helper">{subtitle}</p>
      </div>
      {chip && <div className="chip">{chip}</div>}
    </div>
  )
}
