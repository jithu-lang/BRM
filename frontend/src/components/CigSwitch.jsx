import React from 'react'

// Two toggle buttons. Pick one to see that table; keep both pressed to see them in one table.
const CIG_BUTTONS = [
  { key: 'without', label: 'Collection file' },
  { key: 'only', label: 'Cigarette file' },
]

export default function CigSwitch({ value, onChange, hint }) {
  const pressed = key => value === 'both' || value === key
  function toggle(key) {
    const next = { without: pressed('without'), only: pressed('only') }
    next[key] = !next[key]
    if (!next.without && !next.only) return // at least one table stays selected
    onChange(next.without && next.only ? 'both' : next.only ? 'only' : 'without')
  }
  return (
    <div className="mode-switch-row">
      <div className="mode-buttons" role="group" aria-label="Cigarette register entries">
        {CIG_BUTTONS.map(m => (
          <button key={m.key} type="button" aria-pressed={pressed(m.key)}
            className={`mode-btn ${pressed(m.key) ? 'active' : ''}`} onClick={() => toggle(m.key)}>{m.label}</button>
        ))}
      </div>
      <span className="switch-hint">{value === 'both' ? hint.both : value === 'only' ? hint.only : 'Select both files to see them in one table'}</span>
    </div>
  )
}
