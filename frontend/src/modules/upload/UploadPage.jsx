import React from 'react'
import DropZone from '../../components/DropZone'
import { FILE_ROLES } from '../../app/constants'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'

export default function UploadPage() {
  const { can } = useAuth()
  const {
    uploadLog,
    uploadedFiles,
    uploading,
    deletingUpload,
    reconciling,
    result,
    uploadedCount,
    allFilesUploaded,
    busy,
    reportStale,
    processFiles,
    deleteUpload,
    runReconcile,
  } = useReport()
  return (
    <>
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>Upload reconciliation files</h2>
            <p className="helper">Drop the source files in any order. The app reads transaction dates from each file, groups entries under those report dates, and shows each file under its own category straight away. Matching with the other files fills in as they are uploaded. One file may also hold several documents, one per tab or stacked in one sheet; each is recognised from its header row and saved under its own category. When the same document appears on several tabs (for example RAW and WITHOUT CIG), only one tab is imported (RAW when present).</p>
          </div>
          <span className={`completion-pill ${allFilesUploaded ? 'complete' : ''}`}>{uploadedCount} of 4</span>
        </div>

        {can.edit ? <DropZone disabled={uploading || busy} busyText={uploading ? 'Uploading and checking files…' : 'Reconciling…'} onFiles={processFiles} /> : <div className="notice warn">Your role can view reports but not upload files.</div>}

        {uploadLog.length > 0 && (
          <ul className="upload-log" aria-live="polite">
            {uploadLog.map(item => (
              <li key={item.id} className={`log-${item.status}`}>
                <span className="log-icon">{item.status === 'ok' ? '✓' : item.status === 'error' ? '✕' : '…'}</span>
                <span className="log-name">{item.name}</span>
                <span className="log-message">{item.message}</span>
              </li>
            ))}
          </ul>
        )}
        {reconciling && <p className="helper" style={{ marginBottom: 0 }}>Reconciling the uploaded files…</p>}
        {can.edit && uploadedCount > 0 && (!result || reportStale) && !busy && !uploading && (
          <button type="button" className="primary" onClick={() => runReconcile('reconcile-four-files', false)}>
            Reconcile this date
          </button>
        )}
        {!allFilesUploaded && uploadedCount > 0 && !uploading && (
          <p className="helper" style={{ marginBottom: 0 }}>
            Not uploaded yet (matches that need them show as Pending): {FILE_ROLES.filter(r => !uploadedFiles[r.key]).map(r => r.label).join(', ')}.
          </p>
        )}
      </section>

      <section className="panel">
        <div className="section-heading"><div><h2>Uploaded documents</h2><p className="helper">Delete removes that file and clears reports built from it. Other source files for the affected dates stay available.</p></div></div>
        <div className="uploaded-list">
          {FILE_ROLES.map((role, i) => {
            const up = uploadedFiles[role.key]
            return (
              <div className={`uploaded-file ${up ? 'uploaded' : 'waiting'}`} key={role.key}>
                <div className="file-status-icon">{up ? '✓' : i + 1}</div>
                <div className="uploaded-file-details">
                  <span className="uploaded-role">{role.label}</span>
                  <strong>{up?.filename || 'Awaiting upload'}</strong>
                  {up && <small>{(up.file_size / 1024).toFixed(1)} KB</small>}
                </div>
                <span className={`status-label ${up ? 'status-done' : 'status-pending'}`}>{up ? 'Uploaded' : 'Pending'}</span>
                {up && can.admin && <button type="button" className="delete-upload" title={`Delete ${role.label} and clear reports built from it`} aria-label={`Delete ${role.label}`} disabled={uploading || busy || Boolean(deletingUpload)} onClick={() => deleteUpload(up.upload_id)}>
                  {deletingUpload === up.upload_id ? 'Deleting…' : 'Delete'}
                </button>}
              </div>
            )
          })}
        </div>
      </section>
    </>
  )
}
