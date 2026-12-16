import React, { useState } from 'react'
import { useMatch } from './MatchContext'

// UNO "reverse" style mark: two arrows chasing each other on a tilted card.
export function ReverseIcon({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="5" y="2.5" width="14" height="19" rx="3" transform="rotate(18 12 12)" opacity=".28" />
      <path d="M8.2 9.2a4.6 4.6 0 0 1 7.6-1.7" />
      <path d="m15.9 4.9-.1 2.6-2.6-.1" />
      <path d="M15.8 14.8a4.6 4.6 0 0 1-7.6 1.7" />
      <path d="m8.1 19.1.1-2.6 2.6.1" />
    </svg>
  )
}

// The first pill of the top bar is a card with two faces: Mismatched (front) and Matched (back).
// The round reverse button flips the card (3D turn) and switches the whole app between the
// entries that did not match the bank statement and the pairs that did. Clicking the face opens
// that home page.
export default function FlipPill({ active, onOpen }) {
  const { mode, flip } = useMatch()
  const [spinning, setSpinning] = useState(false)
  const matched = mode === 'matched'
  const turn = () => {
    setSpinning(true)
    flip()
    window.setTimeout(() => setSpinning(false), 650)
  }
  return (
    <div className={`flip-pill ${matched ? 'is-matched' : ''} ${active ? 'active' : ''}`}>
      <div className="flip-card" aria-live="polite">
        <button type="button" className="flip-face front" onClick={onOpen} tabIndex={matched ? -1 : 0} aria-hidden={matched}>
          <i className="flip-dot" /> Mismatched
        </button>
        <button type="button" className="flip-face back" onClick={onOpen} tabIndex={matched ? 0 : -1} aria-hidden={!matched}>
          <i className="flip-dot" /> Matched
        </button>
      </div>
      <button type="button" className={`flip-btn ${spinning ? 'spin' : ''}`} onClick={turn}
        aria-label={matched ? 'Flip to the mismatched entries' : 'Flip to the matched entries'}
        title={matched ? 'Flip to Mismatched' : 'Flip to Matched'}>
        <ReverseIcon />
      </button>
    </div>
  )
}
