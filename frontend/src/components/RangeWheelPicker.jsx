import React, { useEffect, useMemo, useRef, useState } from 'react'
import { formatDay, shiftDay, todayIso } from '../lib/dates'

// Date range picker as a turning wheel of days (the full-calendar popover of every date control).
// The days run in one band, the middle ones large and the ones towards the edges smaller, as if on
// a drum seen from the front; turning it (mouse wheel, drag on the month bar, ‹ ›, ← →) rolls new
// days in from behind. A range is chosen the way World Time Buddy does it: press on a day and drag
// across to the last day (a band marks the range), or click one day and then the other end.
//
// current   the day to start on;  applied  the dates applied now;  saved  [{ date }] with report files
// onApply(start, end)   start <= end
const HALF = 12 // days each side of the middle
const BASE_W = 40 // width of the middle day, px
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const utc = day => Date.parse(`${day}T00:00:00Z`)
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000)

// Size of a day at a distance from the middle (1 in the middle, about 0.5 at the edge).
const scaleAt = offset => {
  const t = Math.min(1, Math.abs(offset) / (HALF + 1))
  return 0.5 + 0.5 * Math.cos((t * Math.PI) / 2) ** 1.4
}
// x of each slot's centre: the scaled widths laid edge to edge, the middle at 0.
const SLOT_X = (() => {
  const xs = {}
  xs[0] = 0
  for (let o = 1; o <= HALF + 1; o += 1) {
    xs[o] = xs[o - 1] + (BASE_W * (scaleAt(o - 1) + scaleAt(o))) / 2
    xs[-o] = -xs[o]
  }
  return xs
})()

export default function RangeWheelPicker({ current, applied = [], saved = [], onApply, onCancel }) {
  const firstApplied = applied[0] || current
  const lastApplied = applied[applied.length - 1] || current
  const [center, setCenter] = useState(lastApplied)
  const [start, setStart] = useState(firstApplied)
  const [end, setEnd] = useState(lastApplied)
  const [dragFrom, setDragFrom] = useState(null)
  const [singleTap, setSingleTap] = useState(applied.length <= 1) // the next click sets the range's other end
  const strip = useRef(null)
  const turnDrag = useRef(null)
  const wheelAcc = useRef(0)
  const savedSet = useMemo(() => new Set(saved.map(d => d.date)), [saved])
  const today = todayIso()

  const lo = start <= end ? start : end
  const hi = start <= end ? end : start
  const length = daysBetween(lo, hi) + 1
  const savedIn = saved.filter(d => d.date >= lo && d.date <= hi).length

  const turn = steps => { if (steps) setCenter(c => shiftDay(c, steps)) }

  useEffect(() => {
    const el = strip.current
    if (!el) return undefined
    const onWheel = e => {
      e.preventDefault()
      wheelAcc.current += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      const steps = Math.trunc(wheelAcc.current / 40)
      if (steps) { wheelAcc.current -= steps * 40; setCenter(c => shiftDay(c, Math.max(-5, Math.min(5, steps)))) }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Selecting: press on a day and drag to the other end; or click a day, then click the other end.
  useEffect(() => {
    if (!dragFrom) return undefined
    const up = () => setDragFrom(null)
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [dragFrom])
  const down = (e, day) => {
    e.preventDefault()
    if (e.shiftKey) { setEnd(day); setSingleTap(false); return }
    if (singleTap && start === end && day !== start) { setEnd(day); setSingleTap(false); return } // second click
    setStart(day); setEnd(day); setDragFrom(day); setSingleTap(true)
  }
  const enter = day => { if (dragFrom) { setEnd(day); setSingleTap(day === dragFrom) } }

  // Turning by dragging the month bar.
  const barDown = e => { turnDrag.current = { x: e.clientX, steps: 0 }; e.currentTarget.setPointerCapture?.(e.pointerId) }
  const barMove = e => {
    if (!turnDrag.current) return
    const steps = Math.trunc(-(e.clientX - turnDrag.current.x) / 22) - turnDrag.current.steps
    if (steps) { turnDrag.current.steps += steps; turn(steps) }
  }
  const barUp = () => { turnDrag.current = null }

  const jumpTo = (year, month) => {
    const day = Math.min(Number(center.slice(8, 10)), new Date(year, month + 1, 0).getDate())
    setCenter(`${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
  }
  const cYear = Number(center.slice(0, 4))
  const cMonth = Number(center.slice(5, 7)) - 1
  const years = []
  for (let y = cYear - 5; y <= cYear + 2; y += 1) years.push(y)

  const slots = []
  for (let o = -HALF - 1; o <= HALF + 1; o += 1) slots.push({ offset: o, day: shiftDay(center, o) })

  return (
    <div className="rw-picker" onKeyDown={e => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); turn(e.shiftKey ? -7 : -1) }
      if (e.key === 'ArrowRight') { e.preventDefault(); turn(e.shiftKey ? 7 : 1) }
      if (e.key === 'Enter') { e.preventDefault(); onApply(lo, hi) }
    }}>
      <div className="rw-bar" onPointerDown={barDown} onPointerMove={barMove} onPointerUp={barUp} onPointerCancel={barUp} title="Drag sideways, or scroll on the days, to turn the wheel">
        <button type="button" className="rw-step" aria-label="A week back" onPointerDown={e => e.stopPropagation()} onClick={() => turn(-7)}>‹</button>
        <span className="rw-month">
          <select value={cMonth} aria-label="Month" onPointerDown={e => e.stopPropagation()} onChange={e => jumpTo(cYear, Number(e.target.value))}>
            {MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}
          </select>
          <select value={cYear} aria-label="Year" onPointerDown={e => e.stopPropagation()} onChange={e => jumpTo(Number(e.target.value), cMonth)}>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </span>
        <button type="button" className="rw-step" aria-label="A week on" onPointerDown={e => e.stopPropagation()} onClick={() => turn(7)}>›</button>
      </div>

      <div className="rw-strip" ref={strip} tabIndex={0} role="listbox" aria-label="Days: scroll to turn, press and drag across days to choose a range" aria-multiselectable="true">
        {slots.map(({ offset, day }) => {
          const s = scaleAt(offset)
          const edge = Math.abs(offset) > HALF
          const inRange = day >= lo && day <= hi
          const monthStart = day.slice(8, 10) === '01'
          const classes = ['rw-day', inRange && 'in', day === lo && 'lo', day === hi && 'hi', day === today && 'today', savedSet.has(day) && 'saved', offset === 0 && 'mid', monthStart && 'm1', WD[new Date(`${day}T00:00:00`).getDay()] === 'Sun' && 'sun']
          return (
            <button key={day} type="button" role="option" aria-selected={inRange} tabIndex={-1} data-day={day}
              className={classes.filter(Boolean).join(' ')}
              style={{ transform: `translateX(${SLOT_X[offset].toFixed(1)}px) scale(${s.toFixed(3)})`, opacity: edge ? 0 : 0.35 + 0.65 * s ** 2, zIndex: Math.round(s * 20) }}
              title={`${formatDay(day, false)}${savedSet.has(day) ? ' · report files saved' : ''}`}
              onPointerDown={e => down(e, day)} onPointerEnter={() => enter(day)}>
              {monthStart && <em>{MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)}</em>}
              <small>{WD[new Date(`${day}T00:00:00`).getDay()]}</small>
              <b>{Number(day.slice(8, 10))}</b>
              <i aria-hidden="true" />
            </button>
          )
        })}
      </div>

      <div className="rw-foot">
        <div className="rw-summary">
          <span>Selected {length > 1 ? 'range' : 'date'} <b>{length > 1 ? `${formatDay(lo, false)} – ${formatDay(hi, false)}` : formatDay(lo, false)}</b> ({length} {length === 1 ? 'day' : 'days'})</span>
          <small>{savedIn ? `${savedIn} ${savedIn === 1 ? 'date has' : 'dates have'} saved report files` : 'No saved report dates in this range'} · drag across days, or click two days</small>
        </div>
        <div className="rw-actions">
          <button type="button" className="rw-reset" onClick={() => { setStart(firstApplied); setEnd(lastApplied); setCenter(lastApplied); setSingleTap(applied.length <= 1) }}>Reset</button>
          {onCancel && <button type="button" className="rw-reset" onClick={onCancel}>Cancel</button>}
          <button type="button" className="rw-apply" onClick={() => onApply(lo, hi)}>Apply {length > 1 ? 'range' : 'date'}</button>
        </div>
      </div>
    </div>
  )
}
