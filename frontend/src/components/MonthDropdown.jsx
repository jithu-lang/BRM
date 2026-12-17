import React, { useEffect, useRef } from 'react'

const formatMonth = new Intl.DateTimeFormat('en-IN', { month: 'long', timeZone: 'UTC' })
const months = Array.from({ length: 12 }, (_, index) => formatMonth.format(Date.UTC(2020, index, 1)))

export default function MonthDropdown({ month, onChange }) {
  const dropdown = useRef(null)
  const trigger = useRef(null)

  useEffect(() => {
    const closeOnOutside = event => {
      if (dropdown.current?.open && !dropdown.current.contains(event.target)) dropdown.current.open = false
    }
    document.addEventListener('pointerdown', closeOnOutside)
    return () => document.removeEventListener('pointerdown', closeOnOutside)
  }, [])

  function close() {
    dropdown.current.open = false
    trigger.current.focus()
  }

  return (
    <details className="month-dropdown" ref={dropdown}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return
        event.stopPropagation()
        close()
      }}>
      <summary ref={trigger} aria-label={`Month, ${months[month - 1]}`}>{months[month - 1]}</summary>
      <ul className="month-dropdown-list" aria-label="Choose month" onWheel={event => event.stopPropagation()}>
        {months.map((name, index) => (
          <li key={name}>
            <button type="button" aria-pressed={month === index + 1}
              onClick={() => { close(); onChange(index + 1) }}>{name}</button>
          </li>
        ))}
      </ul>
    </details>
  )
}
