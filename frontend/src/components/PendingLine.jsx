import React from 'react'

// "before → after · unsaved" inside an edited cell (staged edits). No provider import, so the table
// cell helpers can use it without a circular import.
export function PendingLine({ change }) {
  if (!change) return null
  return (
    <span className="pending-line" title={`Not saved yet: ${change.field} ${change.before || '—'} → ${change.after}`}>
      <s>{change.before || '—'}</s> → <b>{change.after}</b> <em>unsaved</em>
    </span>
  )
}
