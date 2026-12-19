import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { API_BASE, apiFetch, describeError } from '../api/client'
import { CARRY_COLUMNS } from '../components/collectionColumns'
import { DATELESS_VIEWS, FILE_ROLES, NAV } from './constants'
import { isUnmatched, safeNumber } from '../lib/format'
import { deleteColumn, editColumn, editTargetOf, pendingKeyOf } from '../components/EditEntryDialog'
import MergeDialog from '../components/MergeDialog'
import { formatDay, todayIso, validIso } from '../lib/dates'
import { useAuth } from '../auth/AuthProvider'
import { buildBankStatementColumns } from '../modules/bank/bankStatementColumns'
import { readReports } from '../lib/reportCache'

// The report of the selected date: state, actions (upload, reconcile, rerun, corrections) and
// derived table data. Pages read it with useReport().
// What the delete confirmation calls each kind of source row.
const DELETE_LABELS = {
  collection_sheet: 'food collection entry', cig_receipt_sheet: 'receipt register entry', challan_statement: 'challan entry',
  tmb_receipt: 'TMB SOA entry', hdfc_receipt: 'HDFC SOA entry', bank_statement: 'bank statement line',
  tmb_bank_statement: 'TMB bank statement line', hdfc_bank_statement: 'HDFC bank statement line',
}

// Signing in, or opening the app afresh, always lands on Upload. Only a browser refresh keeps the
// page that was open (the view and compare panel in the address bar).
function startsOnUpload() {
  try {
    if (window.sessionStorage.getItem('brm-signed-in-now')) {
      window.sessionStorage.removeItem('brm-signed-in-now')
      return true
    }
  } catch { /* private mode */ }
  try { return window.performance?.getEntriesByType?.('navigation')?.[0]?.type !== 'reload' } catch { return true }
}

function initialFromUrl() {
  const fresh = startsOnUpload()
  try {
    const q = new URLSearchParams(window.location.search)
    const date = q.get('date')
    const view = q.get('view')
    return {
      date: validIso(date) ? date : todayIso(),
      // old links: the Mismatched page and the top-bar comparisons are the Compare module now
      view: fresh ? 'upload' : view === 'mismatch' || q.get('compare') ? 'compare' : NAV.some(n => n.key === view) ? view : 'upload',
      compare: '',
    }
  } catch { return { date: todayIso(), view: 'upload', compare: '' } }
}

// Several dates' saved reports as one report: rows, partially paid, excess, register entries and
// bank statement rows of every date, each tagged with its report_date. Totals are worked out from
// the rows (as for a location), so nothing is added twice.
export function mergeReports(states) {
  const tag = (list, day) => (Array.isArray(list) ? list : []).map(item => ({ ...item, report_date: item.report_date || day }))
  const out = {
    dates: [],
    collection_details: { rows: [], partially_paid: [], excess: [], missing_columns: [], sheet_name: '', header_row: '—' },
    cigarette_details: { entries: [], summary: {} },
    bank_statement_details: { rows: [], columns: [] },
  }
  const sheets = new Set()
  states.forEach(({ day, report }) => {
    if (!report) return
    out.dates.push(day)
    const cd = report.collection_details || {}
    out.collection_details.rows.push(...tag(cd.rows, day))
    out.collection_details.partially_paid.push(...tag(cd.partially_paid, day))
    out.collection_details.excess.push(...tag(cd.excess, day))
    if (cd.sheet_name) sheets.add(cd.sheet_name)
    out.cigarette_details.entries.push(...tag(report.cigarette_details?.entries, day))
    const bd = report.bank_statement_details || {}
    out.bank_statement_details.rows.push(...tag(bd.rows, day))
    ;(bd.columns || []).forEach(column => {
      if (!out.bank_statement_details.columns.includes(column)) out.bank_statement_details.columns.push(column)
    })
  })
  out.collection_details.sheet_name = [...sheets].join(', ') || '—'
  out.collection_details.row_count = out.collection_details.rows.length
  return out
}

const ReportCtx = createContext(null)
// Network errors only: the API client already waits and retries 429 (rate limit) responses.
const UPLOAD_MAX_RETRIES = 3
const UPLOAD_PARALLEL = 3 // files checked and stored at the same time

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
  const [locations, setLocations] = useState([]) // location names for the global location bar
  const [locationDocuments, setLocationDocuments] = useState(null)
  // Several report dates viewed together (global date range). [] = the single report date.
  const [rangeDates, setRangeDates] = useState([])
  // The first and last day picked in the calendar (the range can hold days with no report yet:
  // the upload tracker shows every one of them). Cleared with the range.
  const [rangeSpan, setRangeSpan] = useState(null)
  useEffect(() => { if (rangeDates.length < 2) setRangeSpan(null) }, [rangeDates])
  const [rangeResult, setRangeResult] = useState(null)
  const [rangeLoading, setRangeLoading] = useState(false)
  // Staged edits: changes made in the edit dialog wait here until Save. Each entry is one change
  // (the latest change of an entry wins); Ctrl+Z / Ctrl+Y undo / redo them, Ctrl+S saves.
  const [pendingEdits, setPendingEdits] = useState([])
  const [redoStack, setRedoStack] = useState([])
  const [savingEdits, setSavingEdits] = useState(false)
  const [lastStaged, setLastStaged] = useState(null) // the change just made (the popup highlights it)
  const [mergePrompt, setMergePrompt] = useState(null) // { fileName, checks, remaining, resolve }
  const loadSeq = useRef(0)
  const autoRunKey = useRef('')
  const dateRef = useRef(initial.date)
  const [view, setViewState] = useState(initial.view)
  // Compare: a module dragged to the top bar is shown beside the mismatched entries.
  // pinned = the modules in the top bar (kept in this browser); compareKey = the one being compared.
  const [compareKey, setCompareKey] = useState(initial.compare)
  const [pinned, setPinned] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('brm-pinned') || 'null')
      return Array.isArray(saved) ? saved.filter(key => NAV.some(n => n.key === key && !n.home)) : []
    } catch { return [] }
  })
  useEffect(() => { try { window.localStorage.setItem('brm-pinned', JSON.stringify(pinned)) } catch { /* private mode */ } }, [pinned])
  // Opening a module on its own leaves the compare view.
  const setView = useCallback(key => { setCompareKey(''); setViewState(key) }, [])
  const pinModule = useCallback(key => {
    if (!NAV.some(n => n.key === key && !n.home)) return
    setPinned(list => (list.includes(key) ? list : [...list, key]))
    setCompareKey(key)
    setViewState('compare')
  }, [])
  const unpinModule = useCallback(key => {
    setPinned(list => list.filter(item => item !== key))
    setCompareKey(current => (current === key ? '' : current))
  }, [])
  const openCompare = useCallback(() => { setViewState('compare'); setCompareKey('') }, [])
  const [uploadLog, setUploadLog] = useState([]) // result of each dropped file: { id, name, status, message }
  // Upload tray: { items: [{ id, name, size, status, message, kind, detail }], phase: uploading | matching | done, open }
  const [uploadQueue, setUploadQueue] = useState({ items: [], phase: 'done', open: false })
  const closeUploadQueue = useCallback(() => setUploadQueue(prev => ({ ...prev, open: false })), [])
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

  // Rerun needs any two of the four documents (the server re-validates whatever is present).
  const rangeActive = rangeDates.length > 1
  const rerunFilesUploaded = uploadedCount >= 2 && !rangeActive
  const rerunHint = rangeActive ? 'Pick a single date to rerun it'
    : uploadedCount >= 2 ? 'Re-check the mismatches of this date'
      : 'Upload at least two of the four documents for this date to rerun'

  const busy = reconciling || rerunning || rerunningAll || savingEdits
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

  // Merge / Replace / Skip for a file whose entries are partly stored already: { choice, applyAll }.
  function requestMergeChoice(fileName, checks, remaining) {
    return new Promise(resolve => setMergePrompt({ fileName, checks, remaining, resolve }))
  }
  function answerMerge(result) {
    const resolve = mergePrompt?.resolve
    setMergePrompt(null)
    resolve?.(result)
  }

  // Several answers (e.g. Skip / Replace / Merge): resolves with the chosen value, or null on Escape.
  function requestChoice(title, message, choices) {
    return new Promise(resolve => {
      deleteConfirmationResolver.current = resolve
      setDeleteConfirmation({ title, message, choices })
    })
  }

  function requestDeleteConfirmation(title, message) {
    return requestConfirmation(title, message, { yesLabel: 'Yes, delete', yesClass: 'danger' })
  }

  function resolveDeleteConfirmation(confirmed) {
    const choices = deleteConfirmation?.choices
    if (choices && typeof confirmed === 'boolean') confirmed = confirmed ? choices[choices.length - 1].value : null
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
  // options.silent: refresh in place (after an upload batch) without the "Loading…" state.
  const loadDate = useCallback(async (day, options = {}) => {
    const seq = ++loadSeq.current
    if (!options.silent) setRestoring(true)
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

  // Location names for the global location bar (the same list the upload tracker uses).
  useEffect(() => {
    let active = true
    const day = todayIso()
    apiFetch(`${API_BASE}/api/bank-reconciliation/upload-status?start=${day}&end=${day}`, { cache: 'no-store' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => { if (active && Array.isArray(data?.locations)) setLocations(data.locations) })
      .catch(() => { /* the bar then offers "All locations" only */ })
    return () => { active = false }
  }, [])

  // Use the global location to scope every date-based module.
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

  // Several dates together: load each date's saved report and put their entries into one report.
  // Every row keeps its own report_date (shown as a column, and used when an entry is edited).
  useEffect(() => {
    if (rangeDates.length < 2) { setRangeResult(null); setRangeLoading(false); return undefined }
    let active = true
    setRangeLoading(true)
    readReports(rangeDates, dataVersion)
      .then(states => { if (active) setRangeResult(mergeReports(states)) })
      .finally(() => { if (active) setRangeLoading(false) })
    return () => { active = false }
  }, [rangeDates, dataVersion])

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
    if (!validIso(day)) return
    if (rangeDates.length) setRangeDates([]) // picking one date leaves the multi-date view
    if (day === reportDate) return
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
      if (compareKey) url.searchParams.set('compare', compareKey); else url.searchParams.delete('compare')
      url.searchParams.delete('scope')
      window.history.replaceState(null, '', url)
    } catch { /* non-browser environments */ }
  }, [reportDate, view, compareKey])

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
  //
  // Up to UPLOAD_PARALLEL files are checked and stored at the same time. Each file's progress shows
  // in the upload tray (uploadQueue) only — the page itself is not touched while the batch runs, so
  // the tables do not jump with every file. Questions (cash-only dates, Merge / Replace) come one at
  // a time. When every file is stored, each affected date is matched once and the page refreshes once.
  async function processFiles(fileList, role = '') {
    if (uploading || busy) return
    const files = Array.from(fileList || [])
    if (!files.length) return
    const uploadDay = reportDate // fallback for source files without transaction dates
    const endpoint = `${API_BASE}/api/bank-reconciliation/upload`
    const okType = f => /\.(csv|xlsx|xls)$/i.test(f.name)
    const stamp = Date.now()
    let log = files.map((f, i) => ({
      id: `${stamp}-${i}`, name: f.name, size: f.size,
      status: okType(f) ? 'queued' : 'error',
      message: okType(f) ? 'Queued' : 'Only CSV, XLSX and XLS files are supported.',
    }))
    const publish = phase => setUploadQueue(prev => ({ ...prev, items: log, ...(phase ? { phase } : {}) }))
    const patch = (i, change) => { log = log.map((item, k) => (k === i ? { ...item, ...change } : item)); publish() }

    setUploading(true); resetNotices()
    setUploadQueue({ items: log, phase: 'uploading', open: true, startedAt: stamp, summary: '' })
    let stored = 0
    let tallyStored = 0
    let rememberedMode = null // Merge / Replace chosen "for the other files" of this batch
    const reportDays = new Set()
    // Dialogs one after another, even though files are processed side by side.
    let dialogs = Promise.resolve()
    const ask = question => { const run = dialogs.then(question); dialogs = run.catch(() => null); return run }
    let finished = 0

    async function handle(i) {
      const file = files[i]
      if (!okType(file)) return
      patch(i, { status: 'checking', message: 'Checking format…' })
      try {
        const previewForm = new FormData()
        previewForm.append('report_date', uploadDay)
        if (role) previewForm.append('role', role)
        previewForm.append('file', file)
        const previewResponse = await apiFetch(`${API_BASE}/api/bank-reconciliation/upload-preview`, {
          method: 'POST', body: previewForm, cache: 'no-store',
          onRetry: delay => patch(i, { status: 'checking', message: `Server busy · retry in ${Math.ceil(delay / 1000)}s` }),
        })
        const { rawText: previewText, data: preview } = await parseResponse(previewResponse)
        if (!previewResponse.ok) throw new Error(describeError(preview, previewText, previewResponse.status))

        // A Tally Cheque in Hand workbook: stored with the Tally workbooks (same Upload button).
        if (preview.kind === 'tally') {
          patch(i, { status: 'uploading', message: 'Tally workbook · reading vouchers…', kind: 'Tally' })
          const tallyForm = new FormData()
          tallyForm.append('file', file)
          const tallyResponse = await apiFetch(`${API_BASE}/api/tally/uploads`, { method: 'POST', body: tallyForm, cache: 'no-store' })
          const { rawText: tallyText, data: tally } = await parseResponse(tallyResponse)
          if (!tallyResponse.ok) throw new Error(describeError(tally, tallyText, tallyResponse.status))
          const sheets = Array.isArray(tally.sheets) ? tally.sheets : []
          const transactions = sheets.reduce((total, sheet) => total + Number(sheet.transaction_count || 0), 0)
          patch(i, { status: 'ok', kind: 'Tally', message: `${transactions.toLocaleString('en-IN')} vouchers · ${sheets.length} ${sheets.length === 1 ? 'sheet' : 'sheets'}` })
          tallyStored += 1
          return
        }

        let excludedDates = []
        if ((preview.cash_only_dates || []).length) {
          const cashOnly = preview.cash_only_dates
          const dateDetails = cashOnly.map(item => {
            const modeSummary = Object.entries(item.mode_counts || {})
              .map(([mode, count]) => `${mode === '(blank)' ? 'blank collection mode' : mode} (${count})`)
              .join(', ')
            return `• ${formatDay(item.date, false)}: ${item.total_rows} ${item.total_rows === 1 ? 'record' : 'records'} — ${modeSummary}`
          }).join('\n')
          patch(i, { status: 'asking', message: 'Waiting for your answer…' })
          const confirmed = await ask(() => requestConfirmation(`${file.name}: no Cheque-mode entries on some dates`,
            `Some dates have no Cheque-mode entries:\n${dateDetails}\n\nUpload them anyway?`,
            { yesLabel: 'Upload anyway', noLabel: 'Skip dates' }))
          if (!confirmed) excludedDates = cashOnly.map(item => item.date)
        }

        // Entries already stored for the file's dates: duplicates -> ask Merge or Replace; no
        // duplicates -> merge without asking (the new entries are simply added).
        let mode = 'merge'
        if (preview.has_duplicates) {
          patch(i, { status: 'asking', message: 'Already uploaded · Merge or Replace?' })
          const choice = await ask(async () => {
            if (rememberedMode) return rememberedMode
            const answer = await requestMergeChoice(file.name, preview.merge_check || [], Math.max(0, files.length - finished - 1))
            const picked = answer?.choice || 'skip'
            if (answer?.applyAll) rememberedMode = picked
            return picked
          })
          if (choice === 'skip') { patch(i, { status: 'skipped', message: 'Skipped · already uploaded' }); return }
          mode = choice
        }

        const skippedRows = (preview.cash_only_dates || [])
          .filter(item => excludedDates.includes(item.date))
          .reduce((total, item) => total + Number(item.total_rows || 0), 0)
        const remainingCollectionRows = Number(preview.collection_row_count || 0) - skippedRows
        if (excludedDates.length && remainingCollectionRows <= 0 && Number(preview.other_document_count || 0) <= 0) {
          patch(i, { status: 'skipped', message: `Skipped ${excludedDates.map(day => formatDay(day, false)).join(', ')} as asked` })
          return
        }

        patch(i, { status: 'uploading', message: mode === 'replace' ? 'Replacing…' : 'Saving…' })
        const form = new FormData()
        form.append('report_date', uploadDay)
        if (role) form.append('role', role)
        if (excludedDates.length) form.append('exclude_dates', excludedDates.join(','))
        form.append('mode', mode)
        form.append('file', file)
        let response
        let parsed
        const onRetry = delay => patch(i, { status: 'uploading', message: `Server busy · retry in ${Math.ceil(delay / 1000)}s` })
        for (let attempt = 0; attempt <= UPLOAD_MAX_RETRIES; attempt += 1) {
          try {
            response = await apiFetch(endpoint, { method: 'POST', body: form, cache: 'no-store', onRetry })
          } catch (error) {
            if (attempt >= UPLOAD_MAX_RETRIES) throw error
            const delay = Math.min(30000, 1000 * (2 ** attempt))
            patch(i, { status: 'uploading', message: `Connection issue · retry in ${Math.ceil(delay / 1000)}s` })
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
          patch(i, { status: 'uploading', message: `Server busy · retry in ${Math.ceil(delay / 1000)}s` })
          await wait(delay)
        }
        const { data } = parsed
        if (!data.upload_id || !data.role) throw new Error('Upload response did not contain upload_id / role.')
        ;(data.report_dates || [data.report_date || uploadDay]).forEach(day => validIso(day) && reportDays.add(day))
        stored += 1
        // One file can hold several documents (one per tab, or stacked in one sheet).
        const docs = Array.isArray(data.documents) && data.documents.length ? data.documents : [data]
        const rowsSaved = docs.reduce((n, d) => n + Number(d.row_count || 0), 0)
        const days = (data.report_dates || []).map(day => formatDay(day, false)).join(', ') || formatDay(uploadDay, false)
        const detail = docs.map(d => {
          const merged = d.mode === 'merge' && Number(d.merged_rows) ? ` + ${Number(d.merged_rows).toLocaleString('en-IN')} kept${Number(d.duplicate_rows) ? ` (${Number(d.duplicate_rows).toLocaleString('en-IN')} duplicates once)` : ''}` : ''
          const replaced = d.mode === 'replace' ? ' · replaced earlier entries' : ''
          const where = docs.length > 1 || (d.skipped_sheets || []).length ? ` · sheet ${d.sheet_name}${(d.skipped_sheets || []).length ? ` (not imported: ${d.skipped_sheets.join(', ')})` : ''}` : ''
          const dropped = Number(d.duplicates_removed) ? ` (${Number(d.duplicates_removed).toLocaleString('en-IN')} duplicate ${Number(d.duplicates_removed) === 1 ? 'row' : 'rows'} in the file taken once)` : ''
          return `${d.role_label}: ${Number(d.row_count || 0).toLocaleString('en-IN')} rows${dropped}${merged}${replaced}${where}`
        }).join('\n')
        patch(i, {
          status: 'ok', kind: docs.map(d => d.role_label).join(', '), role_label: docs.map(d => d.role_label).join(', '),
          message: `${rowsSaved.toLocaleString('en-IN')} rows · ${days}`, detail,
        })
      } catch (err) {
        patch(i, { status: 'error', message: err?.message || 'Upload failed' })
      } finally {
        finished += 1
      }
    }

    // A small pool: every file starts as soon as a slot is free.
    let next = 0
    const lane = async () => { while (next < files.length) { const i = next; next += 1; await handle(i) } }
    await Promise.all(Array.from({ length: Math.min(UPLOAD_PARALLEL, files.length) }, lane))
    setUploadLog(log)

    const failed = log.filter(item => item.status === 'error').length
    const describeBatch = () => [
      stored && `${stored} ${stored === 1 ? 'file' : 'files'} saved`,
      tallyStored && `${tallyStored} Tally ${tallyStored === 1 ? 'workbook' : 'workbooks'}`,
      failed && `${failed} failed`,
    ].filter(Boolean).join(' · ') || 'Nothing was uploaded'

    if (!stored) {
      refreshDates()
      setUploading(false); bumpData()
      setUploadQueue(prev => ({ ...prev, items: log, phase: 'done', summary: describeBatch() }))
      return
    }

    // Match each affected date once (quietly), then show the result once.
    const orderedDays = [...reportDays].sort()
    publish('matching')
    batchRef.current = true // one dates / carry forward refresh after the batch, not one per date
    for (const [n, day] of orderedDays.entries()) {
      setUploadQueue(prev => ({ ...prev, matching: `${formatDay(day, false)}${orderedDays.length > 1 ? ` (${n + 1} of ${orderedDays.length})` : ''}` }))
      try {
        const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/restore/latest-uploads?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
        if (!response.ok) continue
        const data = await response.json()
        const byRole = Object.fromEntries(Object.entries(data.uploads || {}).map(([key, up]) => [key, {
          upload_id: up.upload_id, filename: up.file_name, file_size: up.file_size, role_label: up.role_label, source_role: up.source_role,
        }]))
        // New documents: run the rerun logic automatically once any two of the four are present;
        // with a single document an admin still builds the report so its module can show it.
        const present = FILE_ROLES.filter(r => byRole[r.key]?.upload_id).length
        if (present >= 2 && can.edit) await runReconcile('rerun-carry-forward', true, byRole, day, { auto: true, quiet: true })
        else if (present >= 1 && can.reconcile) await runReconcile('reconcile-four-files', false, byRole, day, { auto: true, quiet: true })
      } catch { /* can retry reconciliation from the saved date */ }
    }
    // Then every new entry, and every older carry forward entry, against the bank statements and
    // challans of all dates (a payment often reaches the bank a day or more before or after its
    // voucher date). No Rerun all needed; the button stays for edge cases.
    let acrossDates = 0
    if (can.edit) {
      setUploadQueue(prev => ({ ...prev, matching: 'all dates (carry forward)' }))
      try {
        const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/carry-forward/auto-match`, { method: 'POST', cache: 'no-store' })
        const { data } = await parseResponse(response)
        if (response.ok && data) {
          setAllCarry(data)
          acrossDates = safeNumber(data.rerun_all?.collection_matched) + safeNumber(data.rerun_all?.cigarette_matched)
        }
      } catch { /* the dates are reconciled; Rerun all can repeat this step */ }
    }
    batchRef.current = false
    refreshDates()
    loadAllCarry(true)
    setUploading(false)
    const acrossText = acrossDates ? ` · ${acrossDates} carry forward ${acrossDates === 1 ? 'entry' : 'entries'} matched across dates` : ''
    setUploadQueue(prev => ({ ...prev, items: log, phase: 'done', matching: '', summary: `${describeBatch()} · ${orderedDays.map(day => formatDay(day, false)).join(', ')}${acrossText}`, days: orderedDays }))
    // After an upload the page shows what did not match the bank statement — refreshed once.
    if (!compareKey) setViewState('compare')
    if (orderedDays.length && !orderedDays.includes(dateRef.current)) changeDate(orderedDays[0])
    else await loadDate(dateRef.current, { silent: true })
    bumpData()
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
  // options.auto: started by an upload or by the automatic build (no page switch afterwards).
  async function runReconcile(path, isRerun, filesOverride, dateOverride, options = {}) {
    const files = filesOverride || uploadedFiles
    const present = FILE_ROLES.filter(r => files[r.key]?.upload_id) // any subset of the four files
    if (!present.length || busy) return
    if (isRerun && present.length < 2) { setError('Rerun needs at least two of the four documents for this date.'); return }
    const uploadIds = Object.fromEntries(present.map(r => [r.key, files[r.key].upload_id]))
    const endpoint = `${API_BASE}/api/bank-reconciliation/${path}`
    const runDay = dateOverride || reportDate
    isRerun ? setRerunning(true) : setReconciling(true)
    if (!options.quiet) resetNotices()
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
      if (options.quiet) return // an upload batch: the page is refreshed once when the batch ends
      setResult(data)
      setReconciledAt(new Date().toISOString())
      if (!isRerun) setUploadLog([])
      if (isRerun) {
        const nCollection = data.collection_details?.rerun_newly_matched ?? 0
        const nCigarette = data.cigarette_details?.summary?.rerun_newly_matched ?? 0
        const leftCollection = (data.collection_details?.rows || []).filter(isUnmatched).length
        const leftCigarette = (data.cigarette_details?.entries || []).filter(e => !e.bank_matched && !e.pending).length
        const n = nCollection + nCigarette
        setMessage(`${options.auto ? `Rerun ran automatically for ${formatDay(runDay, false)} after the upload` : 'Rerun complete'}: ${n} ${n === 1 ? 'entry' : 'entries'} matched again (food collection ${nCollection}, receipt ${nCigarette}); ${leftCollection + leftCigarette} still in carry forward (food collection ${leftCollection}, receipt ${leftCigarette}).`)
      } else {
        setMessage(`Reconciliation completed and saved for ${formatDay(runDay, false)}.`)
        if (!options.auto && !compareKey) setViewState('compare')
      }
    } catch (err) {
      setError(err?.message || (isRerun ? 'Rerun failed' : 'Reconciliation failed'))
    } finally {
      isRerun ? setRerunning(false) : setReconciling(false)
    }
  }

  // Build the report automatically whenever a date has stored files but no valid report
  // (first upload, a file added or deleted later, or an interrupted upload session).
  // Two or more documents: the rerun logic runs (any editor); one document: an admin builds it.
  useEffect(() => {
    if (!can.edit || restoring || uploading || busy || uploadedCount === 0 || (result && !reportStale)) return
    const rerun = uploadedCount >= 2
    if (!rerun && !can.reconcile) return
    const uploadIds = FILE_ROLES.map(role => uploadedFiles[role.key]?.upload_id || '').join('|')
    const key = `${reportDate}:${uploadIds}`
    if (autoRunKey.current === key) return
    autoRunKey.current = key
    runReconcile(rerun ? 'rerun-carry-forward' : 'reconcile-four-files', rerun, uploadedFiles, reportDate, { auto: true })
  }, [can.edit, can.reconcile, reportDate, restoring, uploading, busy, uploadedCount, uploadedFiles, result, reportStale])

  // ---- Staged edits -------------------------------------------------------------------------
  // The edit dialog stages a change (nothing is sent). The popup shows it; Ctrl+Z / Ctrl+Y undo and
  // redo staged changes; Save (button, popup or Ctrl+S) sends them, one request per entry.
  const effectiveEdits = useMemo(() => {
    const byKey = new Map()
    pendingEdits.forEach(change => {
      const first = byKey.get(change.key)
      byKey.set(change.key, { ...change, before: first ? first.before : change.before })
    })
    return new Map([...byKey].filter(([, change]) => String(change.after).trim() !== String(change.before ?? '').trim()))
  }, [pendingEdits])

  function stageEdit(row, target, value) {
    const key = pendingKeyOf(target)
    if (!key) return
    const isRegister = target.target === 'cigarette'
    const shown = effectiveEdits.get(key)?.after
    const before = target.initialValue ?? (isRegister ? row._cig?.ins_no : row.cheque_no)
    const change = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      key, target, after: value, before: before ?? '', previous: shown ?? before ?? '',
      day: row.report_date || reportDate,
      field: isRegister ? 'Instrument no' : target.field === 'chq_no' ? 'Chq no' : target.field === 'instrument_number' ? 'Instrument number' : target.field === 'remarks' ? 'Remarks' : 'Cheque / reference no',
      label: [row.customer_name, row.document_number].filter(v => v !== null && v !== undefined && v !== '').join(' · ') || `Entry ${target.row_id}`,
    }
    setPendingEdits(list => [...list, change])
    setRedoStack([])
    setLastStaged(change)
    setEditing(null); setEditError('')
  }

  // Plain (non-updater) state changes: an updater with side effects would run twice in StrictMode.
  // The keyboard handler calls the latest version of these through keyActions.
  function undoStaged() {
    if (!pendingEdits.length) return
    const last = pendingEdits[pendingEdits.length - 1]
    setPendingEdits(pendingEdits.slice(0, -1))
    setRedoStack([...redoStack, last])
    setLastStaged({ ...last, undone: true })
  }

  function redoStaged() {
    if (!redoStack.length) return
    const change = redoStack[redoStack.length - 1]
    setRedoStack(redoStack.slice(0, -1))
    setPendingEdits([...pendingEdits, change])
    setLastStaged(change)
  }

  function discardStaged() { setPendingEdits([]); setRedoStack([]); setLastStaged(null) }

  // One entry: carry forward correction (collection / receipt register) or a source-row field.
  async function submitEdit(change) {
    const { target, after, day } = change
    const isCarryReference = ['collection', 'cigarette'].includes(target.target)
    const response = isCarryReference
      ? await apiFetch(`${API_BASE}/api/bank-reconciliation/carry-forward/edit`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ report_date: day, target: target.target, row_id: target.row_id, cheque_no: after }),
      })
      : await apiFetch(`${API_BASE}/api/bank-reconciliation/rows/${target.role}/${target.row_id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ report_date: day, field: target.field, value: after }),
      })
    const { rawText, data } = await parseResponse(response)
    if (!response.ok) throw new Error(describeError(data, rawText, response.status))
    return data
  }

  async function saveStagedEdits() {
    const changes = [...effectiveEdits.values()]
    if (!changes.length || savingEdits) { if (!changes.length) discardStaged(); return }
    setSavingEdits(true); resetNotices()
    const failed = []
    let saved = 0
    for (const change of changes) {
      try { await submitEdit(change); saved += 1 } catch (err) { failed.push({ change, message: err?.message || 'Could not save' }) }
    }
    const failedKeys = new Set(failed.map(f => f.change.key))
    setPendingEdits(list => list.filter(change => failedKeys.has(change.key)))
    setRedoStack([])
    setLastStaged(null)
    if (saved) {
      await loadDate(dateRef.current)
      bumpData()
      loadAllCarry(true)
    }
    if (failed.length) setError(`${saved} of ${changes.length} changes saved. Not saved: ${failed.map(f => `${f.change.label} (${f.message})`).join('; ')}`)
    else setMessage(`${saved} ${saved === 1 ? 'change' : 'changes'} saved; the report was re-checked.`)
    setSavingEdits(false)
  }

  // Leaving the page with unsaved changes asks first.
  useEffect(() => {
    if (!effectiveEdits.size) return undefined
    const warn = e => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [effectiveEdits])

  // Rows shown with their staged value: the row carries _pendingEdit, cells show "before → after".
  const decorateRow = useCallback(row => {
    if (!effectiveEdits.size || !row) return row
    const key = pendingKeyOf(row._editTarget || editTargetOf(row))
    const change = key && effectiveEdits.get(key)
    return change ? { ...row, _pendingEdit: change } : row
  }, [effectiveEdits])

  async function deleteEntry(target, row = null) {
    if (!target || busy || uploading || deletingEntry) return
    const receipt = target.target === 'cigarette' || String(target.role || '').includes('receipt')
    const label = DELETE_LABELS[target.role] || (receipt ? 'receipt register entry' : 'food collection entry')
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
      bumpData()
      setMessage(`${label.charAt(0).toUpperCase()}${label.slice(1)} deleted and report updated.`)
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

  const viewResult = rangeActive ? rangeResult : result
  const storedDetails = viewResult?.collection_details
  const storedRows = Array.isArray(storedDetails?.rows) ? storedDetails.rows : []
  const locationReady = !selectedLocation || locationDocuments !== null
  const locationCode = ({ Coimbatore: '1UE', Irugur: '3LF', Mettupalayam: '1P6', Sulur: '38I', Tirupur: '1UF' })[selectedLocation]
  const rowIsInLocation = row => {
    if (!selectedLocation) return true
    const codes = String(row?.customer_code || '').split(/[,;|]/).map(code => code.trim().toUpperCase())
    return Boolean(locationCode && codes.some(code => code.startsWith(locationCode)))
  }
  // Several dates: rows are filtered by their customer code alone (the per-document check is for one date).
  const locationHasDocument = role => !selectedLocation || rangeActive || Boolean(locationReady && locationDocuments?.[role]?.uploaded)
  const storedBankDetails = viewResult?.bank_statement_details
  const storedBankRows = Array.isArray(storedBankDetails?.rows) ? storedBankDetails.rows : []
  const bankSourceRole = uploadedFiles?.bank_statement?.source_role
  const selectedBankKey = bankSourceRole?.startsWith('tmb_') ? 'tmb' : bankSourceRole?.startsWith('hdfc_') ? 'hdfc' : ''
  const bankAvailableAtLocation = !selectedLocation || rangeActive || Boolean(locationReady && (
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
  const rawCigEntries = Array.isArray(viewResult?.cigarette_details?.entries) ? viewResult.cigarette_details.entries : []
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
  const details = storedDetails && (selectedLocation || rangeActive) ? {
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
  const bankDetails = storedBankDetails && (selectedLocation || rangeActive)
    ? { ...storedBankDetails, rows: bankRows, row_count: bankRows.length, matched: bankRows.filter(row => row.match_status === 'Matched').length }
    : storedBankDetails
  const carryRows = useMemo(() => rows.filter(isUnmatched), [rows])
  const lastEdit = rangeActive ? null : result?.last_edit || null
  const redoEdit = rangeActive ? null : result?.redo_edit || null

  // Ctrl+Z undoes the last staged change, Ctrl+Y / Ctrl+Shift+Z redoes it, Ctrl+S saves the staged
  // changes. Inside a text box the browser's own undo keeps working; nothing runs while the edit
  // dialog is open or a save is in progress.
  const keyActions = useRef({})
  keyActions.current = { editing, savingEdits, hasPending: pendingEdits.length > 0, hasRedo: redoStack.length > 0, undoStaged, redoStaged, saveStagedEdits }
  useEffect(() => {
    function onKey(e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      const a = keyActions.current
      if (a.editing || a.savingEdits) return
      if (key === 's' && a.hasPending) { e.preventDefault(); a.saveStagedEdits(); return }
      const wantsUndo = key === 'z' && !e.shiftKey
      const wantsRedo = key === 'y' || (key === 'z' && e.shiftKey)
      if (!wantsUndo && !wantsRedo) return
      const t = e.target
      if (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable)) return
      if (wantsUndo && a.hasPending) { e.preventDefault(); a.undoStaged() }
      else if (wantsRedo && a.hasRedo) { e.preventDefault(); a.redoStaged() }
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
    cigarette: safeNumber(viewResult?.rerun ? viewResult?.cigarette_details?.summary?.rerun_newly_matched : 0),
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
  const recon = viewResult?.reconciliation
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
    return { reconciledBillCount: selectedLocation || rangeActive ? stats.length : (stats.length || reconBills.length || safeNumber(recon?.bill_count)) }
  }, [rows, reconBills, recon, selectedLocation, rangeActive])
  const shownDocumentTotal = documentTotal
  // The ring and bar show how many of the documents in the table are reconciled (matched), not amounts.
  const reconciledPct = dash.documents > 0 ? dash.matched / dash.documents * 100 : 0

  const counts = {
    collection: viewResult ? rows.length : null,
    receipt: viewResult ? cigEntries.length : null,
    bank: selectedLocation || rangeActive ? bankRows.length : (bankStatementCounts?.total ?? (result ? bankRows.length : null)),
    partial: viewResult ? partialRows.length : null,
    excess: viewResult ? excessRows.length : null,
  }
  const goUpload = () => setView('upload')
  const dateScoped = !DATELESS_VIEWS.has(view) // modules that show one report date
  // Which source file each module is built from, so an empty module can say what it is waiting for.
  const VIEW_NEEDS = { collection: 'collection_sheet', receipt: 'cig_receipt_sheet', partial: 'collection_sheet', excess: 'collection_sheet', bank: 'bank_statement' }
  const missingRoles = rangeActive ? [] : result?.pending?.missing_roles || []
  const ownFileMissing = dateScoped && VIEW_NEEDS[view] && missingRoles.includes(VIEW_NEEDS[view])
    ? FILE_ROLES.find(r => r.key === VIEW_NEEDS[view])?.label : ''

  const value = {
    initial,
    reportDate,
    locations,
    rangeDates,
    setRangeDates,
    rangeSpan,
    setRangeSpan,
    rangeActive,
    rangeLoading,
    pendingEdits,
    effectiveEdits,
    redoStack,
    savingEdits,
    lastStaged,
    setLastStaged,
    stageEdit,
    undoStaged,
    redoStaged,
    discardStaged,
    saveStagedEdits,
    decorateRow,
    requestChoice,
    rerunHint,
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
    compareKey,
    pinned,
    pinModule,
    unpinModule,
    openCompare,
    setCompareKey,
    uploadLog,
    setUploadLog,
    uploadQueue,
    closeUploadQueue,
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
    result: viewResult,
    dayResult: result,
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
      {mergePrompt && <MergeDialog prompt={mergePrompt} onAnswer={answerMerge} />}
      {deleteConfirmation && (
        <div className="modal-backdrop delete-confirm-backdrop" onMouseDown={event => {
          if (event.target === event.currentTarget) resolveDeleteConfirmation(false)
        }}>
          <section className="modal delete-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-confirm-title" aria-describedby="delete-confirm-message">
            <h3 id="delete-confirm-title">{deleteConfirmation.title}</h3>
            <p id="delete-confirm-message" style={{ whiteSpace: 'pre-line' }}>{deleteConfirmation.message}</p>
            <div className="modal-actions">
              {deleteConfirmation.choices ? deleteConfirmation.choices.map(choice => (
                <button key={choice.value} type="button" className={choice.className || 'secondary'} onClick={() => resolveDeleteConfirmation(choice.value)}>{choice.label}</button>
              )) : <>
                <button type="button" className="secondary" onClick={() => resolveDeleteConfirmation(false)}>{deleteConfirmation.noLabel}</button>
                <button type="button" className={deleteConfirmation.yesClass} onClick={() => resolveDeleteConfirmation(true)}>{deleteConfirmation.yesLabel}</button>
              </>}
            </div>
          </section>
        </div>
      )}
    </ReportCtx.Provider>
  )
}

// Same context, or null outside <ReportProvider> (DataTable uses it for staged edits / date range).
export function useOptionalReport() {
  return useContext(ReportCtx)
}

export function useReport() {
  const ctx = useContext(ReportCtx)
  if (!ctx) throw new Error('useReport must be used inside <ReportProvider>')
  return ctx
}
