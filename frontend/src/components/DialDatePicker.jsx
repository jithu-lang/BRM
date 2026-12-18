import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import MonthDropdown from './MonthDropdown'
import '../styles/dial-date-picker.css'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const dayNumber = day => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86400000)
const dayIso = number => new Date(number * 86400000).toISOString().slice(0, 10)
const dayParts = number => {
  const date = new Date(number * 86400000)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate(), weekday: date.getUTCDay() }
}
const formatDialDay = number => {
  const part = dayParts(number)
  return `${String(part.day).padStart(2, '0')} ${MONTHS[part.month].slice(0, 3)} ${part.year}`
}
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

export default function DialDatePicker({ value, onApply, onReset, today, minDate, maxDate }) {
  const todayNumber = dayNumber(today || new Date().toISOString().slice(0, 10))
  const first = dayNumber(minDate || `${dayParts(todayNumber).year - 2}-01-01`)
  const last = dayNumber(maxDate || `${dayParts(todayNumber).year + 2}-12-31`)
  const total = Math.max(1, last - first + 1)
  const initialStart = dayNumber(value?.start || today || dayIso(todayNumber))
  const initialEnd = dayNumber(value?.end || value?.start || today || dayIso(todayNumber))
  const [selection, setSelection] = useState(() => ({ start: initialStart, end: initialEnd }))
  const [anchor, setAnchor] = useState(null)
  const [visibleIndex, setVisibleIndex] = useState(0)
  const [yearDraft, setYearDraft] = useState(String(dayParts(initialStart).year))
  const dial = useRef(null)
  const animationFrame = useRef(0)
  const priorIndex = useRef(0)
  const drag = useRef(null)
  const suppressClick = useRef(false)
  const indexMax = Math.max(0, total - 7)
  const cellWidth = useCallback(() => dial.current ? dial.current.clientWidth / 7 : 1, [])
  const goIndex = useCallback((index, smooth = true) => {
    if (!dial.current) return
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    dial.current.scrollTo({ left: clamp(index, 0, indexMax) * cellWidth(), behavior: smooth && !reduceMotion ? 'smooth' : 'auto' })
  }, [cellWidth, indexMax])

  useLayoutEffect(() => {
    const selectedStart = clamp(selection.start, first, last)
    const parts = dayParts(selectedStart)
    const index = clamp(dayNumber(`${parts.year}-${String(parts.month + 1).padStart(2, '0')}-01`) - first, 0, indexMax)
    dial.current.scrollLeft = index * cellWidth()
    priorIndex.current = index
    setVisibleIndex(index)
    const observer = new ResizeObserver(() => {
      if (dial.current) dial.current.scrollLeft = priorIndex.current * cellWidth()
    })
    if (dial.current) observer.observe(dial.current)
    return () => observer.disconnect()
    // Initialize the dial at the first week of the selected month.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleScroll() {
    cancelAnimationFrame(animationFrame.current)
    animationFrame.current = requestAnimationFrame(() => {
      if (!dial.current) return
      const index = clamp(Math.round(dial.current.scrollLeft / cellWidth()), 0, indexMax)
      if (index !== priorIndex.current) {
        priorIndex.current = index
        setVisibleIndex(index)
      }
    })
  }

  function pointerDown(event) {
    if (event.pointerType === 'touch' || !event.isPrimary || event.button !== 0) return
    drag.current = { x: event.clientX, scrollLeft: dial.current.scrollLeft, moved: false, samples: [[performance.now(), dial.current.scrollLeft]] }
    dial.current.style.scrollSnapType = 'none'
  }

  function pointerMove(event) {
    const active = drag.current
    if (!active) return
    const delta = event.clientX - active.x
    if (!active.moved && Math.abs(delta) > 5) {
      active.moved = true
      dial.current.setPointerCapture(event.pointerId)
      dial.current.classList.add('grab')
    }
    if (!active.moved) return
    dial.current.scrollLeft = active.scrollLeft - delta
    const now = performance.now()
    active.samples.push([now, dial.current.scrollLeft])
    while (active.samples.length > 2 && now - active.samples[0][0] > 110) active.samples.shift()
  }

  function pointerUp() {
    const active = drag.current
    if (!active) return
    drag.current = null
    dial.current.classList.remove('grab')
    dial.current.style.scrollSnapType = ''
    if (!active.moved) return
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    const firstSample = active.samples[0]
    const lastSample = active.samples[active.samples.length - 1]
    const velocity = lastSample[0] > firstSample[0]
      ? (lastSample[1] - firstSample[1]) / (lastSample[0] - firstSample[0])
      : 0
    goIndex(Math.round((dial.current.scrollLeft + velocity * 260) / cellWidth()))
  }

  function chooseDay(number) {
    if (suppressClick.current) return
    if (anchor === null) {
      setSelection({ start: number, end: number })
      setAnchor(number)
      return
    }
    setSelection({ start: Math.min(anchor, number), end: Math.max(anchor, number) })
    setAnchor(null)
  }

  function handleKeys(event) {
    if (event.key === 'ArrowRight') { event.preventDefault(); goIndex(priorIndex.current + (event.shiftKey ? 7 : 1)) }
    if (event.key === 'ArrowLeft') { event.preventDefault(); goIndex(priorIndex.current - (event.shiftKey ? 7 : 1)) }
  }

  const firstVisible = dayParts(first + visibleIndex)
  const minYear = dayParts(first).year
  const maxYear = dayParts(last).year
  useEffect(() => setYearDraft(String(firstVisible.year)), [firstVisible.year])
  const jumpToMonth = (year, month) => {
    const monthStart = `${year}-${String(month + 1).padStart(2, '0')}-01`
    goIndex(dayNumber(monthStart) - first)
  }
  const commitYear = () => {
    const year = Number(yearDraft)
    if (/^\d{4}$/.test(yearDraft) && year >= minYear && year <= maxYear) jumpToMonth(year, firstVisible.month)
    else setYearDraft(String(firstVisible.year))
  }
  const days = Array.from({ length: total }, (_, index) => {
    const number = first + index
    const part = dayParts(number)
    const isEdge = number === selection.start || number === selection.end
    const isMiddle = number > selection.start && number < selection.end
    return (
      <button key={number} type="button" onClick={() => chooseDay(number)}
        className={`dd-cell${part.weekday === 0 ? ' sun' : ''}${number === todayNumber ? ' today' : ''}${isEdge ? ' edge' : ''}${isMiddle ? ' mid' : ''}${number === selection.start ? ' rs' : ''}${number === selection.end ? ' re' : ''}`}
        aria-label={formatDialDay(number)} aria-pressed={isEdge}>
        <span className="dd-l">{LETTERS[part.weekday]}</span>
        <span className="dd-n">{part.day}</span>
        <span className="dd-m">{part.day === 1 ? MONTHS[part.month].slice(0, 3) : ''}</span>
      </button>
    )
  })

  const count = selection.end - selection.start + 1
  return (
    <section className="dd" aria-label="Choose dates">
      <div className="dd-head">
        <button type="button" className="dd-arrow" aria-label="Previous week" onClick={() => goIndex(priorIndex.current - 7)}>‹</button>
        <div className="dd-date-selectors" aria-label="Choose month and year">
          <MonthDropdown month={firstVisible.month + 1} onChange={month => jumpToMonth(firstVisible.year, month - 1)} />
          <input className="dd-year-input" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={4}
            value={yearDraft} onChange={event => setYearDraft(event.target.value.replace(/\D/g, '').slice(0, 4))}
            onBlur={commitYear} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commitYear(); event.currentTarget.blur() } }}
            aria-label={`Year, ${minYear} to ${maxYear}`} title={`Enter a year from ${minYear} to ${maxYear}`} />
        </div>
        <button type="button" className="dd-arrow" aria-label="Next week" onClick={() => goIndex(priorIndex.current + 7)}>›</button>
        <button type="button" className="dd-today" onClick={() => goIndex(todayNumber - first - 3)}>Today</button>
      </div>
      <div className="dd-dial" ref={dial} onScroll={handleScroll} onPointerDown={pointerDown} onPointerMove={pointerMove}
        onPointerUp={pointerUp} onPointerCancel={pointerUp} tabIndex={0} onKeyDown={handleKeys} role="group" aria-label="Days, swipe or drag sideways to navigate">
        {days}
      </div>
      <p className="dd-hint">Swipe or drag dates sideways · tap a start day, then an end day</p>
      <div className="dd-foot">
        <div className="dd-sum" aria-live="polite">
          Selected range <b>{count === 1 ? formatDialDay(selection.start) : `${formatDialDay(selection.start)} – ${formatDialDay(selection.end)}`}</b>
          {' '}<span>({count} {count === 1 ? 'day' : 'days'})</span>
        </div>
        <div className="dd-btns">
          <button type="button" className="dd-reset" onClick={() => {
            setSelection({ start: todayNumber, end: todayNumber })
            setAnchor(null)
            goIndex(todayNumber - first - 3)
            onReset?.()
          }}>Reset</button>
          <button type="button" className="dd-apply" onClick={() => onApply?.({ start: dayIso(selection.start), end: dayIso(selection.end) })}>Apply</button>
        </div>
      </div>
    </section>
  )
}
