import React, { useEffect, useRef, useState } from 'react'
import { formatDay } from '../lib/dates'

// Asked when an uploaded file repeats entries that are already stored for its dates.
// One card per document type in the file: what is in the file, what is stored now and how many
// entries repeat; then the two outcomes side by side with the resulting entry counts.
// "Use this answer for the other files" applies the choice to the rest of the upload batch.
export default function MergeDialog({ prompt, onAnswer }) {
  const { fileName, checks, remaining } = prompt
  const [applyAll, setApplyAll] = useState(false)
  const mergeRef = useRef(null)
  useEffect(() => {
    mergeRef.current?.focus()
    const onKey = e => { if (e.key === 'Escape') onAnswer({ choice: 'skip', applyAll: false }) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onAnswer])

  const n = value => Number(value || 0).toLocaleString('en-IN')
  const docs = checks.filter(check => check.existing_rows > 0)
  const totals = docs.reduce((acc, c) => ({
    stored: acc.stored + c.existing_rows, file: acc.file + c.new_rows, repeat: acc.repeat + c.duplicate_rows,
  }), { stored: 0, file: 0, repeat: 0 })
  const answer = choice => onAnswer({ choice, applyAll })

  return (
    <div className="modal-backdrop merge-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) answer('skip') }}>
      <div className="merge-dialog" role="dialog" aria-modal="true" aria-labelledby="merge-title">
        <header className="merge-head">
          <span className="merge-icon" aria-hidden="true">⧉</span>
          <div>
            <h3 id="merge-title">Some entries are already uploaded</h3>
            <p className="merge-file" title={fileName}>{fileName}</p>
          </div>
        </header>

        <div className="merge-docs">
          {docs.map(check => (
            <section key={`${check.role}-${check.sheet_name || ''}`} className="merge-doc">
              <div className="merge-doc-title">
                <b>{check.role_label}</b>
                <span>{check.dates.map(d => formatDay(d, false)).join(', ')}</span>
              </div>
              <div className="merge-stats">
                <div><strong>{n(check.new_rows)}</strong><span>in this file</span></div>
                <div className="repeat"><strong>{n(check.duplicate_rows)}</strong><span>already stored</span></div>
                <div className="new"><strong>{n(check.added_rows)}</strong><span>new</span></div>
                <div><strong>{n(check.existing_rows)}</strong><span>stored now</span></div>
              </div>
              {check.existing_files?.length > 0 && <p className="merge-from">Stored from: {check.existing_files.join(', ')}</p>}
            </section>
          ))}
        </div>

        <div className="merge-options">
          <button type="button" ref={mergeRef} className="merge-option recommended" onClick={() => answer('merge')}>
            <span className="merge-option-title">Merge <em>recommended</em></span>
            <span className="merge-option-text">Keep the stored entries and add the new ones. Repeated entries are kept once.</span>
            <span className="merge-option-result">Result: {n(totals.stored + totals.file - totals.repeat)} entries</span>
          </button>
          <button type="button" className="merge-option" onClick={() => answer('replace')}>
            <span className="merge-option-title">Replace</span>
            <span className="merge-option-text">Use this file’s entries alone for these dates. The stored entries stop being used for them.</span>
            <span className="merge-option-result">Result: {n(totals.file)} entries</span>
          </button>
        </div>

        <footer className="merge-foot">
          {remaining > 0 ? (
            <label className="merge-all"><input type="checkbox" checked={applyAll} onChange={e => setApplyAll(e.target.checked)} /> Use this answer for the other {remaining} {remaining === 1 ? 'file' : 'files'} in this upload</label>
          ) : <span />}
          <button type="button" className="merge-skip" onClick={() => answer('skip')}>Skip this file</button>
        </footer>
      </div>
    </div>
  )
}
