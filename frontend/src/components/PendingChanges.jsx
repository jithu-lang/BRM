import React, { useEffect, useState } from 'react'
import { useReport } from '../app/ReportProvider'
import { formatDay } from '../lib/dates'

export { PendingLine } from './PendingLine'

// Staged edits (see ReportProvider: stageEdit / undoStaged / saveStagedEdits).
//
// PendingChangesPopup  fixed at the bottom right of every page while there are unsaved changes:
//                      the change just made is highlighted (before → after), with Undo (Ctrl+Z),
//                      Redo (Ctrl+Y), Discard and Save changes (Ctrl+S).
// SaveChangesButton    the Save button placed next to the edit buttons of each module.
// PendingLine          the "before → after" line drawn inside an edited cell.

export function SaveChangesButton() {
  const { effectiveEdits, saveStagedEdits, savingEdits, busy, uploading } = useReport()
  const count = effectiveEdits.size
  return (
    <button type="button" className={`save-changes ${count ? 'has-changes' : ''}`} disabled={!count || savingEdits || busy || uploading}
      onClick={saveStagedEdits} title={count ? 'Store the staged changes (Ctrl+S)' : 'No unsaved changes'}>
      {savingEdits ? 'Saving…' : `💾 Save changes${count ? ` (${count})` : ''}`}
    </button>
  )
}

export default function PendingChangesPopup() {
  const {
    effectiveEdits, pendingEdits, redoStack, lastStaged, setLastStaged, undoStaged, redoStaged, discardStaged,
    saveStagedEdits, savingEdits, busy, uploading,
  } = useReport()
  const [flash, setFlash] = useState(false)
  const changes = [...effectiveEdits.values()]

  // Pulse the popup each time a change is staged or undone, so it is noticed.
  useEffect(() => {
    if (!lastStaged) return undefined
    setFlash(true)
    const timer = window.setTimeout(() => setFlash(false), 1400)
    return () => window.clearTimeout(timer)
  }, [lastStaged])

  if (!pendingEdits.length && !redoStack.length) return null
  const latest = lastStaged && !lastStaged.undone ? effectiveEdits.get(lastStaged.key) : null

  return (
    <aside className={`pending-popup ${flash ? 'flash' : ''}`} role="status" aria-live="polite" aria-label="Unsaved changes">
      <header>
        <strong>{changes.length ? `${changes.length} unsaved ${changes.length === 1 ? 'change' : 'changes'}` : 'No unsaved changes'}</strong>
        <button type="button" className="pending-close" aria-label="Hide the highlight" onClick={() => setLastStaged(null)}>×</button>
      </header>
      {latest && (
        <div className="pending-latest">
          <span className="pending-kicker">Just changed · {latest.field}</span>
          <span className="pending-entry">{latest.label}{latest.day ? ` · ${formatDay(latest.day, false)}` : ''}</span>
          <span className="pending-diff"><s>{latest.before || '—'}</s><i>→</i><b>{latest.after}</b></span>
        </div>
      )}
      {lastStaged?.undone && <div className="pending-undone">Undid: {lastStaged.field} of {lastStaged.label} ({lastStaged.previous || '—'} restored)</div>}
      {changes.length > (latest ? 1 : 0) && (
        <ul className="pending-list">
          {changes.filter(change => change.key !== latest?.key).map(change => (
            <li key={change.key}><span>{change.label}</span><span><s>{change.before || '—'}</s> → <b>{change.after}</b></span></li>
          ))}
        </ul>
      )}
      <div className="pending-actions">
        <button type="button" className="secondary" onClick={undoStaged} disabled={!pendingEdits.length || savingEdits}>↶ Undo <kbd>Ctrl+Z</kbd></button>
        {redoStack.length > 0 && <button type="button" className="secondary" onClick={redoStaged} disabled={savingEdits}>↷ Redo <kbd>Ctrl+Y</kbd></button>}
        <button type="button" className="link-btn" onClick={discardStaged} disabled={savingEdits}>Discard</button>
        <button type="button" className="primary" onClick={saveStagedEdits} disabled={!changes.length || savingEdits || busy || uploading}>
          {savingEdits ? 'Saving…' : <>Save changes <kbd>Ctrl+S</kbd></>}
        </button>
      </div>
    </aside>
  )
}
