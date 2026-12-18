import React from 'react'
import { useMatch } from './MatchContext'

// Mismatch / Match / Excess-Shortage: which face of the Compare module is shown (in the top bar).
const FACES = [
  { key: 'mismatched', label: 'Mismatch', tone: 'bad', tip: 'Entries and bank lines not matched yet — click one to find its match' },
  { key: 'matched', label: 'Match', tone: 'ok', tip: 'Matched pairs, row by row: entry ⇄ bank line' },
  { key: 'shortage', label: 'Excess / Shortage', tone: 'warn', tip: 'Same reference, different amount' },
]

export default function FaceSwitch() {
  const { mode, setMode } = useMatch()
  return (
    <div className="face-switch" role="tablist" aria-label="Show">
      {FACES.map(f => (
        <button key={f.key} type="button" role="tab" aria-selected={mode === f.key} data-tip={f.tip}
          className={`fs-${f.tone} ${mode === f.key ? 'active' : ''}`} onClick={() => setMode(f.key)}>
          <i className="fs-dot" />{f.label}
        </button>
      ))}
    </div>
  )
}
