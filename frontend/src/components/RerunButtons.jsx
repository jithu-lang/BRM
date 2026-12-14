import React from 'react'
import { useAuth } from '../auth/AuthProvider'
import { useReport } from '../app/ReportProvider'

// The rerun buttons (one place per module). "Rerun this date" needs any two of the four documents
// for the date; it also runs by itself after new documents are uploaded. "Rerun all dates" checks
// every carry forward entry of every date (admin).
export default function RerunButtons() {
  const { can } = useAuth()
  const {
    busy, uploading, rerunFilesUploaded, rerunHint, rerunning, rerunningAll, allTotal, deletingEntry,
    runReconcile, rerunAll, rangeActive, uploadedCount,
  } = useReport()
  if (!can.edit) return null
  return (
    <div className="rerun-group" role="group" aria-label="Rerun">
      <button type="button" className="rerun rerun-danger" title={rerunHint}
        disabled={busy || uploading || !rerunFilesUploaded || deletingEntry}
        onClick={() => runReconcile('rerun-carry-forward', true)}>
        {rerunning ? 'Rerunning…' : '↻ Rerun this date'}
      </button>
      {can.admin && (
        <button type="button" className="rerun rerun-danger" title="Re-check every carry forward entry of every date"
          disabled={busy || uploading || !allTotal || deletingEntry} onClick={rerunAll}>
          {rerunningAll ? 'Rerunning all…' : '↻ Rerun all dates'}
        </button>
      )}
      {!rerunFilesUploaded && !rangeActive && <span className="rerun-hint">{uploadedCount}/4 documents · rerun needs 2</span>}
      {rangeActive && <span className="rerun-hint">Pick a single date to rerun</span>}
    </div>
  )
}
