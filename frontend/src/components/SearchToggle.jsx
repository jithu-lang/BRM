import React, { useEffect, useRef, useState } from 'react'
import Icon, { ToolButton } from './Icons'

// A search icon that opens into a search box when clicked. The box stays open while it
// holds text; it closes again when emptied and left, or with Esc (which also clears it).
export default function SearchToggle({ value, onChange, placeholder = 'Search…', label = 'Search', inputClassName = '' }) {
  const [open, setOpen] = useState(Boolean(value))
  const input = useRef(null)
  const shown = open || Boolean(value)

  useEffect(() => { if (open) input.current?.focus() }, [open])

  if (!shown) return <ToolButton icon="search" label={label} onClick={() => setOpen(true)} />

  return (
    <label className="search-toggle">
      <Icon name="search" size={16} />
      <input
        ref={input}
        className={inputClassName}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        onChange={e => onChange(e.target.value)}
        onBlur={() => { if (!value) setOpen(false) }}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.stopPropagation(); onChange(''); setOpen(false) }
        }}
      />
      <button type="button" className="search-toggle-close" aria-label="Clear and close search"
        onMouseDown={e => e.preventDefault()} onClick={() => { onChange(''); setOpen(false) }}>×</button>
    </label>
  )
}
