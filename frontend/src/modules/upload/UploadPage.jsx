import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ACCOUNT_FILE_ROLES, FILE_ROLES } from '../../app/constants'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { formatDay, formatStamp } from '../../lib/dates'
import UploadTracker from './UploadTracker'

// Upload Files page: the upload tracker (also the upload area) and the uploaded files of every date.
// The list loads in ONE request (/uploads/history) with the matched counts worked out on the server;
// it used to call /state once per report date, which loaded every full report and hit the rate limit.

const itemKey = (uploadId, date) => `${uploadId}|${String(date).slice(0, 10)}`
// Document types that feed the four-file reconciliation (the ones with a matched count).
const RECONCILED_ROLES = new Set(['collection_sheet', 'cig_receipt_sheet', 'challan_statement', 'bank_statement', 'tmb_bank_statement', 'hdfc_bank_statement'])

function saveBlob(blob, name) {
  const objectUrl = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000)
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


// Confirmation shown INSIDE the list container (over the list it belongs to), for the row delete
// button and for "Delete selected" in the toolbar.
function InPanelConfirm({ confirm, onAnswer }) {
  const noRef = useRef(null)
  useEffect(() => {
    noRef.current?.focus()
    const onKeyDown = event => { if (event.key === 'Escape') onAnswer(false) }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onAnswer])
  return (
    <div className="history-confirm-layer" onMouseDown={event => { if (event.target === event.currentTarget) onAnswer(false) }}>
      <div className="history-confirm" role="alertdialog" aria-modal="true" aria-labelledby="history-confirm-title" aria-describedby="history-confirm-text">
        <h4 id="history-confirm-title">{confirm.title}</h4>
        <p id="history-confirm-text">{confirm.message}</p>
        {confirm.items.length > 1 && (
          <ul className="history-confirm-list">
            {confirm.items.slice(0, 6).map(item => <li key={item.key}>{formatDay(item.date, false)} · {item.label}</li>)}
            {confirm.items.length > 6 && <li>…and {confirm.items.length - 6} more</li>}
          </ul>
        )}
        <div className="history-confirm-actions">
          <button type="button" className="secondary" ref={noRef} onClick={() => onAnswer(false)}>No</button>
          <button type="button" className="danger" onClick={() => onAnswer(true)}>Yes, delete</button>
        </div>
      </div>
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
  onDownloadMany,
  onDeleteMany,
  viewingKey,
  downloadingKey,
  deletingUpload,
  canDelete,
  uploading,
  busy,
}) {
  const scrollContainerRef = useRef(null)
  const [selected, setSelected] = useState(() => new Set())
  const [confirm, setConfirm] = useState(null)

  // One line per (date, uploaded file): EVERY upload of these document types, the current one and
  // older ones a later upload replaced or merged into (marked "Older version").
  const items = useMemo(() => history.flatMap(item => {
    const byRole = new Map(roles.map(role => [role.key, role]))
    const files = Array.isArray(item.files) && item.files.length
      ? item.files
      : Object.entries(item.uploads || {}).map(([role, file]) => ({ ...file, role, current: true }))
    const seen = new Set()
    return files.filter(file => file?.upload_id && byRole.has(file.role)).map(file => {
      const key = itemKey(file.upload_id, item.date)
      if (seen.has(key)) return null
      seen.add(key)
      const role = byRole.get(file.role)
      return {
        key, date: item.date, role, file, current: file.current !== false,
        label: `${getDateDay(item.date)} ${role.label}`,
        originalName: file.file_name || file.filename || role.label,
        uploadedAt: file.uploaded_at,
        matchedCounts: RECONCILED_ROLES.has(file.role) && file.current !== false ? item.matchedCounts : null,
      }
    }).filter(Boolean)
  }), [history, roles])

  // Forget selections whose line is gone (deleted, or hidden by the date filter).
  useEffect(() => {
    setSelected(prev => {
      const present = new Set(items.map(item => item.key))
      const next = new Set([...prev].filter(key => present.has(key)))
      return next.size === prev.size ? prev : next
    })
  }, [items])

  useEffect(() => {
    if (loading) return undefined
    const frameId = window.requestAnimationFrame(() => {
      const container = scrollContainerRef.current
      const selectedRow = container?.querySelector('tr.history-date-selected')
      if (!container || !selectedRow) return
      const containerRect = container.getBoundingClientRect()
      const rowRect = selectedRow.getBoundingClientRect()
      const targetTop = container.scrollTop + rowRect.top - containerRect.top - (container.clientHeight - rowRect.height) / 2
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
    })
    return () => window.cancelAnimationFrame(frameId)
  }, [selectedDate, history, loading])

  const chosen = items.filter(item => selected.has(item.key))
  const allChosen = items.length > 0 && chosen.length === items.length
  const working = Boolean(deletingUpload) || Boolean(downloadingKey) || uploading || busy
  const toggle = key => setSelected(prev => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key); else next.add(key)
    return next
  })
  const toggleAll = () => setSelected(allChosen ? new Set() : new Set(items.map(item => item.key)))

  function askDelete(list) {
    if (!list.length) return
    setConfirm({
      items: list,
      title: list.length === 1 ? 'Delete uploaded records?' : `Delete ${list.length} uploaded files?`,
      message: list.length === 1
        ? `Delete the ${list[0].role.label} records for ${formatDay(list[0].date, false)}? Saved reconciliations of that date are cleared.`
        : `Delete the records of the ${list.length} selected files for their dates? Saved reconciliations of those dates are cleared.`,
    })
  }

  async function answer(yes) {
    const list = confirm?.items || []
    setConfirm(null)
    if (!yes || !list.length) return
    const done = await onDeleteMany(list)
    if (done) setSelected(prev => new Set([...prev].filter(key => !list.some(item => item.key === key))))
  }

  return (
    <section className="upload-history-panel">
      <div className="history-panel-head">
        <h3>{title}</h3>
        {items.length > 0 && (
          <div className="history-toolbar" aria-label={`${title}: selected files`}>
            <span className="history-selected-count">{chosen.length ? `${chosen.length} selected` : `${items.length} files`}</span>
            <button type="button" className="history-tool-button" disabled={!chosen.length || working}
              onClick={() => onDownloadMany(chosen)} title="Download the selected files (one .zip)">
              <HistoryActionIcon name="download" /> {downloadingKey === 'bulk' ? 'Preparing…' : 'Download'}
            </button>
            {canDelete && (
              <button type="button" className="history-tool-button danger-tool" disabled={!chosen.length || working || Boolean(viewingKey)}
                onClick={() => askDelete(chosen)} title="Delete the selected files' records for their dates">
                <HistoryActionIcon name="delete" /> {deletingUpload === 'bulk' ? 'Deleting…' : 'Delete'}
              </button>
            )}
            {chosen.length > 0 && <button type="button" className="history-clear-selection" onClick={() => setSelected(new Set())}>Clear</button>}
          </div>
        )}
      </div>

      <div className="history-list-container">
        {loading ? (
          <p className="helper">Loading uploaded files…</p>
        ) : items.length === 0 ? (
          <p className="helper">No uploaded files found.</p>
        ) : (
          <div className="upload-history-scroll" ref={scrollContainerRef}>
            <table className="upload-history-table">
              <thead>
                <tr>
                  <th className="history-check">
                    <input type="checkbox" checked={allChosen} aria-label={`Select all ${title} files`}
                      ref={el => { if (el) el.indeterminate = chosen.length > 0 && !allChosen }}
                      onChange={toggleAll} />
                  </th>
                  <th>Date</th>
                  <th>File</th>
                  <th>Matched</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map(item => {
                  const { file, role, date } = item
                  const actionKey = `${file.upload_id}-${date}`
                  const isSelectedDate = String(date).slice(0, 10) === String(selectedDate || '').slice(0, 10)
                  return (
                    <tr key={item.key} className={[isSelectedDate ? 'history-date-selected' : '', selected.has(item.key) ? 'history-row-checked' : '', item.current ? '' : 'history-row-older'].join(' ').trim()}>
                      <td className="history-check">
                        <input type="checkbox" checked={selected.has(item.key)} onChange={() => toggle(item.key)}
                          aria-label={`Select ${item.label} for ${formatDay(date, false)}`} />
                      </td>
                      <td className="history-date">{formatDay(date, false)}</td>
                      <td>
                        <div className="history-file">
                          <button type="button" className="history-file-name" onClick={() => onView(file, date, role)}
                            disabled={Boolean(viewingKey) || Boolean(deletingUpload)} title="Click to view uploaded records">
                            {item.label}
                          </button>
                          <small>Original upload: {item.originalName}{item.uploadedAt ? ` · uploaded ${formatStamp(item.uploadedAt)}` : ''}</small>
                        </div>
                      </td>
                      <td>
                        {!item.current
                          ? <span className="history-pending" title="A later upload replaced or merged into this file for this date">Older version</span>
                          : !RECONCILED_ROLES.has(role.key)
                            ? <span className="history-pending">Shown in its module</span>
                            : !item.matchedCounts
                              ? <span className="history-pending">Not reconciled</span>
                              : <span className="history-percentage">{item.matchedCounts.matched} / {item.matchedCounts.total}</span>}
                      </td>
                      <td>
                        <div className="history-actions">
                          <button type="button" className="history-icon-button"
                            title={downloadingKey === actionKey ? 'Preparing download…' : 'Download Excel'}
                            aria-label={`Download ${item.label}`} onClick={() => onDownload(file, date, role)}
                            disabled={Boolean(downloadingKey) || Boolean(deletingUpload)}>
                            <HistoryActionIcon name="download" />
                          </button>
                          {canDelete && (
                            <button type="button" className="history-icon-button history-delete-icon"
                              title={deletingUpload === file.upload_id ? 'Deleting…' : 'Delete records for this date'}
                              aria-label={`Delete ${item.label} for ${formatDay(date, false)}`}
                              onClick={() => askDelete([item])}
                              disabled={working || Boolean(viewingKey)}>
                              <HistoryActionIcon name="delete" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {confirm && <InPanelConfirm confirm={confirm} onAnswer={answer} />}
      </div>
    </section>
  )
}

// Tally Cheque in Hand workbooks: stored on their own (no business date), listed here as well.
function TallyUploads({ version, canDelete }) {
  const [items, setItems] = useState([])
  const [state, setState] = useState({ loading: true, error: '', busy: '' })
  const [confirm, setConfirm] = useState(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const controller = new window.AbortController()
    apiFetch(`${API_BASE}/api/tally/uploads`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        setItems(Array.isArray(data) ? data : [])
        setState(prev => ({ ...prev, loading: false, error: '' }))
      })
      .catch(error => { if (error?.name !== 'AbortError') setState(prev => ({ ...prev, loading: false, error: error?.message || 'Could not load the Tally uploads.' })) })
    return () => controller.abort()
  }, [version, tick])

  async function download(item) {
    setState(prev => ({ ...prev, busy: `dl-${item.id}`, error: '' }))
    try {
      const response = await apiFetch(`${API_BASE}/api/tally/uploads/${item.id}/download`, { cache: 'no-store' })
      if (!response.ok) { const { rawText, data } = await parseResponse(response); throw new Error(describeError(data, rawText, response.status)) }
      saveBlob(await response.blob(), item.filename || `tally_${item.id}.xlsx`)
    } catch (error) { setState(prev => ({ ...prev, error: error?.message || 'Could not download the Tally workbook.' })) }
    finally { setState(prev => ({ ...prev, busy: '' })) }
  }

  async function remove(item) {
    setConfirm(null)
    setState(prev => ({ ...prev, busy: `rm-${item.id}`, error: '' }))
    try {
      const response = await apiFetch(`${API_BASE}/api/tally/uploads/${item.id}`, { method: 'DELETE', cache: 'no-store' })
      if (!response.ok) { const { rawText, data } = await parseResponse(response); throw new Error(describeError(data, rawText, response.status)) }
      setTick(t => t + 1)
    } catch (error) { setState(prev => ({ ...prev, error: error?.message || 'Could not delete the Tally workbook.' })) }
    finally { setState(prev => ({ ...prev, busy: '' })) }
  }

  return (
    <section className="upload-history-panel tally-history-panel">
      <div className="history-panel-head"><h3>Tally workbooks</h3><span className="history-selected-count">{items.length} files</span></div>
      <div className="history-list-container">
        {state.loading ? <p className="helper">Loading Tally uploads…</p> : !items.length ? <p className="helper">No Tally workbooks uploaded.</p> : (
          <div className="upload-history-scroll">
            <table className="upload-history-table">
              <thead><tr><th>Uploaded</th><th>File</th><th>Sheets</th><th>Actions</th></tr></thead>
              <tbody>
                {items.map(item => {
                  const sheets = Array.isArray(item.sheets) ? item.sheets : []
                  const transactions = sheets.reduce((total, sheet) => total + Number(sheet.transaction_count || 0), 0)
                  return (
                    <tr key={item.id}>
                      <td className="history-date">{item.uploaded_at ? formatStamp(item.uploaded_at) : '—'}</td>
                      <td><div className="history-file"><strong>{item.filename}</strong><small>{transactions.toLocaleString('en-IN')} transactions</small></div></td>
                      <td>{sheets.length}</td>
                      <td>
                        <div className="history-actions">
                          <button type="button" className="history-icon-button" title="Download workbook" aria-label={`Download ${item.filename}`} disabled={Boolean(state.busy)} onClick={() => download(item)}><HistoryActionIcon name="download" /></button>
                          {canDelete && <button type="button" className="history-icon-button history-delete-icon" title="Delete this Tally upload" aria-label={`Delete ${item.filename}`} disabled={Boolean(state.busy)} onClick={() => setConfirm(item)}><HistoryActionIcon name="delete" /></button>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {confirm && (
          <InPanelConfirm
            confirm={{ title: 'Delete Tally workbook?', message: `Delete ${confirm.filename} and its extracted transactions?`, items: [] }}
            onAnswer={yes => (yes ? remove(confirm) : setConfirm(null))}
          />
        )}
      </div>
      {state.error && <div className="notice error upload-history-action-error">{state.error}</div>}
    </section>
  )
}

export default function UploadPage() {
  const { can } = useAuth()
  const historySectionRef = useRef(null)
  const {
    reportDate,
    changeDate,
    uploading,
    deletingUpload,
    busy,
    refreshDates,
    deleteUploads,
    dataVersion,
  } = useReport()

  function handleTrackerDateChange(date) {
    changeDate(date)
    setTimeout(() => {
      historySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 150)
  }

  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [preview, setPreview] = useState(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [viewingKey, setViewingKey] = useState('')
  const [downloadingKey, setDownloadingKey] = useState('')
  const [historyActionError, setHistoryActionError] = useState('')


  // One request for every date (reloads after uploads, deletes and reconciles via dataVersion).
  useEffect(() => {
    const controller = new window.AbortController()
    setHistoryLoading(true)
    setHistoryError('')
    apiFetch(`${API_BASE}/api/bank-reconciliation/uploads/history`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        setHistory((data.dates || []).map(item => ({ date: item.date, uploads: item.uploads || {}, files: item.files || [], matchedCounts: item.matched_counts || null })))
      })
      .catch(error => {
        if (error?.name === 'AbortError') return
        setHistoryError(error?.message || 'Could not load the uploaded files.')
      })
      .finally(() => { if (!controller.signal.aborted) setHistoryLoading(false) })
    return () => controller.abort()
  }, [dataVersion, reloadTick])

  async function handleViewHistoryFile(file, date, role) {
    const actionKey = `${file.upload_id}-${date}`
    setViewingKey(actionKey)
    setPreviewError('')
    setPreview({
      upload_id: file.upload_id, date, file_name: file.file_name || file.filename || role.label,
      role_label: role.label, columns: [], rows: [], row_count: 0,
    })
    setPreviewLoading(true)
    try {
      const response = await apiFetch(
        `${API_BASE}/api/bank-reconciliation/uploads/${encodeURIComponent(file.upload_id)}/rows?date=${encodeURIComponent(date)}`,
        { cache: 'no-store' },
      )
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.detail || 'Could not load the uploaded records.')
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
        { cache: 'no-store' },
      )
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.detail || 'Could not download the uploaded records.')
      }
      const safeRole = role.label.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '')
      saveBlob(await response.blob(), `${String(date).slice(0, 10)}_${safeRole}.xlsx`)
    } catch (error) {
      setHistoryActionError(error.message || 'Could not download the uploaded records.')
    } finally {
      setDownloadingKey('')
    }
  }

  // Several selected files: one .zip with an Excel file per (file, date). One file: a plain .xlsx.
  async function handleDownloadMany(list) {
    if (list.length === 1) { await handleDownloadHistoryFile(list[0].file, list[0].date, list[0].role); return }
    setDownloadingKey('bulk')
    setHistoryActionError('')
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/uploads/bulk-download`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ items: list.map(item => ({ upload_id: item.file.upload_id, date: String(item.date).slice(0, 10) })) }),
      })
      if (!response.ok) {
        const { rawText, data } = await parseResponse(response)
        throw new Error(describeError(data, rawText, response.status))
      }
      saveBlob(await response.blob(), `uploaded_records_${list.length}_files.zip`)
    } catch (error) {
      setHistoryActionError(error.message || 'Could not download the selected files.')
    } finally {
      setDownloadingKey('')
    }
  }

  async function handleDeleteMany(list) {
    const result = await deleteUploads(list.map(item => ({ upload_id: item.file.upload_id, date: String(item.date).slice(0, 10) })))
    return Boolean(result)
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

  const collectionRoles = useMemo(() => [
    ...FILE_ROLES.filter(role => ['collection_sheet', 'cig_receipt_sheet'].includes(role.key)),
    ...ACCOUNT_FILE_ROLES.filter(role => ['tmb_receipt', 'hdfc_receipt'].includes(role.key)),
  ], [])
  const bankRoles = useMemo(() => [
    ...FILE_ROLES.filter(role => ['challan_statement', 'bank_statement'].includes(role.key)),
    ...ACCOUNT_FILE_ROLES.filter(role => ['tmb_bank_statement', 'hdfc_bank_statement'].includes(role.key)),
  ], [])

  const tableProps = {
    history: invalidDateRange ? [] : filteredHistory,
    loading: historyLoading,
    selectedDate: reportDate,
    onView: handleViewHistoryFile,
    onDownload: handleDownloadHistoryFile,
    onDownloadMany: handleDownloadMany,
    onDeleteMany: handleDeleteMany,
    viewingKey,
    downloadingKey,
    deletingUpload,
    canDelete: can.edit,
    uploading,
    busy,
  }

  return (
    <>
      <UploadTracker onDateSelect={handleTrackerDateChange} />

      <section ref={historySectionRef} className="panel uploaded-history-section">
        <div className="section-heading">
          <div>
            <h2>Uploaded files by date</h2>
            <p className="helper">
              View the uploaded files and matched entry counts for every report date. Tick files to download or delete several at once.
            </p>
          </div>
          <button type="button" className="secondary history-refresh" onClick={() => { refreshDates(); setReloadTick(t => t + 1) }}>
            Refresh
          </button>
        </div>

        <div className="upload-history-filter" aria-label="Filter uploaded files by date">
          <strong className="upload-history-filter-title">Filter reports by date</strong>
          <label className="upload-history-date-field">
            <span>From</span>
            <input type="date" value={fromDate} max={toDate || undefined} onChange={event => setFromDate(event.target.value)} />
          </label>
          <label className="upload-history-date-field">
            <span>To</span>
            <input type="date" value={toDate} min={fromDate || undefined} onChange={event => setToDate(event.target.value)} />
          </label>
          <button type="button" className="upload-history-clear" onClick={() => { setFromDate(''); setToDate('') }} disabled={!fromDate && !toDate}>
            Clear
          </button>
          <span className="upload-history-count">
            {invalidDateRange ? 'Choose a valid date range' : `Showing ${showingDateCount} report ${showingDateCount === 1 ? 'date' : 'dates'}`}
          </span>
        </div>

        {historyError && <div className="notice error upload-history-action-error">{historyError}</div>}
        <div className="upload-history-grid">
          <HistoryTable title="Collection & Receipt Details" roles={collectionRoles} {...tableProps} />
          <HistoryTable title="Bank Statement & Challan Details" roles={bankRoles} {...tableProps} />
        </div>
        <TallyUploads version={dataVersion} canDelete={can.edit} />
        {historyActionError && <div className="notice error upload-history-action-error">{historyActionError}</div>}
      </section>
      {preview && (
        <HistoryPreviewDialog
          preview={preview}
          loading={previewLoading}
          error={previewError}
          onDownload={handleDownloadHistoryFile}
          downloading={downloadingKey === `${preview.upload_id}-${preview.date}`}
          onClose={() => { setPreview(null); setPreviewError('') }}
        />
      )}
    </>
  )
}
