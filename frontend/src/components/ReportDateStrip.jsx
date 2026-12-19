import React, { useEffect, useRef, useState } from 'react'
import { formatDay, pad2, shiftDay } from '../lib/dates'
import MonthDropdown from './MonthDropdown'

const weekdayLabel = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' })
const utcDay = day => Date.parse(day + 'T00:00:00Z')
const dayMs = 86400000
const daysInMonth = month => {
  const [year, index] = month.split('-').map(Number)
  return new Date(Date.UTC(year, index, 0)).getUTCDate()
}
const firstMonth = '1000-01'
const lastMonth = '9999-12'
const turnDelay = 500
const shiftMonth = (month, offset) => {
  if ((offset < 0 && month === firstMonth) || (offset > 0 && month === lastMonth)) return month
  const date = new Date(utcDay(month + '-01'))
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 7)
}

export default function ReportDateStrip({ current, applied, saved, onApply }) {
  const [month, setMonth] = useState(current.slice(0, 7))
  const [anchor, setAnchor] = useState(applied[0] || current)
  const [end, setEnd] = useState(applied.at(-1) || current)
  const [choosingEnd, setChoosingEnd] = useState(false)
  const pointer = useRef(null)
  const turnTimer = useRef(null)
  const [year, monthIndex] = month.split('-')
  const first = month + '-01'
  const count = daysInMonth(month)
  useEffect(() => () => window.clearInterval(turnTimer.current), [])
  const start = anchor <= end ? anchor : end
  const stop = anchor <= end ? end : anchor
  const selected = saved.filter(({ date }) => date >= start && date <= stop).map(({ date }) => date)
  const length = (utcDay(stop) - utcDay(start)) / dayMs + 1

  function pick(day) {
    if (!choosingEnd) setAnchor(day)
    setEnd(day)
    setChoosingEnd(!choosingEnd)
  }

  function beginDrag(active) {
    if (active.dragged) return
    active.dragged = true
    setAnchor(active.day)
    setChoosingEnd(false)
  }

  function stopTurning() {
    window.clearInterval(turnTimer.current)
    turnTimer.current = null
  }

  function endDrag() {
    stopTurning()
    pointer.current = null
  }

  function move(event) {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const direction = event.clientX > bounds.right ? 1 : event.clientX < bounds.left ? -1 : 0
    if (direction !== active.direction) {
      stopTurning()
      active.direction = direction
      if (direction) {
        beginDrag(active)
        setEnd(active.month + (direction > 0 ? `-${daysInMonth(active.month)}` : '-01'))
        turnTimer.current = window.setInterval(() => {
          const nextMonth = shiftMonth(active.month, direction)
          if (nextMonth === active.month) {
            stopTurning()
            return
          }
          active.month = nextMonth
          setMonth(nextMonth)
          setEnd(nextMonth + (direction > 0 ? '-01' : `-${daysInMonth(nextMonth)}`))
        }, turnDelay)
      }
    }
    if (direction) return
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-range-day]')
    if (!cell || !event.currentTarget.contains(cell)) return
    const day = cell.dataset.rangeDay
    if (!active.dragged && day === active.day) return
    beginDrag(active)
    setEnd(day)
  }

  function changeYear(event) {
    const input = event.currentTarget
    if (!input.value || !input.validity.valid) {
      input.value = year
      return
    }
    const nextYear = String(input.valueAsNumber)
    input.value = nextYear
    setMonth(nextYear + '-' + monthIndex)
  }

  return (
    <>
      <div className="report-range-month">
        <button type="button" aria-label="Previous month" disabled={month === firstMonth} onClick={() => setMonth(visible => shiftMonth(visible, -1))}>‹</button>
        <div className="report-range-month-fields">
          <MonthDropdown month={Number(monthIndex)} onChange={value => setMonth(year + '-' + pad2(value))} />
          <input key={year} aria-label="Year" type="number" min="1000" max="9999" defaultValue={year}
            onBlur={changeYear} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
        </div>
        <button type="button" aria-label="Next month" disabled={month === lastMonth} onClick={() => setMonth(visible => shiftMonth(visible, 1))}>›</button>
      </div>
      <div className="report-range-days" aria-label="Calendar days"
        onPointerMove={move}
        onPointerUp={event => {
          const active = pointer.current
          if (!active || active.id !== event.pointerId) return
          move(event)
          if (!active.dragged) pick(active.day)
          endDrag()
        }}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}>
        {Array.from({ length: count }, (_, index) => {
          const day = shiftDay(first, index)
          const inRange = day >= start && day <= stop
          return (
            <button key={day} type="button" data-range-day={day}
              className={`${new Date(utcDay(day)).getUTCDay() === 0 ? 'sunday ' : ''}${day === start || day === stop ? 'endpoint' : inRange ? 'in-range' : ''}`.trim()}
              aria-label={formatDay(day)} aria-pressed={inRange}
              style={index === 0 ? { '--first-weekday': new Date(utcDay(first)).getUTCDay() + 1 } : undefined}
              onPointerDown={event => {
                if (!event.isPrimary || event.button !== 0) return
                pointer.current = { id: event.pointerId, day, month, direction: 0, dragged: false }
                event.currentTarget.parentElement.setPointerCapture(event.pointerId)
              }}
              onClick={event => { if (event.detail === 0) pick(day) }}>
              <span>{weekdayLabel.format(utcDay(day)).slice(0, 2)}</span>
              <b>{index + 1}</b>
            </button>
          )
        })}
      </div>
      <div className="report-range-footer">
        <div aria-live="polite">
          <span>Selected range </span><strong>{formatDay(start, false)}{start !== stop && ` – ${formatDay(stop, false)}`}</strong>
          <span> ({length} {length === 1 ? 'day' : 'days'})</span>
          {!selected.length && <small>No saved report dates in this range.</small>}
        </div>
        <div className="report-range-actions">
          <button className="outline" type="button" onClick={() => {
            setAnchor(current)
            setEnd(current)
            setMonth(current.slice(0, 7))
            setChoosingEnd(false)
          }}>Reset</button>
          <button className="primary" type="button" disabled={!selected.length} onClick={() => onApply(selected)}>Apply range</button>
        </div>
      </div>
    </>
  )
}
