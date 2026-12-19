import React, { useEffect, useMemo, useRef, useState } from 'react'
import { shiftDay, todayIso } from '../lib/dates'

// Date wheel: the days sit on a turning ring seen from the front —
//     ·  ○  (19)  ○  ·
// the chosen day big in the middle, the days next to it smaller, the far ones small dots; turning
// it (mouse wheel, drag, ← →) brings the next days round from behind.
//
//   click a day          choose it
//   Shift + click        choose the range from the chosen day to that day
//   press and hold a day start a range there, then click its other end
//   click the middle     open the full calendar (onOpen), for long ranges or other months
//
// focus      the day in the middle (the chosen day, or the end of the chosen range)
// selected   the chosen days (one, or the range), drawn filled
// onPick(day)            one day chosen
// onRange(start, end)    a range chosen (start <= end)
const SLOTS = [-4, -3, -2, -1, 0, 1, 2, 3, 4] // ±4 sit behind the ring, out of sight
const STEP_DEG = 38
const RADIUS = 66

const WEEKDAY = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const dayNum = iso => Number(iso.slice(8, 10))
const weekday = iso => WEEKDAY[new Date(`${iso}T00:00:00`).getDay()]

function place(offset) {
  const angle = (offset * STEP_DEG * Math.PI) / 180
  const depth = (Math.cos(angle) + 1) / 2 // 1 at the front, 0 at the back
  return {
    x: RADIUS * Math.sin(angle),
    scale: 0.3 + 0.7 * depth * depth,
    opacity: Math.cos(angle) < -0.2 ? 0 : Math.cos(angle) < 0.2 ? 0.35 : 1,
    z: Math.round(depth * 20),
    showNumber: depth > 0.6,
  }
}

export default function DateWheel({ focus, selected = [], onPick, onRange, onOpen, label }) {
  const [center, setCenter] = useState(focus)
  const [anchor, setAnchor] = useState(null) // the first end of a range being chosen
  const commitTimer = useRef(null)
  const wheelAcc = useRef(0)
  const drag = useRef(null)
  const hold = useRef(null)
  const box = useRef(null)

  useEffect(() => { setCenter(focus) }, [focus])
  useEffect(() => () => { window.clearTimeout(commitTimer.current); window.clearTimeout(hold.current) }, [])

  const chosen = useMemo(() => new Set(selected), [selected])
  const first = selected[0]
  const last = selected[selected.length - 1]
  const today = todayIso()

  // Turning the wheel moves the middle at once; the day is chosen when it stops turning.
  const centerRef = useRef(center)
  centerRef.current = center
  const turn = steps => {
    if (!steps) return
    const next = shiftDay(centerRef.current, steps)
    centerRef.current = next
    setCenter(next)
    window.clearTimeout(commitTimer.current)
    commitTimer.current = window.setTimeout(() => { if (next !== focus) onPick(next) }, 450)
  }

  // React's wheel listener is passive; this one may stop the page from scrolling.
  useEffect(() => {
    const el = box.current
    if (!el) return undefined
    const onWheel = e => {
      e.preventDefault()
      wheelAcc.current += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      const steps = Math.trunc(wheelAcc.current / 50)
      if (steps) { wheelAcc.current -= steps * 50; turn(Math.max(-3, Math.min(3, steps))) }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const choose = (day, shift) => {
    window.clearTimeout(commitTimer.current)
    if (anchor || shift) {
      const from = anchor || (selected.length ? first : focus)
      setAnchor(null)
      const [a, b] = from <= day ? [from, day] : [day, from]
      if (a === b) onPick(a); else onRange(a, b)
      setCenter(day)
      return
    }
    setCenter(day)
    onPick(day)
  }

  const onPointerDown = e => {
    drag.current = { x: e.clientX, moved: 0, steps: 0 }
    const day = e.target.closest('[data-day]')?.dataset.day
    window.clearTimeout(hold.current)
    if (day) hold.current = window.setTimeout(() => { if (drag.current && drag.current.moved < 6) { setAnchor(day); drag.current = null } }, 550)
  }
  const onPointerMove = e => {
    if (!drag.current) return
    const dx = e.clientX - drag.current.x
    drag.current.moved = Math.max(drag.current.moved, Math.abs(dx))
    const steps = Math.trunc(-dx / 26) - drag.current.steps
    if (steps) { drag.current.steps += steps; window.clearTimeout(hold.current); turn(steps) }
  }
  const onPointerUp = () => { window.clearTimeout(hold.current); window.setTimeout(() => { drag.current = null }, 0) }

  const onKeyDown = e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); turn(-1) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); turn(1) }
    else if (e.key === 'Escape' && anchor) { e.stopPropagation(); setAnchor(null) }
    else if (e.key === 'Enter' && onOpen) { e.preventDefault(); onOpen() }
  }

  const days = SLOTS.map(offset => ({ offset, day: shiftDay(center, offset) }))
  return (
    <div className={`date-wheel${anchor ? ' picking' : ''}`} ref={box} tabIndex={0} role="listbox"
      aria-label={`Date: ${label || center}. Scroll or use the arrow keys to turn, click a day to choose it, Shift + click for a range, Enter for the calendar.`}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp} onKeyDown={onKeyDown}>
      <span className="dw-track" aria-hidden="true">
        {days.map(({ offset, day }) => {
          const p = place(offset)
          const inRange = chosen.has(day) || (selected.length > 1 && day >= first && day <= last)
          const classes = ['dw-day', offset === 0 && 'mid', inRange && 'in', day === first && selected.length > 1 && 'start', day === last && selected.length > 1 && 'end', day === today && 'today', day === anchor && 'anchor']
          return (
            <button key={day} type="button" data-day={day} tabIndex={-1} className={classes.filter(Boolean).join(' ')}
              style={{ transform: `translateX(${p.x.toFixed(1)}px) scale(${p.scale.toFixed(3)})`, opacity: p.opacity, zIndex: p.z, pointerEvents: p.opacity < 0.3 ? 'none' : undefined }}
              title={new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' })}
              onClick={e => {
                if (drag.current?.moved > 6) return
                if (offset === 0 && !e.shiftKey && !anchor && onOpen) { onOpen(); return }
                choose(day, e.shiftKey)
              }}>
              {offset === 0 && <small>{weekday(day)}</small>}
              {p.showNumber && <b>{dayNum(day)}</b>}
            </button>
          )
        })}
      </span>
      {anchor && <span className="dw-hint">Click the other end of the range · Esc to cancel</span>}
    </div>
  )
}
