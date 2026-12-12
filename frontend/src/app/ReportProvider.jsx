import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { API_BASE, apiFetch, describeError } from '../api/client'
import { CARRY_COLUMNS } from '../components/collectionColumns'
import { DATELESS_VIEWS, FILE_ROLES, NAV } from './constants'
import { isUnmatched, safeNumber } from '../lib/format'
import { deleteColumn, editColumn } from '../components/EditEntryDialog'
import { formatDay, todayIso, validIso } from '../lib/dates'
import { useAuth } from '../auth/AuthProvider'
import { buildBankStatementColumns } from '../modules/bank/bankStatementColumns'

// The report of the selected date: state, actions (upload, reconcile, rerun, corrections) and
// derived table data. Pages read it with useReport().
function initialFromUrl() {
  try {
    const q = new URLSearchParams(window.location.search)
    const date = q.get('date')
    const view = q.get('view')
    return {
      date: validIso(date) ? date : todayIso(),
      view: NAV.some(n => n.key === view) ? view : 'upload',
    }
  } catch { return { date: todayIso(), view: 'upload' } }
}

const ReportCtx = createContext(null)
// Network errors only: the API client already waits and retries 429 (rate limit) responses.
const UPLOAD_MAX_RETRIES = 3

function wait(ms) { return new Promise(resolve => window.setTimeout(resolve, ms)) }

function retryAfterMs(response) {
  const value = response.headers.get('Retry-After')
  if (!value) return 0
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(value)
  return Number.isNaN(date) ? 0 : Math.max(0, date - Date.now())
}

export function ReportProvider({ children }) {
  const { can } = useAuth()
  const initial = useMemo(initialFromUrl, [])
  const [reportDate, setReportDate] = useState(initial.date) // the date the whole page is showing
  const [dates, setDates] = useState([]) // dates that have stored uploads / reports
  const [restoring, setRestoring] = useState(true)
  const [reconciledAt, setReconciledAt] = useState('')
  const [bankStatementCounts, setBankStatementCounts] = useState(null)
  const [selectedLocation, setSelectedLocation] = useState('')
  const [locationDocuments, setLocationDocuments] = useState(null)
  const loadSeq = useRef(0)
  const autoRunKey = useRef('')
  const dateRef = useRef(initial.date)
  const [view, setView] = useState(initial.view)
  const [uploadLog, setUploadLog] = useState([]) // result of each dropped file: { id, name, status, message }
  // Bumped after anything that changes stored uploads or reports (upload batch, delete, reconcile).
  // The upload tracker and the uploaded-files list reload on it, once per change.
  const [dataVersion, setDataVersion] = useState(0)
  const bumpData = useCallback(() => setDataVersion(v => v + 1), [])
  const batchRef = useRef(false) // true while an upload batch reconciles its dates
  const [uploadedFiles, setUploadedFiles] = useState({})
  const [uploading, setUploading] = useState(false)
  const [deletingUpload, setDeletingUpload] = useState('')
  const [deleteConfirmation, setDeleteConfirmation] = useState(null)
  const deleteConfirmationResolver = useRef(null)
  const [reconciling, setReconciling] = useState(false)
  const [rerunning, setRerunning] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null) // full reconcile response
  const [editing, setEditing] = useState(null) // carry forward row being corrected
  const [deletingEntry, setDeletingEntry] = useState(false)
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState('')
  // All carry forward (every report date)
  const [allCarry, setAllCarry] = useState(null)
  const [allCarryLoading, setAllCarryLoading] = useState(false)
  const [rerunningAll, setRerunningAll] = useState(false)

  const uploadedCount = FILE_ROLES.filter(r => uploadedFiles[r.key]?.upload_id).length
  const allFilesUploaded = uploadedCount === FILE_ROLES.length

// Current Date rerun requires Bank Statement, Collection and Receipt only.
  const rerunFilesUploaded = ['bank_statement', 'collection_sheet', 'cig_receipt_sheet']
    .every(key => Boolean(uploadedFiles[key]?.upload_id))

  const busy = reconciling || rerunning || rerunningAll
  // The saved report was built from other files than the ones now stored for this date.
  const reportStale = Boolean(result?.uploaded_files) && uploadedCount > 0 &&
    FILE_ROLES.some(r => (result.uploaded_files[r.key]?.upload_id || '') !== (uploadedFiles[r.key]?.upload_id || ''))

  function resetNotices() { setMessage(''); setError('') }

  function requestConfirmation(title, message, options = {}) {
    return new Promise(resolve => {
      deleteConfirmationResolver.current = resolve
      setDeleteConfirmation({
        title, message,
        noLabel: options.noLabel || 'No',
        yesLabel: options.yesLabel || 'Yes',
        yesClass: options.yesClass || 'primary',
      })
    })
  }

  function requestDeleteConfirmation(title, message) {
    return requestConfirmation(title, message, { yesLabel: 'Yes, delete', yesClass: 'danger' })
  }

  function resolveDeleteConfirmation(confirmed) {
    setDeleteConfirmation(null)
    const resolve = deleteConfirmationResolver.current
    deleteConfirmationResolver.current = null
    resolve?.(confirmed)
  }

  const refreshDates = useCallback(async () => {
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/dates`, { cache: 'no-store' })
      if (!response.ok) return
      const next = (await response.json()).dates || []
      // Same list -> keep the old array, so nothing that depends on `dates` reloads for nothing.
      setDates(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    } catch { /* the date list is a convenience; ignore */ }
  }, [])

  // Load everything stored for a date: its uploads and its saved report. Only the
  // upload form (chosen file / document type) starts fresh; results come back as saved.
  const loadDate = useCallback(async (day) => {
    const seq = ++loadSeq.current
    setRestoring(true)
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/state?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`Could not load ${day} (HTTP ${response.status}).`)
      const data = await response.json()
      if (seq !== loadSeq.current) return // a newer date was picked meanwhile
      const restored = {}
      Object.entries(data.uploads || {}).forEach(([role, up]) => {
        restored[role] = { upload_id: up.upload_id, filename: up.file_name, file_size: up.file_size, role_label: up.role_label, source_role: up.source_role }
      })
      setUploadedFiles(restored)
      setResult(data.report || null)
      setReconciledAt(data.reconciled_at || '')
      setBankStatementCounts(data.bank_statement_counts || { tmb: 0, hdfc: 0, total: 0 })
    } catch (err) {
      if (seq !== loadSeq.current) return
      setUploadedFiles({}); setResult(null); setReconciledAt(''); setBankStatementCounts(null)
      setError(err?.message || 'Could not load the saved data for this date.')
    } finally {
      if (seq === loadSeq.current) setRestoring(false)
    }
  }, [])

  // Use the upload tracker's day/location state to scope every date-based module.
  useEffect(() => {
    if (!selectedLocation) {
      setLocationDocuments(null)
      return undefined
    }
    let active = true
    setLocationDocuments(null)
    const query = new URLSearchParams({ start: reportDate, end: reportDate, location: selectedLocation })
    apiFetch(`${API_BASE}/api/bank-reconciliation/upload-status?${query}`, { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(`Upload status request failed (${response.status}).`)
        const data = await response.json()
        if (active) setLocationDocuments(data.days?.[0]?.documents || {})
      })
      .catch(() => { if (active) setLocationDocuments({}) })
    return () => { active = false }
  }, [reportDate, selectedLocation, dataVersion])

  // Carry forward entries of every saved report date (independent of the selected date).
  const loadAllCarry = useCallback(async (silent = false) => {
    setAllCarryLoading(true)
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/carry-forward/all`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`Could not load the carry forward entries of all dates (HTTP ${response.status}).`)
      setAllCarry(await response.json())
    } catch (err) {
      if (!silent) setError(err?.message || 'Could not load the carry forward entries of all dates.')
    } finally {
      setAllCarryLoading(false)
    }
  }, [])

  function changeDate(day) {
    if (!validIso(day) || day === reportDate) return
    dateRef.current = day
    setReportDate(day)
    setUploadLog([]); resetNotices()
  }

  useEffect(() => { loadDate(reportDate) }, [reportDate, loadDate])
  useEffect(() => { refreshDates() }, [refreshDates])
  useEffect(() => { loadAllCarry(true) }, [loadAllCarry, reconciledAt])

  // Keep ?date= & ?view= in the address bar so a refresh returns to the same date and module.
  useEffect(() => {
    try {
      const url = new URL(window.location.href)
      url.searchParams.set('date', reportDate)
      url.searchParams.set('view', view)
      url.searchParams.delete('scope')
      window.history.replaceState(null, '', url)
    } catch { /* non-browser environments */ }
  }, [reportDate, view])

  // A file dropped outside the drop zone must not make the browser navigate away.
  useEffect(() => {
    const stop = e => { if (Array.from(e.dataTransfer?.types || []).includes('Files')) e.preventDefault() }
    window.addEventListener('dragover', stop); window.addEventListener('drop', stop)
    return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop) }
  }, [])

  async function parseResponse(response) {
    const rawText = await response.text()
    try { return { rawText, data: rawText ? JSON.parse(rawText) : {} } }
    catch { return { rawText, data: { raw_response: rawText } } }
  }

  // Uploads are grouped by transaction date returned by the server, not the
  // date selected when the source workbook was dropped.
  // role: '' = recognise each document from its header row; otherwise store every file as that type.
  async function processFiles(fileList, role = '') {
    if (uploading || busy) return
    const files = Array.from(fileList || [])
    if (!files.length) return
    const uploadDay = reportDate // fallback for source files without transaction dates
    const endpoint = `${API_BASE}/api/bank-reconciliation/upload`
    const okType = f => /\.(csv|xlsx|xls)$/i.test(f.name)
    const stamp = Date.now()
    let log = files.map((f, i) => ({
      id: `${stamp}-${i}`, name: f.name,
      status: okType(f) ? 'waiting' : 'error',
      message: okType(f) ? 'Waiting…' : 'Only CSV, XLSX and XLS files are supported.',
    }))
    const show = () => { if (dateRef.current === uploadDay) setUploadLog([...log]) }
    const patch = (i, change) => { log = log.map((item, k) => (k === i ? { ...item, ...change } : item)); show() }

    setUploading(true); resetNotices(); show()
    let stored = 0
    const reportDays = new Set()
    for (let i = 0; i < files.length; i += 1) {
      if (!okType(files[i])) continue
      patch(i, { status: 'uploading', message: 'Checking format…' })
      try {
        const previewForm = new FormData()
        previewForm.append('report_date', uploadDay)
        if (role) previewForm.append('role', role)
        previewForm.append('file', files[i])
        const previewResponse = await apiFetch(`${API_BASE}/api/bank-reconciliation/upload-preview`, {
          method: 'POST', body: previewForm, cache: 'no-store',
          onRetry: delay => patch(i, { status: 'waiting', message: `Server busy; retrying in ${Math.ceil(delay / 1000)}s…` }),
        })
        const { rawText: previewText, data: preview } = await parseResponse(previewResponse)
        if (!previewResponse.ok) throw new Error(describeError(preview, previewText, previewResponse.status))

        let excludedDates = []
        if ((preview.cash_only_dates || []).length) {
          const cashOnly = preview.cash_only_dates
          const dateDetails = cashOnly.map(item => {
            const modeSummary = Object.entries(item.mode_counts || {})
              .map(([mode, count]) => `${mode === '(blank)' ? 'blank collection mode' : mode} (${count})`)
              .join(', ')
            return `• ${formatDay(item.date, false)}: ${item.total_rows} ${item.total_rows === 1 ? 'record' : 'records'} — ${modeSummary}`
          }).join('\n')
          const confirmed = await requestConfirmation('No Cheque-mode entries on some dates',
            `Some dates have no Cheque-mode entries:\n${dateDetails}\n\nUpload them anyway?`,
            { yesLabel: 'Upload anyway', noLabel: 'Skip dates' },
          )
          if (!confirmed) excludedDates = cashOnly.map(item => item.date)
        }

        const skippedRows = (preview.cash_only_dates || [])
          .filter(item => excludedDates.includes(item.date))
          .reduce((total, item) => total + Number(item.total_rows || 0), 0)
        const remainingCollectionRows = Number(preview.collection_row_count || 0) - skippedRows
        if (excludedDates.length && remainingCollectionRows <= 0 && Number(preview.other_document_count || 0) <= 0) {
          patch(i, { status: 'ok', message: `Skipped collection records for ${excludedDates.map(day => formatDay(day, false)).join(', ')} as requested; nothing else in this file needed uploading.` })
          continue
        }

        const form = new FormData()
        form.append('report_date', uploadDay)
        if (role) form.append('role', role)
        if (excludedDates.length) form.append('exclude_dates', excludedDates.join(','))
        form.append('file', files[i])
        let response
        let parsed
        const onRetry = delay => patch(i, { status: 'waiting', message: `Server busy; retrying in ${Math.ceil(delay / 1000)}s…` })
        for (let attempt = 0; attempt <= UPLOAD_MAX_RETRIES; attempt += 1) {
          try {
            response = await apiFetch(endpoint, { method: 'POST', body: form, cache: 'no-store', onRetry })
          } catch (error) {
            if (attempt >= UPLOAD_MAX_RETRIES) throw error
            const delay = Math.min(30000, 1000 * (2 ** attempt))
            patch(i, { status: 'waiting', message: `Connection issue; retrying in ${Math.ceil(delay / 1000)}s…` })
            await wait(delay)
            continue
          }
          parsed = await parseResponse(response)
          if (response.ok) break
          const retryable = response.status === 429 || response.status >= 500
          if (!retryable || attempt >= UPLOAD_MAX_RETRIES) {
            throw new Error(describeError(parsed.data, parsed.rawText, response.status))
          }
          const delay = Math.max(retryAfterMs(response), Math.min(30000, 1000 * (2 ** attempt)))
          patch(i, { status: 'waiting', message: `Server busy; retrying in ${Math.ceil(delay / 1000)}s…` })
          await wait(delay)
        }
        const { data } = parsed
        if (!data.upload_id || !data.role) throw new Error('Upload response did not contain upload_id / role.')
        ;(data.report_dates || [data.report_date || uploadDay]).forEach(day => validIso(day) && reportDays.add(day))
        stored += 1
        // One file can hold several documents (one per tab, or stacked in one sheet): list each one.
        const docs = Array.isArray(data.documents) && data.documents.length ? data.documents : [data]
        const describe = d => {
          const where = docs.length > 1 || (d.skipped_sheets || []).length ? ` (sheet ${d.sheet_name}${(d.skipped_sheets || []).length ? `; not imported: ${d.skipped_sheets.join(', ')}` : ''})` : ''
          return `${d.role_label} · ${Number(d.row_count || 0).toLocaleString('en-IN')} rows${where}`
        }
        const days = (data.report_dates || []).map(day => formatDay(day, false)).join(', ') || formatDay(uploadDay, false)
        patch(i, { status: 'ok', role_label: docs.map(d => d.role_label).join(', '), message: `${docs.map(describe).join(' · ')} — saved for ${days}` })
      } catch (err) {
        patch(i, { status: 'error', message: err?.message || 'Upload failed' })
      }
    }
    refreshDates()
    if (!stored) { setUploading(false); bumpData(); return }
    const orderedDays = [...reportDays].sort()
    if (orderedDays.length && !orderedDays.includes(dateRef.current)) changeDate(orderedDays[0])
    setMessage(`${stored} file${stored === 1 ? '' : 's'} saved to ${orderedDays.map(day => formatDay(day, false)).join(', ') || formatDay(uploadDay, false)}.`)
    batchRef.current = true // one dates / carry forward refresh after the batch, not one per date
    for (const day of orderedDays) {
      try {
        const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/restore/latest-uploads?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
        if (!response.ok) continue
        const data = await response.json()
        const byRole = Object.fromEntries(Object.entries(data.uploads || {}).map(([role, up]) => [role, {
          upload_id: up.upload_id, filename: up.file_name, file_size: up.file_size, role_label: up.role_label, source_role: up.source_role,
        }]))
        if (dateRef.current === day) setUploadedFiles(byRole)
        if (FILE_ROLES.some(role => byRole[role.key]?.upload_id)) {
          await runReconcile(can.reconcile ? 'reconcile-four-files' : 'rerun-carry-forward', !can.reconcile, byRole, day)
        }
      } catch { /* can retry reconciliation from the saved date */ }
    }
    batchRef.current = false
    refreshDates()
    loadAllCarry(true)
    setUploading(false)
    bumpData()
    if (dateRef.current === reportDate) await loadDate(reportDate)
  }

  // options.confirmed: the caller already asked (the uploaded-files list asks inside its own panel).
  async function deleteUpload(uploadId, selectedDate = reportDate, options = {}) {
    if (!uploadId || uploading || busy || deletingUpload) return false
    const day = selectedDate || reportDate
    if (!options.confirmed && !await requestDeleteConfirmation(
      'Delete uploaded records?',
      `Are you sure you want to delete this file's records for ${formatDay(day, false)}?`,
    )) return false
    setDeletingUpload(uploadId)
    resetNotices()
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/uploads/${encodeURIComponent(uploadId)}?date=${encodeURIComponent(day)}`, {
        method: 'DELETE', cache: 'no-store',
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      refreshDates()
      loadAllCarry(true)
      bumpData()
      if (dateRef.current === day) await loadDate(day)
      const cleared = Number(data.invalidated_reports || 0)
      const remaining = Array.isArray(data.remaining_dates) ? data.remaining_dates : []
      setMessage(data.fully_deleted
        ? `Uploaded document deleted${cleared ? `; ${cleared} saved reconciliation ${cleared === 1 ? 'report was' : 'reports were'} cleared` : ''}.`
        : `Records for ${formatDay(day, false)} were deleted${cleared ? `; ${cleared} saved reconciliation ${cleared === 1 ? 'report was' : 'reports were'} cleared` : ''}. The file remains for ${remaining.map(value => formatDay(value, false)).join(', ')}.`)
      return true
    } catch (err) {
      setError(err?.message || 'Could not delete the uploaded document.')
      return false
    } finally {
      setDeletingUpload('')
    }
  }

  // Several (upload, date) record sets in one request. items: [{ upload_id, date }]. The caller confirms.
  async function deleteUploads(items) {
    const list = (items || []).filter(item => item?.upload_id && item?.date)
    if (!list.length || uploading || busy || deletingUpload) return null
    setDeletingUpload('bulk')
    resetNotices()
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/uploads/bulk-delete`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ items: list.map(({ upload_id, date }) => ({ upload_id, date })) }),
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      refreshDates()
      loadAllCarry(true)
      bumpData()
      if (list.some(item => item.date === dateRef.current)) await loadDate(dateRef.current)
      const cleared = Number(data.invalidated_reports || 0)
      const failed = (data.results || []).filter(r => !r.deleted)
      const text = `${data.deleted} of ${list.length} selected ${list.length === 1 ? 'file' : 'files'} deleted${cleared ? `; ${cleared} saved reconciliation ${cleared === 1 ? 'report was' : 'reports were'} cleared` : ''}.`
      if (failed.length) setError(`${text} Not deleted: ${failed.map(r => `${formatDay(r.date, false)} (${r.error})`).join('; ')}`)
      else setMessage(text)
      return data
    } catch (err) {
      setError(err?.message || 'Could not delete the selected files.')
      return null
    } finally {
      setDeletingUpload('')
    }
  }

  // path: 'reconcile-four-files' (normal) or 'rerun-carry-forward' (re-validate unmatched entries)
  async function runReconcile(path, isRerun, filesOverride, dateOverride) {
    const files = filesOverride || uploadedFiles
    const present = FILE_ROLES.filter(r => files[r.key]?.upload_id) // any subset of the four files
    if (!present.length || busy) return
    const uploadIds = Object.fromEntries(present.map(r => [r.key, files[r.key].upload_id]))
    const endpoint = `${API_BASE}/api/bank-reconciliation/${path}`
    const runDay = dateOverride || reportDate
    isRerun ? setRerunning(true) : setReconciling(true)
    resetNotices()
    try {
      const response = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ upload_ids: uploadIds, report_date: runDay }),
        cache: 'no-store',
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) {
        throw new Error(describeError(data, rawText, response.status))
      }
      if (!batchRef.current) { refreshDates(); loadAllCarry(true); bumpData() }
      if (dateRef.current !== runDay) return // saved under runDay; the page is showing another date now
      setResult(data)
      setReconciledAt(new Date().toISOString())
      if (!isRerun) setUploadLog([])
      if (isRerun) {
        const nCollection = data.collection_details?.rerun_newly_matched ?? 0
        const nCigarette = data.cigarette_details?.summary?.rerun_newly_matched ?? 0
        const leftCollection = (data.collection_details?.rows || []).filter(isUnmatched).length
        const leftCigarette = (data.cigarette_details?.entries || []).filter(e => !e.bank_matched && !e.pending).length
        const n = nCollection + nCigarette
        setMessage(`Rerun complete: ${n} ${n === 1 ? 'entry' : 'entries'} matched again (food collection ${nCollection}, receipt ${nCigarette}); ${leftCollection + leftCigarette} still in carry forward (food collection ${leftCollection}, receipt ${leftCigarette}).`)
      } else {
        setMessage(`Reconciliation completed and saved for ${formatDay(runDay, false)}.`)
        setView('collection')
      }
    } catch (err) {
      setError(err?.message || (isRerun ? 'Rerun failed' : 'Reconciliation failed'))
    } finally {
      isRerun ? setRerunning(false) : setReconciling(false)
    }
  }

  // Build the report automatically whenever a date has stored files but no valid report
  // (first upload, a file added or deleted later, or an interrupted upload session).
  useEffect(() => {
    if (!can.reconcile || restoring || uploading || busy || uploadedCount === 0 || (result && !reportStale)) return
    const uploadIds = FILE_ROLES.map(role => uploadedFiles[role.key]?.upload_id || '').join('|')
    const key = `${reportDate}:${uploadIds}`
    if (autoRunKey.current === key) return
    autoRunKey.current = key
    runReconcile('reconcile-four-files', false, uploadedFiles, reportDate)
  }, [can.reconcile, reportDate, restoring, uploading, busy, uploadedCount, uploadedFiles, result, reportStale])

  async function saveEdit(target, chequeNo) {
    const day = reportDate
    setEditSaving(true); setEditError('')
    try {
      const isCarryReference = ['collection', 'cigarette'].includes(target.target)
      const response = isCarryReference
        ? await apiFetch(`${API_BASE}/api/bank-reconciliation/carry-forward/edit`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
          body: JSON.stringify({ report_date: day, target: target.target, row_id: target.row_id, cheque_no: chequeNo }),
        })
        : await apiFetch(`${API_BASE}/api/bank-reconciliation/rows/${target.role}/${target.row_id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
          body: JSON.stringify({ report_date: day, field: target.field, value: chequeNo }),
        })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      setEditing(null)
      if (dateRef.current === day) {
        if (isCarryReference) { setResult(data); setReconciledAt(new Date().toISOString()) }
        else await loadDate(day)
      }
      await loadAllCarry(true)
      if (dateRef.current !== day) return
      const stillThere = (data.collection_details?.rows || []).some(r => r.id === target.row_id && isUnmatched(r))
      setMessage(target.target === 'collection' && !stillThere ? 'Entry corrected — it matched and left Carry forward.' : 'Entry corrected and saved.')
    } catch (err) {
      setEditError(err?.message || 'Could not save the correction.')
    } finally {
      setEditSaving(false)
    }
  }

  async function deleteEntry(target, row = null) {
    if (!target || busy || uploading || deletingEntry) return
    const receipt = target.target === 'cigarette' || String(target.role || '').includes('receipt')
    const label = receipt ? 'receipt register entry' : 'food collection entry'
    if (!await requestDeleteConfirmation(
      'Delete this entry?',
      `Are you sure you want to delete this ${label}? This removes the source row and rebuilds the report.`,
    )) return
    setDeletingEntry(true); resetNotices()
    try {
      const day = row?.report_date || reportDate
      const role = target.role || (target.target === 'cigarette' ? 'cig_receipt_sheet' : 'collection_sheet')
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/rows/${role}/${target.row_id}?report_date=${encodeURIComponent(day)}`, {
        method: 'DELETE', cache: 'no-store',
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      if (dateRef.current === day) await loadDate(day)
      await loadAllCarry(true)
      setMessage(`${receipt ? 'Receipt' : 'Source'} entry deleted and report updated.`)
    } catch (err) {
      setError(err?.message || 'Could not delete the entry.')
    } finally {
      setDeletingEntry(false)
    }
  }

  // Undo / redo of the last carry forward correction (one level each).
  async function stepEdit(action) {
    const day = reportDate
    setEditSaving(true); resetNotices()
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/carry-forward/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify({ report_date: day }),
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      if (dateRef.current !== day) return
      setResult(data); setReconciledAt(new Date().toISOString()); setMessage(action === 'undo' ? 'Correction undone.' : 'Correction redone.')
      loadAllCarry(true)
    } catch (err) {
      setError(err?.message || `Could not ${action} the correction.`)
    } finally {
      setEditSaving(false)
    }
  }

  // Rerun all: every carry forward entry of every date against all bank statements and challans.
  async function rerunAll() {
    if (busy || uploading) return
    setRerunningAll(true); resetNotices()
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/carry-forward/rerun-all`, { method: 'POST', cache: 'no-store' })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      setAllCarry(data)
      const o = data.rerun_all || {}
      const nCollection = safeNumber(o.collection_matched)
      const nCigarette = safeNumber(o.cigarette_matched)
      const n = nCollection + nCigarette
      const left = safeNumber(data.summary?.entries)
      const failed = (o.failed_dates || []).map(d => formatDay(d, false)).join(', ')
      setMessage(`Rerun all complete: ${n} ${n === 1 ? 'entry' : 'entries'} matched against ${safeNumber(o.bank_rows_checked).toLocaleString('en-IN')} bank statement rows and ${safeNumber(o.challan_rows_checked).toLocaleString('en-IN')} challan rows of all dates (food collection ${nCollection}, receipt ${nCigarette}); ${left} still in carry forward across ${safeNumber(data.summary?.dates)} ${safeNumber(data.summary?.dates) === 1 ? 'date' : 'dates'}.${failed ? ` Could not rebuild the report of: ${failed}.` : ''}`)
      refreshDates()
      if ((o.affected_dates || []).includes(dateRef.current)) await loadDate(dateRef.current)
    } catch (err) {
      setError(err?.message || 'Rerun all failed')
    } finally {
      setRerunningAll(false)
    }
  }

  const undoEdit = () => stepEdit('undo')
  const redoEditAction = () => stepEdit('redo')

  const storedDetails = result?.collection_details
  const storedRows = Array.isArray(storedDetails?.rows) ? storedDetails.rows : []
  const locationReady = !selectedLocation || locationDocuments !== null
  const locationCode = ({ Coimbatore: '1UE', Irugur: '3LF', Mettupalayam: '1P6', Sulur: '38I', Tirupur: '1UF' })[selectedLocation]
  const rowIsInLocation = row => {
    if (!selectedLocation) return true
    const codes = String(row?.customer_code || '').split(/[,;|]/).map(code => code.trim().toUpperCase())
    return Boolean(locationCode && codes.some(code => code.startsWith(locationCode)))
  }
  const locationHasDocument = role => !selectedLocation || Boolean(locationReady && locationDocuments?.[role]?.uploaded)
  const storedBankDetails = result?.bank_statement_details
  const storedBankRows = Array.isArray(storedBankDetails?.rows) ? storedBankDetails.rows : []
  const bankSourceRole = uploadedFiles?.bank_statement?.source_role
  const selectedBankKey = bankSourceRole?.startsWith('tmb_') ? 'tmb' : bankSourceRole?.startsWith('hdfc_') ? 'hdfc' : ''
  const bankAvailableAtLocation = !selectedLocation || Boolean(locationReady && (
    selectedBankKey
      ? locationDocuments?.[selectedBankKey]?.statement_uploaded
      : locationDocuments?.bank_statement?.uploaded
        || locationDocuments?.tmb?.statement_uploaded
        || locationDocuments?.hdfc?.statement_uploaded
  ))
  const rows = selectedLocation
    ? (locationHasDocument('collection_sheet') ? storedRows.filter(rowIsInLocation) : [])
    : storedRows
  const bankRows = bankAvailableAtLocation ? storedBankRows : []
  const withCollectionSource = item => {
    if (item.source_row_id != null || item.row_id != null) return item
    const doc = String(item.document_number ?? '').trim().toLowerCase()
    const customer = String(item.customer_code ?? item.customer_name ?? '').trim().toLowerCase()
    const source = rows.find(row =>
      String(row.document_number ?? '').trim().toLowerCase() === doc &&
      String(row.customer_code ?? row.customer_name ?? '').trim().toLowerCase() === customer
    )
    return source ? { ...item, source_role: 'collection_sheet', source_row_id: source.id } : item
  }
  const partialRows = selectedLocation
    ? (locationHasDocument('collection_sheet') ? (storedDetails?.partially_paid || []).filter(rowIsInLocation).map(withCollectionSource) : [])
    : (Array.isArray(storedDetails?.partially_paid) ? storedDetails.partially_paid.map(withCollectionSource) : [])
  const excessRows = selectedLocation
    ? (locationHasDocument('collection_sheet') ? (storedDetails?.excess || []).filter(rowIsInLocation).map(withCollectionSource) : [])
    : (Array.isArray(storedDetails?.excess) ? storedDetails.excess.map(withCollectionSource) : [])
  const rawCigEntries = Array.isArray(result?.cigarette_details?.entries) ? result.cigarette_details.entries : []
  const cigEntries = selectedLocation
    ? (locationHasDocument('cig_receipt_sheet') ? rawCigEntries.filter(rowIsInLocation) : [])
    : rawCigEntries
  const locationTotals = rows.reduce((totals, row, index) => {
    const docNumber = String(row.document_number ?? '').trim().toLowerCase()
    const customer = String(row.customer_code ?? row.customer_name ?? '').trim().toLowerCase()
    const key = docNumber ? `${customer}::${docNumber}` : `row:${row.id ?? index}`
    if (!totals.bills.has(key)) totals.bills.set(key, safeNumber(row.document_amount))
    totals.collected += safeNumber(row.collected_amount)
    return totals
  }, { bills: new Map(), collected: 0 })
  const details = storedDetails && selectedLocation ? {
    ...storedDetails,
    rows,
    row_count: rows.length,
    partially_paid: partialRows,
    excess: excessRows,
    bank_particulars_matched: rows.filter(row => row.bank_particulars?.matched).length,
    totals: {
      document_amount: [...locationTotals.bills.values()].reduce((total, amount) => total + amount, 0),
      collected_amount: locationTotals.collected,
    },
  } : storedDetails
  const bankDetails = storedBankDetails && selectedLocation
    ? { ...storedBankDetails, rows: bankRows, row_count: bankRows.length, matched: bankRows.filter(row => row.match_status === 'Matched').length }
    : storedBankDetails
  const carryRows = useMemo(() => rows.filter(isUnmatched), [rows])
  const lastEdit = result?.last_edit || null
  const redoEdit = result?.redo_edit || null

  // Ctrl+Z undo, Ctrl+Y / Ctrl+Shift+Z redo on the Carry forward page. Inside a text box the browser's own
  // undo keeps working, and nothing runs while the correction dialog is open or a save is in progress.
  const keyActions = useRef({})
  keyActions.current = { canEdit: can.edit, view, result, editing, editSaving, lastEdit, redoEdit, undoEdit, redoEditAction }
  useEffect(() => {
    function onKey(e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      const wantsUndo = key === 'z' && !e.shiftKey
      const wantsRedo = key === 'y' || (key === 'z' && e.shiftKey)
      if (!wantsUndo && !wantsRedo) return
      const t = e.target
      if (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable)) return
      const a = keyActions.current
      if (!a.canEdit || !['collection', 'receipt'].includes(a.view) || !a.result || a.editing || a.editSaving) return
      if (wantsUndo && a.lastEdit) { e.preventDefault(); a.undoEdit() }
      else if (wantsRedo && a.redoEdit) { e.preventDefault(); a.redoEditAction() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const carryTableColumns = [...CARRY_COLUMNS, ...(can.edit ? [editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : [])]

  const rowById = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows])
  const collectionShown = rows
  const partialShown = partialRows
  const allTotal = safeNumber(allCarry?.summary?.entries)

  const rerunMatched = {
    collection: safeNumber(details?.rerun ? details.rerun_newly_matched : 0),
    cigarette: safeNumber(result?.rerun ? result?.cigarette_details?.summary?.rerun_newly_matched : 0),
  }

  // "Collection at a glance" follows the collection module's switch (without / only / both).
  const dash = useMemo(() => {
    const unmatched = r => (r._cig ? (!r._cig.bank_matched && !r._cig.pending) : isUnmatched(r))
    const docs = new Map()
    collectionShown.forEach((r, i) => {
      const number = String(r.document_number ?? '').trim().toLowerCase()
      const key = number ? `${String(r.customer_code ?? r.customer_name ?? '').trim().toLowerCase()}::${number}` : `entry:${r.id ?? i}`
      const d = docs.get(key) || { amount: 0, bad: false }
      if (!d.amount) d.amount = safeNumber(r.document_amount)
      if (unmatched(r)) d.bad = true
      docs.set(key, d)
    })
    const all = [...docs.values()]
    const amount = all.reduce((t, d) => t + d.amount, 0)
    const mismatched = all.filter(d => d.bad).length
    return {
      documents: all.length, mismatched, matched: all.length - mismatched, amount,
    }
  }, [collectionShown])
  const dashCarryCount = carryRows.length

  const bankColumns = useMemo(() => buildBankStatementColumns(bankDetails?.columns || []), [bankDetails])

  const documentTotal = safeNumber(details?.totals?.document_amount)
  const collectedTotal = safeNumber(details?.totals?.collected_amount)
  const collectionBalance = Math.max(0, documentTotal - collectedTotal)
  const matchedBank = details?.bank_particulars_matched ?? rows.filter(r => r.bank_particulars?.matched).length
  const recon = result?.reconciliation
  const reconBills = useMemo(() => (Array.isArray(recon?.bills) ? recon.bills : []), [recon])
  const { reconciledBillCount } = useMemo(() => {
    const bills = new Map()
    rows.forEach(row => {
      const documentNumber = String(row.document_number ?? '').trim().toLowerCase()
      if (!documentNumber) return
      const customer = String(row.customer_code ?? row.customer_name ?? '').trim().toLowerCase()
      const key = `${customer}::${documentNumber}`
      const bill = bills.get(key) || { documentAmount: 0, collectedAmount: 0 }
      if (!bill.documentAmount) bill.documentAmount = safeNumber(row.document_amount)
      bill.collectedAmount += safeNumber(row.collected_amount)
      bills.set(key, bill)
    })
    const stats = [...bills.values()]
    return { reconciledBillCount: selectedLocation ? stats.length : (stats.length || reconBills.length || safeNumber(recon?.bill_count)) }
  }, [rows, reconBills, recon, selectedLocation])
  const shownDocumentTotal = documentTotal
  // The ring and bar show how many of the documents in the table are reconciled (matched), not amounts.
  const reconciledPct = dash.documents > 0 ? dash.matched / dash.documents * 100 : 0

  const counts = {
    collection: result ? rows.length : null,
    receipt: result ? cigEntries.length : null,
    bank: selectedLocation ? bankRows.length : (bankStatementCounts?.total ?? (result ? bankRows.length : null)),
    partial: result ? partialRows.length : null,
    excess: result ? excessRows.length : null,
  }
  const goUpload = () => setView('upload')
  const dateScoped = !DATELESS_VIEWS.has(view) // modules that show one report date
  // Which source file each module is built from, so an empty module can say what it is waiting for.
  const VIEW_NEEDS = { collection: 'collection_sheet', receipt: 'cig_receipt_sheet', partial: 'collection_sheet', excess: 'collection_sheet', bank: 'bank_statement' }
  const missingRoles = result?.pending?.missing_roles || []
  const ownFileMissing = dateScoped && VIEW_NEEDS[view] && missingRoles.includes(VIEW_NEEDS[view])
    ? FILE_ROLES.find(r => r.key === VIEW_NEEDS[view])?.label : ''

  const value = {
    initial,
    reportDate,
    setReportDate,
    selectedLocation,
    setSelectedLocation,
    dates,
    setDates,
    restoring,
    setRestoring,
    reconciledAt,
    setReconciledAt,
    loadSeq,
    autoRunKey,
    dateRef,
    view,
    setView,
    uploadLog,
    setUploadLog,
    uploadedFiles,
    setUploadedFiles,
    uploading,
    setUploading,
    deletingUpload,
    setDeletingUpload,
    reconciling,
    setReconciling,
    rerunning,
    setRerunning,
    message,
    setMessage,
    error,
    setError,
    result,
    setResult,
    editing,
    setEditing,
    deletingEntry,
    deleteEntry,
    editSaving,
    setEditSaving,
    editError,
    setEditError,
    allCarry,
    setAllCarry,
    allCarryLoading,
    setAllCarryLoading,
    rerunningAll,
    setRerunningAll,
    uploadedCount,
    allFilesUploaded,
    rerunFilesUploaded,
    busy,
    reportStale,
    resetNotices,
    refreshDates,
    loadDate,
    loadAllCarry,
    changeDate,
    parseResponse,
    processFiles,
    requestConfirmation,
    deleteUpload,
    deleteUploads,
    dataVersion,
    runReconcile,
    saveEdit,
    stepEdit,
    rerunAll,
    undoEdit,
    redoEditAction,
    details,
    rows,
    bankDetails,
    bankRows,
    carryRows,
    lastEdit,
    redoEdit,
    keyActions,
    carryTableColumns,
    partialRows,
    excessRows,
    cigEntries,
    rowById,
    collectionShown,
    partialShown,
    allTotal,
    rerunMatched,
    dash,
    dashCarryCount,
    bankColumns,
    documentTotal,
    collectedTotal,
    collectionBalance,
    matchedBank,
    recon,
    reconBills,
    reconciledBillCount,
    shownDocumentTotal,
    reconciledPct,
    counts,
    goUpload,
    dateScoped,
    VIEW_NEEDS,
    missingRoles,
    ownFileMissing,
  }
  return (
    <ReportCtx.Provider value={value}>
      {children}
      {deleteConfirmation && (
        <div className="modal-backdrop delete-confirm-backdrop" onMouseDown={event => {
          if (event.target === event.currentTarget) resolveDeleteConfirmation(false)
        }}>
          <section className="modal delete-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-confirm-title" aria-describedby="delete-confirm-message">
            <h3 id="delete-confirm-title">{deleteConfirmation.title}</h3>
            <p id="delete-confirm-message" style={{ whiteSpace: 'pre-line' }}>{deleteConfirmation.message}</p>
            <div className="modal-actions">
              <button type="button" className="secondary" onClick={() => resolveDeleteConfirmation(false)}>{deleteConfirmation.noLabel}</button>
              <button type="button" className={deleteConfirmation.yesClass} onClick={() => resolveDeleteConfirmation(true)}>{deleteConfirmation.yesLabel}</button>
            </div>
          </section>
        </div>
      )}
    </ReportCtx.Provider>
  )
}

export function useReport() {
  const ctx = useContext(ReportCtx)
  if (!ctx) throw new Error('useReport must be used inside <ReportProvider>')
  return ctx
}