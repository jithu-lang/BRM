import React, { useEffect, useMemo, useRef, useState } from 'react'
import { formatDay, shiftDay, todayIso } from '../lib/dates'

// Date / range picker of every date control: a card with the month and day in large type and the
// days on a curved band below (the middle day at the top of the curve). Turning the band — mouse
// wheel, drag on an empty part of it, ‹ ›, ← → — rolls days in from the sides. Weekly shows seven
// days, Monthly about three weeks.
//
// Choosing (as in World Time Buddy): press on a day and drag to the other end of the range, or
// click one day and then the other end; Shift + click extends. Apply applies it.
//
// current  the day to start on;  applied  the dates applied now;  saved  [{ date }] with report files
// onApply(start, end)  start <= end;  onCancel()
const MODES = {
  week: { half: 3, step: 3.85, radius: 900 }, // seven days across
  month: { half: 7, step: 1.85, radius: 900 }, // about two weeks across
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const utc = day => Date.parse(`${day}T00:00:00Z`)
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000)
const pad = n => String(n).padStart(2, '0')

// Where a day sits on the curve: x across, y down from the top of the curve.
function onCurve(offset, mode) {
  const { step, radius } = MODES[mode]
  const a = (offset * step * Math.PI) / 180
  return { x: radius * Math.sin(a), y: radius * (1 - Math.cos(a)) }
}

export default function RangeWheelPicker({ current, applied = [], saved = [], onApply, onCancel }) {
  const firstApplied = applied[0] || current
  const lastApplied = applied[applied.length - 1] || current
  const [mode, setMode] = useState(() => (daysBetween(firstApplied, lastApplied) > 6 ? 'month' : 'week'))
  const [center, setCenter] = useState(lastApplied)
  const [start, setStart] = useState(firstApplied)
  const [end, setEnd] = useState(lastApplied)
  const [dragFrom, setDragFrom] = useState(null)
  const [nextIsEnd, setNextIsEnd] = useState(false) // after a click (no drag): the next click sets the range's other end
  const band = useRef(null)
  const turnDrag = useRef(null)
  const wheelAcc = useRef(0)
  const savedSet = useMemo(() => new Set(saved.map(d => d.date)), [saved])
  const today = todayIso()
  const { half } = MODES[mode]

  const lo = start <= end ? start : end
  const hi = start <= end ? end : start
  const length = daysBetween(lo, hi) + 1
  const savedIn = saved.filter(d => d.date >= lo && d.date <= hi).length

  const turn = steps => { if (steps) setCenter(c => shiftDay(c, steps)) }

  useEffect(() => {
    const el = band.current
    if (!el) return undefined
    const onWheel = e => {
      e.preventDefault()
      wheelAcc.current += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      const steps = Math.trunc(wheelAcc.current / 45)
      if (steps) { wheelAcc.current -= steps * 45; setCenter(c => shiftDay(c, Math.max(-4, Math.min(4, steps)))) }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const endRef = useRef(end)
  endRef.current = end
  useEffect(() => {
    if (!dragFrom) return undefined
    const up = () => { setNextIsEnd(endRef.current === dragFrom); setDragFrom(null) } // a click waits for the other end
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [dragFrom])

  const pressDay = (e, day) => {
    e.preventDefault(); e.stopPropagation()
    if (e.shiftKey) { setEnd(day); setNextIsEnd(false); return }
    if (nextIsEnd && start === end && day !== start) { setEnd(day); setNextIsEnd(false); return }
    setStart(day); setEnd(day); setDragFrom(day); setNextIsEnd(false)
  }
  const enterDay = day => { if (dragFrom) setEnd(day) }

  // Dragging an empty part of the band turns it.
  const bandDown = e => { turnDrag.current = { x: e.clientX, steps: 0 }; e.currentTarget.setPointerCapture?.(e.pointerId) }
  const bandMove = e => {
    if (!turnDrag.current) return
    const px = mode === 'week' ? 50 : 26
    const steps = Math.trunc(-(e.clientX - turnDrag.current.x) / px) - turnDrag.current.steps
    if (steps) { turnDrag.current.steps += steps; turn(steps) }
  }
  const bandUp = () => { turnDrag.current = null }

  const jumpMonth = delta => {
    const d = new Date(`${center}T00:00:00`)
    d.setDate(1); d.setMonth(d.getMonth() + delta)
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
    setCenter(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(Math.min(Number(center.slice(8, 10)), last))}`)
  }

  // Heading: "November 30", or the range ("November 26 – 30", "Nov 28 – Dec 3").
  const loM = Number(lo.slice(5, 7)) - 1
  const hiM = Number(hi.slice(5, 7)) - 1
  const heading = length === 1
    ? { month: MONTHS[loM], days: String(Number(lo.slice(8, 10))) }
    : loM === hiM && lo.slice(0, 4) === hi.slice(0, 4)
      ? { month: MONTHS[loM], days: `${Number(lo.slice(8, 10))}–${Number(hi.slice(8, 10))}` }
      : { month: `${MONTHS[loM].slice(0, 3)} ${Number(lo.slice(8, 10))} –`, days: `${MONTHS[hiM].slice(0, 3)} ${Number(hi.slice(8, 10))}` }

  const slots = []
  for (let o = -half - 1; o <= half + 1; o += 1) slots.push({ offset: o, day: shiftDay(center, o) })
  const edgeX = onCurve(half + 0.6, mode).x
  // The band: two curved lines, the days between them.
  const arc = dy => {
    const w = edgeX + 40
    const sag = onCurve(half + 0.9, mode).y
    return `M ${-w} ${dy + sag} Q 0 ${dy - sag} ${w} ${dy + sag}`
  }

  return (
    <div className={`rw-card rw-mode-${mode}`} onKeyDown={e => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); turn(e.shiftKey ? -7 : -1) }
      if (e.key === 'ArrowRight') { e.preventDefault(); turn(e.shiftKey ? 7 : 1) }
      if (e.key === 'Enter') { e.preventDefault(); onApply(lo, hi) }
    }}>
      <div className="rw-top">
        <div className="rw-modes" role="tablist" aria-label="Days shown">
          <button type="button" role="tab" aria-selected={mode === 'week'} className={mode === 'week' ? 'active' : ''} onClick={() => setMode('week')}>Weekly</button>
          <button type="button" role="tab" aria-selected={mode === 'month'} className={mode === 'month' ? 'active' : ''} onClick={() => setMode('month')}>Monthly</button>
        </div>
        <button type="button" className="rw-today" data-tip="Go to today" aria-label="Go to today" onClick={() => { setCenter(today); setStart(today); setEnd(today); setNextIsEnd(false) }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M4 10h16M9 3v4M15 3v4" /><circle cx="12" cy="15" r="1.6" /></svg>
        </button>
      </div>

      <div className="rw-heading">
        <button type="button" className="rw-jump" aria-label="Previous month" onClick={() => jumpMonth(-1)}>‹</button>
        <h3 aria-live="polite"><span>{heading.month}</span> <b>{heading.days}</b></h3>
        <button type="button" className="rw-jump" aria-label="Next month" onClick={() => jumpMonth(1)}>›</button>
      </div>

      <div className="rw-band" ref={band} tabIndex={0} role="listbox" aria-multiselectable="true"
        aria-label="Days: scroll or drag to turn; press on a day and drag across to choose a range"
        onPointerDown={bandDown} onPointerMove={bandMove} onPointerUp={bandUp} onPointerCancel={bandUp}>
        <svg className="rw-lines" viewBox={`${-(edgeX + 40)} 0 ${2 * (edgeX + 40)} 124`} style={{ width: 2 * (edgeX + 40), height: 124 }} aria-hidden="true">
          <path d={arc(50)} /><path d={arc(94)} />
        </svg>
        {slots.map(({ offset, day }) => {
          const { x, y } = onCurve(offset, mode)
          const hidden = Math.abs(offset) > half
          const inRange = day >= lo && day <= hi
          const wd = new Date(`${day}T00:00:00`).getDay()
          const classes = ['rw-day', inRange && 'in', day === lo && 'lo', day === hi && 'hi', day === today && 'today', savedSet.has(day) && 'saved', offset === 0 && 'mid', wd === 0 && 'sun', day.slice(8, 10) === '01' && 'm1']
          return (
            <button key={day} type="button" role="option" aria-selected={inRange} tabIndex={-1} data-day={day}
              className={classes.filter(Boolean).join(' ')}
              style={{ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`, opacity: hidden ? 0 : 1, pointerEvents: hidden ? 'none' : undefined }}
              title={`${formatDay(day, false)}${savedSet.has(day) ? ' · report files saved' : ''}`}
              onPointerDown={e => pressDay(e, day)} onPointerEnter={() => enterDay(day)}>
              <small>{day.slice(8, 10) === '01' ? MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3) : WD[wd]}</small>
              <b>{pad(Number(day.slice(8, 10)))}</b>
              <i aria-hidden="true" />
            </button>
          )
        })}
      </div>

      <div className="rw-foot">
        <span className="rw-summary">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>
          {length > 1 ? `${formatDay(lo, false)} – ${formatDay(hi, false)} · ${length} days` : formatDay(lo, false)}
          <small>{savedIn ? ` · ${savedIn} with files` : ' · no files saved'}</small>
        </span>
        <span className="rw-actions">
          {onCancel && <button type="button" className="rw-cancel" onClick={onCancel}>Cancel</button>}
          <button type="button" className="rw-apply" onClick={() => onApply(lo, hi)}><span aria-hidden="true">✓</span> Apply {length > 1 ? 'range' : 'date'}</button>
        </span>
      </div>
    </div>
  )
}
