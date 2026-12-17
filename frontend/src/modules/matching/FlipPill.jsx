import React, { useEffect, useState } from 'react'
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

// The round button tosses the current status onto its other face.
export default function FlipPill({ active, onOpen }) {
  const { mode, flip } = useMatch()
  const [tossing, setTossing] = useState(false)
  const matched = mode === 'matched'

  useEffect(() => {
    if (!tossing) return undefined
    const timeout = window.setTimeout(() => setTossing(false), 600)
    return () => window.clearTimeout(timeout)
  }, [tossing])

  const turn = () => {
    if (tossing) return
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setTossing(true)
    flip()
  }
  return (
    <div className={`flip-pill ${matched ? 'is-matched' : ''} ${active ? 'active' : ''} ${tossing ? 'is-tossing' : ''}`}>
      <div className="flip-card" aria-live="polite" onAnimationEnd={() => setTossing(false)}>
        <button type="button" className="flip-face front" onClick={onOpen} tabIndex={matched ? -1 : 0} aria-hidden={matched}>
          <i className="flip-dot" /> Mismatched
        </button>
        <button type="button" className="flip-face back" onClick={onOpen} tabIndex={matched ? 0 : -1} aria-hidden={!matched}>
          <i className="flip-dot" /> Matched
        </button>
      </div>
      <button type="button" className="flip-btn" onClick={turn} aria-disabled={tossing || undefined}
        aria-label={matched ? 'Flip to the mismatched entries' : 'Flip to the matched entries'}
        title={matched ? 'Flip to Mismatched' : 'Flip to Matched'}>
        <ReverseIcon />
      </button>
    </div>
  )
}
