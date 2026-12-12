import React, { useEffect, useRef, useState } from 'react'
import DropZone from '../../components/DropZone'
import { ACCOUNT_FILE_ROLES, FILE_ROLES } from '../../app/constants'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { API_BASE, apiFetch } from '../../api/client'
import { formatDay } from '../../lib/dates'
import { isUnmatched } from '../../lib/format'
import UploadTracker from './UploadTracker'

// Uses the same unique-document matching approach as the collection dashboard.

function getMatchedCounts(report) {
  const rows = report?.collection_details?.rows || []
  const documents = new Map()

  rows.forEach((row, index) => {
    const number = String(row.document_number ?? '').trim().toLowerCase()
    const customer = String(row.customer_code ?? row.customer_name ?? '').trim().toLowerCase()
    const key = number ? `${customer}::${number}` : `entry:${row.id ?? index}`

    const unmatched = row._cig
      ? (!row._cig.bank_matched && !row._cig.pending)
      : isUnmatched(row)

    const doc = documents.get(key) || { bad: false }
    if (unmatched) doc.bad = true
    documents.set(key, doc)
  })

  const total = documents.size
  if (!total) return null

  const matched = [...documents.values()].filter(doc => !doc.bad).length

  return { matched, total }
}



function getDateDay(date) {
  const value = String(date || '').slice(0, 10)
  const match = value.match(/^\d{4}-\d{2}-(\d{2})$/)

  if (match) {
    return match[1]
  }

  return formatDay(date, false).split(/\s+/)[0]
}

function HistoryActionIcon({ name }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: 'false',
  }

  if (name === 'view') {
    return (
      <svg {...common}>
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    )
  }

  if (name === 'download') {
    return (
      <svg {...common}>
        <path d="M12 3v12" />
        <path d="m7 10 5 5 5-5" />
        <path d="M5 21h14" />
      </svg>
    )
  }

  return (
    <svg {...common}>
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="m19 6-1 14H6L5 6" />
      <path d="M10 11v5M14 11v5" />
    </svg>
  )
}

function formatPreviewValue(value) {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function previewColumnLabel(column) {
  return String(column || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, character => character.toUpperCase())
}

function HistoryPreviewDialog({
  preview,
  loading,
  error,
  onClose,
  onDownload,
  downloading,
}) {
  useEffect(() => {
    const onKeyDown = event => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div
      className="modal-backdrop upload-preview-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section className="modal upload-preview-modal" role="dialog" aria-modal="true"
        aria-label={`${preview.role_label} preview`}>
        <div className="upload-preview-heading">
          <div>
            <h3>{preview.role_label} · {formatDay(preview.date, false)}</h3>
            <p className="helper">{preview.file_name}</p>
            {!loading && !error && (
              <p className="helper">{preview.row_count} records for this date</p>
            )}
          </div>
          <div className="upload-preview-heading-actions">
            <button
              type="button"
              className="history-icon-button"
              title={downloading ? 'Preparing download…' : 'Download Excel'}
              aria-label="Download previewed file"
              onClick={() =>
                onDownload(
                  {
                    upload_id: preview.upload_id,
                    file_name: preview.file_name,
                  },
                  preview.date,
                  { label: preview.role_label }
                )
              }
              disabled={loading || Boolean(error) || downloading}
            >
              <HistoryActionIcon name="download" />
            </button>

            <button
              type="button"
              className="secondary upload-preview-close"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>

        {loading ? (
          <p className="helper">Loading records…</p>
        ) : error ? (
          <div className="notice error">{error}</div>
        ) : preview.rows?.length ? (
          <div className="upload-preview-table-wrap">
            <table className="upload-preview-table">
              <thead>
                <tr>
                  {preview.columns.map(column => (
                    <th key={column}>{previewColumnLabel(column)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row, index) => (
                  <tr key={`${preview.upload_id}-${index}`}>
                    {preview.columns.map(column => (
                      <td key={column}>{formatPreviewValue(row[column])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="helper">No records found for this date.</p>
        )}
      </section>
    </div>
  )
}

function HistoryTable({
  title,
  roles,
  history,
  loading,
  selectedDate,
  onView,
  onDownload,
  onDelete,
  viewingKey,
  downloadingKey,
  deletingUpload,
  canDelete,
  uploading,
  busy,
}) {
    const scrollContainerRef = useRef(null)

    
    useEffect(() => {
      if (loading) return

      const frameId = window.requestAnimationFrame(() => {
        const container = scrollContainerRef.current
        if (!container) return

        const selectedRow = container.querySelector('tr.history-date-selected')
        if (!selectedRow) return

        const containerRect = container.getBoundingClientRect()
        const rowRect = selectedRow.getBoundingClientRect()

        const targetTop =
          container.scrollTop +
          rowRect.top -
          containerRect.top -
          (container.clientHeight - rowRect.height) / 2

        container.scrollTo({
          top: Math.max(0, targetTop),
          behavior: 'smooth',
        })
      })

      return () => window.cancelAnimationFrame(frameId)
    }, [selectedDate, history, loading])

  return (
    <section className="upload-history-panel">
      <h3>{title}</h3>

      {loading ? (
        <p className="helper">Loading uploaded files…</p>
      ) : history.length === 0 ? (
        <p className="helper">No uploaded files found.</p>
      ) : (
        <div className="upload-history-scroll"
             ref={scrollContainerRef}
        >
          <table className="upload-history-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>File</th>
                <th>Matched</th>
                <th>Actions</th>
              </tr>
            </thead>

            <tbody>
              {history.flatMap(item =>
                roles.map(role => {
                  const file = item.uploads?.[role.key]
                  if (!file) return null

                  const originalName =
                    file.file_name ||
                    file.filename ||
                    role.label

                  const displayName =
                    `${getDateDay(item.date)} ${role.label}`
                  const actionKey = `${file.upload_id}-${item.date}`

                  return (
                    <tr
                      key={`${item.date}-${role.key}`}
                      className={
                        String(item.date).slice(0, 10) === String(selectedDate || '').slice(0, 10)
                          ? 'history-date-selected'
                          : ''
                      }
                    >
                      <td className="history-date">
                        {formatDay(item.date, false)}
                      </td>

                      <td>
                        <div className="history-file">
                          <button
                            type="button"
                            className="history-file-name"
                            onClick={() => onView(file, item.date, role)}
                            disabled={!file.upload_id || Boolean(viewingKey) || Boolean(deletingUpload)}
                            title="Click to view uploaded records"
                          >
                            {displayName}
                          </button>
                          <small>
                            Original upload: {originalName}
                          </small>
                        </div>
                      </td>

                      <td>
                        {!item.matchedCounts ? (
                          <span className="history-pending">
                            Not reconciled
                          </span>
                        ) : (
                          <span className="history-percentage">
                            {item.matchedCounts.matched} / {item.matchedCounts.total}
                          </span>
                        )}
                      </td>

                      <td>
                        <div className="history-actions">
                          
                          <button
                            type="button"
                            className="history-icon-button"
                            title={downloadingKey === actionKey ? 'Preparing download…' : 'Download Excel'}
                            aria-label={`Download ${displayName}`}
                            onClick={() => onDownload(file, item.date, role)}
                            disabled={!file.upload_id || Boolean(downloadingKey) || Boolean(deletingUpload)}
                          >
                            <HistoryActionIcon name="download" />
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              className="history-icon-button history-delete-icon"
                              title={deletingUpload === file.upload_id ? 'Deleting…' : 'Delete records for this date'}
                              aria-label={`Delete ${displayName} for ${formatDay(item.date, false)}`}
                              onClick={() => onDelete(file, item.date)}
                              disabled={!file.upload_id || Boolean(deletingUpload) || Boolean(viewingKey) || Boolean(downloadingKey) || uploading || busy}
                            >
                              <HistoryActionIcon name="delete" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}


export default function UploadPage() {
  const { can } = useAuth()
  const historySectionRef = useRef(null)
  const {
    dates,
    reportDate,
    changeDate,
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
    refreshDates,
  } = useReport()
  function handleTrackerDateChange(date) {
  changeDate(date)

  setTimeout(() => {
    historySectionRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    })
  }, 150)
}

  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [preview, setPreview] = useState(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [viewingKey, setViewingKey] = useState('')
  const [downloadingKey, setDownloadingKey] = useState('')
  const [historyActionError, setHistoryActionError] = useState('')
  const [tallyUploading, setTallyUploading] = useState(false)
  const [tallyUploadMessage, setTallyUploadMessage] = useState('')
  const [tallyUploadError, setTallyUploadError] = useState('')


  useEffect(() => {
    let cancelled = false

    async function loadHistory() {
      setHistoryLoading(true)

      try {
        const days = [...new Set(
          (dates || [])
            .map(item => typeof item === 'string' ? item : item?.date || item?.report_date)
            .filter(Boolean)
        )].sort((a, b) => b.localeCompare(a))

        const records = await Promise.all(
          days.map(async date => {
            const response = await apiFetch(
              `${API_BASE}/api/bank-reconciliation/state?date=${encodeURIComponent(date)}`,
              { cache: 'no-store' }
            )

            if (!response.ok) return null

            const data = await response.json()
            const report = data.report || null

            return {
              date,
              uploads: data.uploads || {},
              matchedCounts: report ? getMatchedCounts(report) : null,
            }
          })
        )

        if (!cancelled) setHistory(records.filter(Boolean))
      } catch (error) {
        console.error('Could not load uploaded-file history:', error)
        if (!cancelled) setHistory([])
      } finally {
        if (!cancelled) setHistoryLoading(false)
      }
    }

    loadHistory()

    return () => {
      cancelled = true
    }
  }, [dates])

  async function handleViewHistoryFile(file, date, role) {
    const actionKey = `${file.upload_id}-${date}`
    setViewingKey(actionKey)
    setPreviewError('')
    setPreview({
      upload_id: file.upload_id,
      date,
      file_name: file.file_name || file.filename || role.label,
      role_label: role.label,
      columns: [],
      rows: [],
      row_count: 0,
    })
    setPreviewLoading(true)

    try {
      const response = await apiFetch(
        `${API_BASE}/api/bank-reconciliation/uploads/${encodeURIComponent(file.upload_id)}/rows?date=${encodeURIComponent(date)}`,
        { cache: 'no-store' }
      )
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.detail || 'Could not load the uploaded records.')
      }
      setPreview({ ...data, role_label: role.label })
    } catch (error) {
      setPreviewError(error.message || 'Could not load the uploaded records.')
    } finally {
      setPreviewLoading(false)
      setViewingKey('')
    }
  }

  async function handleDownloadHistoryFile(file, date, role) {
    const actionKey = `${file.upload_id}-${date}`
    setDownloadingKey(actionKey)
    setHistoryActionError('')

    try {
      const response = await apiFetch(
        `${API_BASE}/api/bank-reconciliation/uploads/${encodeURIComponent(file.upload_id)}/download?date=${encodeURIComponent(date)}`,
        { cache: 'no-store' }
      )
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.detail || 'Could not download the uploaded records.')
      }

      const blob = await response.blob()
      const objectUrl = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      const safeRole = role.label.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')
      link.href = objectUrl
      link.download = `${String(date).slice(0, 10)}_${safeRole}.xlsx`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000)
    } catch (error) {
      setHistoryActionError(error.message || 'Could not download the uploaded records.')
    } finally {
      setDownloadingKey('')
    }
  }

  async function handleTallyUpload(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    if (!/\.xlsx?$/i.test(file.name)) {
      setTallyUploadError('Please select an Excel workbook (.xlsx or .xls).')
      return
    }

    setTallyUploading(true)
    setTallyUploadError('')
    setTallyUploadMessage('')

    try {
      const form = new FormData()
      form.append('file', file)

      const response = await apiFetch(`${API_BASE}/api/tally/uploads`, {
        method: 'POST',
        body: form,
        cache: 'no-store',
      })

      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.detail || 'Tally workbook upload failed.')
      }

      setTallyUploadMessage(
        `${file.name} uploaded successfully. Open Tally from the sidebar to view its transactions.`
      )
    } catch (error) {
      setTallyUploadError(error.message || 'Tally workbook upload failed.')
    } finally {
      setTallyUploading(false)
    }
  }

  // Apply one shared date range to both uploaded-file history panels.
  const filteredHistory = history.filter(item => {
    const date = String(item.date || '').slice(0, 10)
    if (fromDate && date < fromDate) return false
    if (toDate && date > toDate) return false
    return true
  })

  const showingDateCount = new Set(filteredHistory.map(item => String(item.date || '').slice(0, 10))).size
  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate)

  const collectionRoles = FILE_ROLES.filter(
    role => ['collection_sheet', 'cig_receipt_sheet'].includes(role.key)
  )

  const bankRoles = [
    ...FILE_ROLES.filter(role => role.key === 'challan_statement'),
    ...ACCOUNT_FILE_ROLES.filter(role => ['tmb_bank_statement', 'hdfc_bank_statement'].includes(role.key)),
  ]
  const waitingFor = FILE_ROLES.filter(role => role.key !== 'bank_statement' && !uploadedFiles[role.key])
    .map(role => role.label)
  if (!uploadedFiles.bank_statement) waitingFor.unshift('TMB or HDFC Bank Statement')

  return (
    <>
      <UploadTracker onDateSelect={handleTrackerDateChange} />
      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>Upload reconciliation files</h2>
            <p className="helper">
              Drop the source files in any order. The app reads transaction dates
              from each file, groups entries under those report dates, and shows
              each file under its own category straight away. Matching with the
              other files fills in as they are uploaded. One file may hold several
              documents across tabs or repeated header sections; all recognized
              records are imported under their own category.
            </p>
          </div>
          <span className={`completion-pill ${allFilesUploaded ? 'complete' : ''}`}>
            {uploadedCount} of 4
          </span>
        </div>

        {can.edit ? (
          <DropZone
            disabled={uploading || busy}
            busyText={uploading ? 'Uploading and checking files…' : 'Reconciling…'}
            onFiles={files => processFiles(files)}
          />
        ) : (
          <div className="notice warn">
            Your role can view reports but not upload files.
          </div>
        )}

        {uploadLog.length > 0 && (
          <ul className="upload-log" aria-live="polite">
            {uploadLog.map(item => (
              <li key={item.id} className={`log-${item.status}`}>
                <span className="log-icon">
                  {item.status === 'ok' ? '✓' : item.status === 'error' ? '✕' : '…'}
                </span>
                <span className="log-name">{item.name}</span>
                <span className="log-message">{item.message}</span>
              </li>
            ))}
          </ul>
        )}

        {reconciling && (
          <p className="helper" style={{ marginBottom: 0 }}>
            Reconciling the uploaded files…
          </p>
        )}

        {can.reconcile && uploadedCount > 0 && (!result || reportStale) && !busy && !uploading && (
          <button
            type="button"
            className="primary"
            onClick={() => runReconcile('reconcile-four-files', false)}
          >
            Reconcile this date
          </button>
        )}

        {!allFilesUploaded && uploadedCount > 0 && !uploading && (
          <p className="helper" style={{ marginBottom: 0 }}>
            Not uploaded yet (matches that need them show as Pending):{' '}
            {waitingFor.join(', ')}.
          </p>
        )}
      </section>

      <section className="panel">
        <div className="section-heading">
          <div>
            <h2>Upload Tally Cheque in Hand Book</h2>
            <p className="helper">
              Upload a Tally Excel workbook separately. Its transactions will
              appear in the Tally section and will not affect reconciliation.
            </p>
          </div>
        </div>

        {can.edit ? (
          <label className={`file-picker ${tallyUploading ? 'disabled' : ''}`}>
            <input
              type="file"
              accept=".xlsx,.xls"
              disabled={tallyUploading}
              onChange={handleTallyUpload}
            />
            <span className="file-icon">↑</span>
            <strong>
              {tallyUploading ? 'Uploading Tally workbook…' : 'Choose Tally Excel workbook'}
            </strong>
            <small>Cheque in Hand Book · XLSX or XLS</small>
          </label>
        ) : (
          <div className="notice warn">
            Your role can view Tally transactions but cannot upload workbooks.
          </div>
        )}

        {tallyUploadMessage && (
          <div className="notice success">{tallyUploadMessage}</div>
        )}
        {tallyUploadError && (
          <div className="notice error">{tallyUploadError}</div>
        )}
      </section>

      <section
        ref={historySectionRef}
        className="panel uploaded-history-section"
      >
        <div className="section-heading">
          <div>
            <h2>Uploaded files by date</h2>
            <p className="helper">
              View the uploaded files and matched entry counts for every report date.
            </p>
          </div>
          <button type="button" className="secondary history-refresh" onClick={refreshDates}>
            Refresh
          </button>
        </div>

        <div className="upload-history-filter" aria-label="Filter uploaded files by date">
          <strong className="upload-history-filter-title">Filter reports by date</strong>
          <label className="upload-history-date-field">
            <span>From</span>
            <input
              type="date"
              value={fromDate}
              max={toDate || undefined}
              onChange={event => setFromDate(event.target.value)}
            />
          </label>
          <label className="upload-history-date-field">
            <span>To</span>
            <input
              type="date"
              value={toDate}
              min={fromDate || undefined}
              onChange={event => setToDate(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="upload-history-clear"
            onClick={() => {
              setFromDate('')
              setToDate('')
            }}
            disabled={!fromDate && !toDate}
          >
            Clear
          </button>
          <span className="upload-history-count">
            {invalidDateRange
              ? 'Choose a valid date range'
              : `Showing ${showingDateCount} report ${showingDateCount === 1 ? 'date' : 'dates'}`}
          </span>
        </div>

        <div className="upload-history-grid">
          <HistoryTable
            title="Collection & Receipt Details"
            roles={collectionRoles}
            history={invalidDateRange ? [] : filteredHistory}
            loading={historyLoading}
            selectedDate={reportDate}
            onView={handleViewHistoryFile}
            onDownload={handleDownloadHistoryFile}
            onDelete={(file, date) => deleteUpload(file.upload_id, date)}
            viewingKey={viewingKey}
            downloadingKey={downloadingKey}
            deletingUpload={deletingUpload}
            canDelete={can.edit}
            uploading={uploading}
            busy={busy}
          />

          <HistoryTable
            title="Bank Statement & Challan Details"
            roles={bankRoles}
            history={invalidDateRange ? [] : filteredHistory}
            loading={historyLoading}
            selectedDate={reportDate}
            onView={handleViewHistoryFile}
            onDownload={handleDownloadHistoryFile}
            onDelete={(file, date) => deleteUpload(file.upload_id, date)}
            viewingKey={viewingKey}
            downloadingKey={downloadingKey}
            deletingUpload={deletingUpload}
            canDelete={can.edit}
            uploading={uploading}
            busy={busy}
          />
        </div>
        {historyActionError && (
          <div className="notice error upload-history-action-error">{historyActionError}</div>
        )}
      </section>
      {preview && (
        <HistoryPreviewDialog
          preview={preview}
          loading={previewLoading}
          error={previewError}
          onDownload={handleDownloadHistoryFile}
          downloading={downloadingKey === `${preview.upload_id}-${preview.date}`}
          onClose={() => {
            setPreview(null)
            setPreviewError('')
          }}
        />
      )}
    </>
  )
}
