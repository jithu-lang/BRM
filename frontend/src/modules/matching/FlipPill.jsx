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

export default function FlipPill({ active, onOpen }) {
  const { mode, setMode } = useMatch()
  const choose = next => {
    setMode(next)
    onOpen?.()
  }

  return (
    <div className={`flip-pill ${active ? 'active' : ''}`} role="group" aria-label="Entry status">
      <button type="button" className={`flip-face front${mode !== 'matched' ? ' selected' : ''}`}
        onClick={() => choose('mismatched')} aria-pressed={mode !== 'matched'}>
        <i className="flip-dot" /> Mismatched
      </button>
      <button type="button" className={`flip-face back${mode === 'matched' ? ' selected' : ''}`}
        onClick={() => choose('matched')} aria-pressed={mode === 'matched'}>
        <i className="flip-dot" /> Match
      </button>
    </div>
  )
}
