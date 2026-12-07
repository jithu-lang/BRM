import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

function resolveApiBase() {
  const configured = import.meta.env.VITE_API_BASE_URL // '' means "same origin" (API behind the same web server)
  if (configured !== undefined) return String(configured).replace(/\/+$/, '')
  if (typeof window === 'undefined') return 'http://127.0.0.1:8000'
  const { protocol, hostname } = window.location
  return ['localhost', '127.0.0.1', ''].includes(hostname) ? 'http://127.0.0.1:8000' : `${protocol}//${hostname}:8000`
}
const API_BASE = resolveApiBase()

const FILE_ROLES = [
  { key: 'bank_statement', label: 'Bank Statement', description: 'Bank statement for the reconciliation date' },
  { key: 'collection_sheet', label: 'Collection File', description: 'Collection / sales receipt report' },
  { key: 'challan_statement', label: 'Challan File', description: 'Cheque challan or deposit summary' },
  { key: 'cig_receipt_sheet', label: 'Cigarette Receipts', description: 'Cigarette receipt register' },
]

const NAV = [
  { key: 'upload', label: 'Upload Files', icon: '↑' },
  { key: 'collection', label: 'Collection Details', icon: '▤' },
  { key: 'bank', label: 'Bank Statement', icon: '▦' },
  { key: 'carry', label: 'Carry Forward', icon: '↷' },
  { key: 'partial', label: 'Partially Paid', icon: '◑' },
  { key: 'excess', label: 'Excess Amount', icon: '＋' },
]

const safeNumber = (v) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0 }
const formatAmount = (v) => safeNumber(v).toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })
const formatPlain = (v) => safeNumber(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const display = (v) => (v === null || v === undefined || v === '' ? '—' : String(v))
const has = (v) => v !== null && v !== undefined && v !== ''
const isUnmatched = (r) => r.bank_particulars?.matched === false

// BRT voucher (cigarette register) shown beside the PY / collection number in every module
const brtLabel = (b) => [b?.vr_no, b?.vr_date].filter(has).join(' · ')
const brtsOf = (r) => (Array.isArray(r?.brts) ? r.brts : r?.brt ? [r.brt] : [])

const joinList = (a) => (Array.isArray(a) ? a.filter(has).join(', ') : '')
const outletText = r => [r.customer_name, r.customer_code].filter(has).join(' ')
const billText = r => [r.doc_date, r.document_type, r.document_number].filter(has).join(' ')
const salesmanText = r => [r.salesman_name, r.salesman_code].filter(has).join(' ')
const outletCell = r => (
  <div className="cell"><b>{display(r.customer_name)}</b>{has(r.customer_code) && <span className="sub">{r.customer_code}</span>}</div>
)
const billCell = r => (
  <div className="cell">
    <span className="sub">{display(r.doc_date)}</span>
    <span className="sub">{display(r.document_type)}</span>
    <b>{display(r.document_number)}</b>
  </div>
)
const salesmanCell = r => (
  <div className="cell"><b>{display(r.salesman_name)}</b><span className="sub">{display(r.salesman_code)}</span></div>
)

// Cigarette tables: BRT date on its own line above the BRT number.
function BrtBlock({ b }) {
  return (
    <>
      {has(b?.vr_date) && <span className="sub">{b.vr_date}</span>}
      {has(b?.vr_no) && <span className="brt">{b.vr_no}</span>}
    </>
  )
}

function CollectionNumberCell({ r }) {
  return (
    <div className="cell">
      <b>{display(r.collection_number)}</b>
      {r._cig && brtsOf(r).map((b, i) => <BrtBlock key={`${b.vr_no || 'brt'}-${i}`} b={b} />)}
    </div>
  )
}

// Bill column of the cigarette tables: the bill plus its related entries
// (collection / PY number, then BRT date above the BRT number).
const cigBillText = r => [billText(r), r.collection_number, ...brtsOf(r).flatMap(b => [b.vr_date, b.vr_no])].filter(has).join(' ')
const cigBillCell = r => (
  <div className="cell center">
    {has(r.doc_date) && <span className="sub">{r.doc_date}</span>}
    {has(r.document_type) && <span className="sub">{r.document_type}</span>}
    {has(r.document_number) && <b>{r.document_number}</b>}
    {has(r.collection_number) && <span className="sub">{r.collection_number}</span>}
    {brtsOf(r).map((b, i) => <BrtBlock key={`${b.vr_no || 'brt'}-${i}`} b={b} />)}
  </div>
)


// Match state of a collection row: { label, tone: ok | bad | muted, reason }.
function matchState(r) {
  const bp = r.bank_particulars
  if (r._cig) {
    if (r._cig.pending) return { label: 'Pending', tone: 'muted', reason: r._reason }
    return { label: r._cig.bank_matched ? 'Matched' : 'Unmatched', tone: r._cig.bank_matched ? 'ok' : 'bad', reason: r._reason }
  }
  if (r._reason) return { label: 'Unmatched', tone: 'bad', reason: r._reason }
  const label = bp?.status || (bp?.matched ? 'Matched' : 'Unmatched')
  const low = String(label).toLowerCase()
  return { label, tone: low === 'matched' ? 'ok' : low.includes('unmatched') ? 'bad' : 'muted', reason: bp?.reason }
}

// Green / red dot instead of a "Match status" column (saves a column of width).
function StatusDot({ tone, label, reason }) {
  const title = reason ? `${label} — ${reason}` : label
  return <i className={`status-mark ${tone}`} role="img" aria-label={title} title={title} />
}

// Instrument/cheque: the collection cheque reference sits top-left in the light "sub" style
// (like the Bill column's date/type lines); the matched bank transaction / challan ref is bold below it.
// The dot at the left is the match status.
function InstrumentCell({ r }) {
  const cheque = has(r.cheque_no) ? <span className="sub">{r.cheque_no}</span> : null
  const bp = r.bank_particulars
  let main = null
  let how = null
  if (r._cig) {
    if (r._cig.bank_matched && has(r._cig.transaction_no)) main = <b className="wrap">{r._cig.transaction_no}</b>
    else if (!r._cig.bank_matched && r._reason) how = <span className={r._cig.pending ? 'tiny' : 'tiny bad-text'}>{r._reason}</span>
  } else if (bp?.source && bp.matched) {
    if (bp.source === 'bank_statement' && has(bp.instrument_number)) main = <b>{display(bp.instrument_number)}</b>
    else if (bp.source === 'challan') main = <b>{display(bp.reference)}</b>
    if (main && bp.matched_by) how = <span className="tiny">{bp.matched_by}</span>
  }
  const state = matchState(r)
  return (
    <div className="with-dot">
      <StatusDot {...state} />
      <div className="cell">{cheque}{main || <span className="none">—</span>}{how}</div>
    </div>
  )
}


// outlet | salesman | bill | amount | collected | Instrument/cheque (with match dot)
// `text` feeds search / filter / sort, `render` draws the cell.
const COLUMNS = [
  { key: 'outlet', label: 'Outlet', text: outletText, render: outletCell },
  { key: 'bill', label: 'Bill', text: billText, render: billCell },
  {
    key: 'amount', label: 'Bill amount', numeric: true, value: r => safeNumber(r.document_amount),
    text: r => [r.payment_mode, r.document_amount].filter(has).join(' '),
    render: r => (has(r.document_amount) ? <span className="amt">{formatAmount(r.document_amount)}</span> : <span className="none">—</span>),
  },
  {
    key: 'collected', label: 'Collected', numeric: true, value: r => safeNumber(r.collected_amount),
    text: r => [r.collection_mode, r.collection_date, r.collected_amount].filter(has).join(' '),
    render: r => (
      <div className="cell">
        <span className="sub">{display(r.collection_mode)}</span>
        <span className="sub">{display(r.collection_date)}</span>
        <span className="money">{formatPlain(r.collected_amount)}</span>
      </div>
    ),
  },
  {
    key: 'collection_number', label: 'Collection number',
    text: r => [r.collection_number, ...(r._cig ? brtsOf(r).flatMap(b => [b.vr_date, b.vr_no]) : [])].filter(has).join(' '),
    render: r => <CollectionNumberCell r={r} />,
  },
  {
    key: 'instrument', label: 'Instrument/cheque',
    text: r => (r._cig
      ? [r.cheque_no, r._cig.transaction_no]
      : [r.cheque_no, r.bank_particulars?.instrument_number, r.bank_particulars?.reference, r.bank_particulars?.matched_by]).filter(has).concat(matchState(r).label, matchState(r).reason || []).join(' '),
    render: r => <InstrumentCell r={r} />,
  },
]

// "With cigarette" tables: no Collection number column; PY / BRT entries sit in the Bill column.
const CIG_COLUMNS = COLUMNS
  .filter(c => c.key !== 'collection_number')
  .map(c => (c.key === 'bill' ? { ...c, center: true, text: cigBillText, render: cigBillCell } : c))

const SALESMAN_COLUMN = {
  key: 'salesman', label: 'Salesman',
  text: r => [r.salesman_name, r.salesman_code, r.salesman_type].filter(has).join(' '),
  render: r => (
    <div className="cell">
      <b>{display(r.salesman_name)}</b>
      <span className="sub">{display(r.salesman_code)}{has(r.salesman_type) ? ` · ${r.salesman_type}` : ''}</span>
    </div>
  ),
}
// Keep the cigarette table unchanged; restore salesman only in the regular collection table.
const COLLECTION_COLUMNS_WITH_SALESMAN = [COLUMNS[0], SALESMAN_COLUMN, ...COLUMNS.slice(1)]

const CSV_COLUMNS = [
  ['Customer Name', r => r.customer_name], ['Customer Code', r => r.customer_code],
  ['Doc Date', r => r.doc_date], ['Doc Type', r => r.document_type], ['Doc Number', r => r.document_number],
  ['Payment Mode', r => r.payment_mode], ['Doc Amount', r => r.document_amount],
  ['Collection Mode', r => r.collection_mode], ['Collection Date', r => r.collection_date], ['Collected Amount', r => r.collected_amount],
  ['PY No', r => r.collection_number], ['BRT No', r => r._cig ? brtsOf(r).map(b => b.vr_no).join(', ') : null],
  ['BRT Date', r => r._cig ? brtsOf(r).map(b => b.vr_date).join(', ') : null],
  ['Instrument/Cheque', r => r._cig ? (r._cig.bank_matched ? r._cig.transaction_no : null) : r.bank_particulars?.matched ? (r.bank_particulars?.instrument_number || r.bank_particulars?.reference) : null],
  ['Match Status', r => r._cig ? (r._cig.pending ? 'Pending' : r._cig.bank_matched ? 'Matched' : 'Unmatched') : r._reason ? 'Unmatched' : r.bank_particulars?.status],
  ['Mismatch Reason', r => r._reason || r.bank_particulars?.reason], ['Matched By', r => r.bank_particulars?.matched_by], ['Cheque No (collection file)', r => r.cheque_no],
]


const CSV_COLUMNS_WITH_SALESMAN = [
  ['Customer Name', r => r.customer_name], ['Customer Code', r => r.customer_code],
  ['Salesman Name', r => r.salesman_name], ['Salesman Code', r => r.salesman_code], ['Salesman Type', r => r.salesman_type],
  ...CSV_COLUMNS.slice(2),
]

// ---- Carry forward (unmatched entries): uses the base columns (no salesman insertion) ----
const CARRY_COLUMNS = COLUMNS
// All Dates view: which saved date an entry came from.
const DATE_COLUMN = {
  key: 'report_date', label: 'Report date', text: r => r._date || '',
  render: r => <b>{formatDay(r._date, false)}</b>,
}

// All Dates uses one combined table. Imported Excel rows have Remarks/Credit;
// reconciliation rows have the reconciliation columns. Missing values display as a dash.
const IMPORTED_REMARKS_COLUMN = {
  key: 'imported_remarks', label: 'Remarks',
  text: r => String(r.remarks || ''),
  render: r => <span>{display(r.remarks)}</span>,
}
const IMPORTED_CREDIT_COLUMN = {
  key: 'imported_credit', label: 'Credit',
  text: r => String(r.credit || ''),
  render: r => <span className="amt">{display(r.credit)}</span>,
}
const allDatesColumns = base => [
  DATE_COLUMN,
  IMPORTED_REMARKS_COLUMN,
  IMPORTED_CREDIT_COLUMN,
  ...base.map(column => column.key === 'collected'
    ? {
        ...column,
        render: r => has(r.collected_amount)
          ? column.render(r)
          : <span className="none">—</span>,
      }
    : column),
]
const ALL_CARRY_CSV_COLUMNS = [
  ['Report Date', r => r._date],
  ['Remarks', r => r.remarks],
  ['Credit', r => r.credit],
  ...CSV_COLUMNS,
]

// ---- Partially paid ----
const refsCell = r => (
  <div className="cell">
    <b>{display(joinList(r.collection_numbers))}</b>
    {brtsOf(r).map((b, i) => <span className="brt" key={`${b.vr_no || 'brt'}-${i}`}>{brtLabel(b)}</span>)}
    <span className="sub">Cheque: {display(joinList(r.cheque_numbers))}</span>
  </div>
)
const refsText = r => [joinList(r.collection_numbers), ...brtsOf(r).map(brtLabel), joinList(r.cheque_numbers)].join(' ')

const PARTIAL_COLUMNS = [
  { key: 'outlet', label: 'Outlet', text: outletText, render: outletCell },
  { key: 'salesman', label: 'Salesman', text: salesmanText, render: salesmanCell },
  { key: 'bill', label: 'Bill', text: billText, render: billCell },
  { key: 'amount', label: 'Bill amount', numeric: true, value: r => safeNumber(r.document_amount), text: r => String(r.document_amount ?? ''), render: r => <span className="amt">{formatAmount(r.document_amount)}</span> },
  {
    key: 'collected', label: 'Collected', numeric: true, value: r => safeNumber(r.collected_amount), text: r => String(r.collected_amount ?? ''),
    render: r => (
      <div className="cell">
        <span className="money">{formatPlain(r.collected_amount)}</span>
        <span className="tiny">{safeNumber(r.percent_collected)}% of bill</span>
      </div>
    ),
  },
  { key: 'balance', label: 'Balance due', numeric: true, value: r => safeNumber(r.balance), text: r => String(r.balance ?? ''), render: r => <span className="balance due">{formatAmount(r.balance)}</span> },
  { key: 'refs', label: 'Collection / cheque', text: refsText, render: refsCell },
]

// ---- Excess amount ----
const EXCESS_COLUMNS = [
  { key: 'kind', label: 'Type', text: r => r.kind, render: r => <span className="badge warn">{display(r.kind)}</span> },
  { key: 'outlet', label: 'Outlet', text: outletText, render: outletCell },
  { key: 'salesman', label: 'Salesman', text: salesmanText, render: salesmanCell },
  { key: 'bill', label: 'Bill', text: billText, render: r => (has(r.document_number) ? billCell(r) : <span className="none">—</span>) },
  { key: 'base', label: 'Expected', numeric: true, value: r => safeNumber(r.base_amount), text: r => String(r.base_amount ?? ''), render: r => <span className="amt">{formatAmount(r.base_amount)}</span> },
  { key: 'received', label: 'Received', numeric: true, value: r => safeNumber(r.received_amount), text: r => String(r.received_amount ?? ''), render: r => <span className="money">{formatPlain(r.received_amount)}</span> },
  { key: 'excess', label: 'Excess', numeric: true, value: r => safeNumber(r.excess_amount), text: r => String(r.excess_amount ?? ''), render: r => <span className="balance due">{formatAmount(r.excess_amount)}</span> },
  { key: 'refs', label: 'Collection / cheque', text: refsText, render: refsCell },
]

function describeError(data, rawText, status) {
  if (typeof data?.detail === 'string') return data.detail
  if (data?.detail) return JSON.stringify(data.detail, null, 2)
  return rawText || `HTTP ${status}`
}

// Reusable searchable / filterable / sortable table used by every module.
// ---------------------------------------------------------------------------
// Report date helpers. Every upload and every saved report belongs to one date
// (YYYY-MM-DD, local calendar day); the whole page works on the selected date.
// ---------------------------------------------------------------------------
const DateCtx = createContext('')
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const pad2 = n => String(n).padStart(2, '0')
function todayIso() {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
function validIso(value) {
  if (!ISO_DAY.test(value || '')) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}
function shiftDay(iso, delta) {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(y, m - 1, d + delta)
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
}
function formatDay(iso, long = true) {
  if (!validIso(iso)) return iso || ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', long
    ? { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }
    : { day: '2-digit', month: 'short', year: 'numeric' })
}
function formatStamp(value) {
  const dt = value ? new Date(value.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(value) ? value : `${value}Z`) : null
  return dt && !Number.isNaN(dt.getTime()) ? dt.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
}
function initialFromUrl() {
  try {
    const q = new URLSearchParams(window.location.search)
    const date = q.get('date')
    const view = q.get('view')
    return { date: validIso(date) ? date : todayIso(), view: NAV.some(n => n.key === view) ? view : 'upload' }
  } catch { return { date: todayIso(), view: 'upload' } }
}

function DateFilter({ date, onChange, dates }) {
  const today = todayIso()
  return (
    <div className="date-filter" role="group" aria-label="Filter by date">
      <span className="date-filter-label">Report date</span>
      <div className="date-controls">
        <button type="button" className="date-step" aria-label="Previous day" onClick={() => onChange(shiftDay(date, -1))}>‹</button>
        <input className="date-field" type="date" value={date} max="9999-12-31" onChange={e => validIso(e.target.value) && onChange(e.target.value)} aria-label="Report date" />
        <button type="button" className="date-step" aria-label="Next day" onClick={() => onChange(shiftDay(date, 1))}>›</button>
        <button type="button" className="date-today" disabled={date === today} onClick={() => onChange(today)}>Today</button>
      </div>
      <select className="date-saved" value="" onChange={e => e.target.value && onChange(e.target.value)} aria-label="Jump to a saved date" disabled={!dates.length}>
        <option value="">{dates.length ? `Saved dates (${dates.length})` : 'No saved dates yet'}</option>
        {dates.map(d => (
          <option key={d.date} value={d.date}>{formatDay(d.date, false)} · {d.uploads} file{d.uploads === 1 ? '' : 's'}{d.has_report ? ' · report' : ''}</option>
        ))}
      </select>
    </div>
  )
}

// Drag-and-drop (or click) target. Any number of files, in any order: each one is recognised from its headers.
function DropZone({ disabled, busyText, onFiles }) {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files')
  function over(e) { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = disabled ? 'none' : 'copy' }
  function enter(e) { if (!hasFiles(e) || disabled) return; e.preventDefault(); depth.current += 1; setDragging(true) }
  function leave(e) { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false) }
  function drop(e) {
    if (!hasFiles(e)) return
    e.preventDefault(); depth.current = 0; setDragging(false)
    if (!disabled && e.dataTransfer.files?.length) onFiles(Array.from(e.dataTransfer.files))
  }
  return (
    <label
      className={`file-picker ${dragging ? 'dragging' : ''} ${disabled ? 'disabled' : ''}`}
      onDragEnter={enter} onDragOver={over} onDragLeave={leave} onDrop={drop}
    >
      <input type="file" multiple accept=".csv,.xlsx,.xls" disabled={disabled}
        onChange={e => { const picked = Array.from(e.target.files || []); e.target.value = ''; if (picked.length) onFiles(picked) }} />
      <span className="file-icon">↑</span>
      <strong>{disabled ? busyText : dragging ? 'Drop to upload' : 'Drag & drop your files here, or browse'}</strong>
      <small>Bank statement, collection, challan and cigarette receipt files · CSV, XLSX or XLS · any order</small>
    </label>
  )
}

// ---------------------------------------------------------------------------
// Carry forward: correct a typo in an entry (edit icon -> dialog -> Save), undo once.
// ---------------------------------------------------------------------------
// A collection row is edited in the collection file; a register-only row in the cigarette register.
const editTargetOf = r => (
  typeof r.id === 'number' ? { target: 'collection', row_id: r.id }
    : r._cig?.register_row_id != null ? { target: 'cigarette', row_id: r._cig.register_row_id } : null
)

const editColumn = onEdit => ({
  key: 'edit', label: 'Edit', noFilter: true, center: true, text: () => '',
  render: r => (editTargetOf(r)
    ? <button type="button" className="icon-btn" aria-label="Edit this entry" title="Correct a typo in this entry" onClick={() => onEdit(r)}>✎</button>
    : null),
})

function EditEntryDialog({ row, saving, error, onSave, onClose }) {
  const target = editTargetOf(row)
  const isRegister = target?.target === 'cigarette'
  const [cheque, setCheque] = useState(String(row.cheque_no ?? ''))
  const [amount, setAmount] = useState(String(row.collected_amount ?? ''))
  const first = useRef(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])
  const amountNumber = Number(String(amount).replace(/,/g, ''))
  const invalid = !cheque.trim() || !(amountNumber > 0)
  const unchanged = cheque.trim() === String(row.cheque_no ?? '').trim() && amountNumber === safeNumber(row.collected_amount)
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose() }}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="Correct entry"
        onSubmit={e => { e.preventDefault(); if (!invalid && !unchanged && !saving) onSave(target, cheque.trim(), amountNumber) }}>
        <h3>Correct entry</h3>
        <p className="helper">
          {display(row.customer_name)}{has(row.document_number) ? ` · ${row.document_number}` : ''}
          {isRegister ? ' · cigarette register' : ' · collection file'}
        </p>
        <label>{isRegister ? 'Instrument no (register)' : 'Cheque / reference no'}
          <input ref={first} value={cheque} onChange={e => setCheque(e.target.value)} />
        </label>
        <label>{isRegister ? 'Debit amount' : 'Collected amount'}
          <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
        </label>
        {error && <div className="notice error">{error}</div>}
        <p className="helper">Saving re-checks the entry. If it now matches it leaves Carry forward. You can undo this correction once.</p>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="primary" disabled={invalid || unchanged || saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  )
}

function DataTable({ columns, rows, csvName, csvColumns, emptyText, minWidth, placeholder, actions, onVisibleRows }) {
  const reportDate = useContext(DateCtx)
  const reportVisible = useRef(onVisibleRows)
  reportVisible.current = onVisibleRows
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState({})
  const [sort, setSort] = useState({ key: null, dir: 'asc' })

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const active = columns.filter(c => filters[c.key]).map(c => [c, filters[c.key].toLowerCase()])
    let out = rows.filter(row => {
      if (q && !columns.some(c => c.text(row).toLowerCase().includes(q))) return false
      return active.every(([c, f]) => c.text(row).toLowerCase().includes(f))
    })
    if (sort.key) {
      const col = columns.find(c => c.key === sort.key)
      if (col) {
        out = [...out].sort((a, b) => {
          const cmp = col.value ? col.value(a) - col.value(b) : col.text(a).localeCompare(col.text(b), undefined, { numeric: true })
          return sort.dir === 'asc' ? cmp : -cmp
        })
      }
    }
    return out
  }, [rows, columns, search, filters, sort])

  // Tell the parent which rows are currently shown (after search / column filters).
  useEffect(() => { reportVisible.current?.(visibleRows) }, [visibleRows])

  function toggleSort(key) {
    setSort(prev => prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' })
  }

  function exportCsv() {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const cols = csvColumns || columns.map(c => [c.label, c.text])
    const lines = [cols.map(([label]) => esc(label)).join(',')]
    visibleRows.forEach(r => lines.push(cols.map(([, get]) => esc(get(r))).join(',')))
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = (csvName || 'export.csv').replace(/\.csv$/i, `_${reportDate || 'all'}.csv`)
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <>
      <div className="register-toolbar">
        <input className="register-search" placeholder={placeholder || 'Search…'} value={search} onChange={e => setSearch(e.target.value)} />
        <span className="row-count">Showing {visibleRows.length.toLocaleString('en-IN')} of {rows.length.toLocaleString('en-IN')}</span>
        {actions}
        <button className="outline" onClick={() => window.print()}>Print</button>
        <button className="outline blue" onClick={exportCsv}>Export (CSV)</button>
      </div>
      <div className="table-wrap">
        <table className="bill-table" style={minWidth ? { minWidth } : undefined}>
          <thead>
            <tr>
              {columns.map(c => (
                <th key={c.key} className={[c.center && 'center', c.noFilter && 'narrow'].filter(Boolean).join(' ') || undefined} onClick={c.noFilter ? undefined : () => toggleSort(c.key)}>
                  <div className="th-label">{c.label}{!c.noFilter && <span className="sort">{sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : '▴▾'}</span>}</div>
                  {!c.noFilter && <input
                    aria-label={`Filter ${c.label}`}
                    placeholder="Filter…"
                    value={filters[c.key] || ''}
                    onClick={e => e.stopPropagation()}
                    onChange={e => setFilters(prev => ({ ...prev, [c.key]: e.target.value }))}
                  />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, idx) => (
              <tr key={idx}>{columns.map(c => <td key={c.key} className={c.center ? 'center' : undefined}>{c.render(row)}</td>)}</tr>
            ))}
            {!visibleRows.length && <tr><td className="empty" colSpan={columns.length}>{emptyText || 'No rows match the current filters.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  )
}

function ModuleHeader({ title, subtitle, chip }) {
  const reportDate = useContext(DateCtx)
  return (
    <div className="register-heading">
      <div>
        <h2>{title} {reportDate && <span className="date-tag">{formatDay(reportDate, false)}</span>}</h2>
        <p className="helper">{subtitle}</p>
      </div>
      {chip && <div className="chip">{chip}</div>}
    </div>
  )
}

function Stats({ items }) {
  return (
    <div className="stat-strip">
      {items.map(([label, value]) => (
        <div className="stat" key={label}><span>{label}</span><strong>{value}</strong></div>
      ))}
    </div>
  )
}

// Two toggle buttons. Pick one to see that table; keep both pressed to see them in one table.
const CIG_BUTTONS = [
  { key: 'without', label: 'Collection file' },
  { key: 'only', label: 'Cigarette file' },
]

function CigSwitch({ value, onChange, hint }) {
  const pressed = key => value === 'both' || value === key
  function toggle(key) {
    const next = { without: pressed('without'), only: pressed('only') }
    next[key] = !next[key]
    if (!next.without && !next.only) return // at least one table stays selected
    onChange(next.without && next.only ? 'both' : next.only ? 'only' : 'without')
  }
  return (
    <div className="mode-switch-row">
      <div className="mode-buttons" role="group" aria-label="Cigarette register entries">
        {CIG_BUTTONS.map(m => (
          <button key={m.key} type="button" aria-pressed={pressed(m.key)}
            className={`mode-btn ${pressed(m.key) ? 'active' : ''}`} onClick={() => toggle(m.key)}>{m.label}</button>
        ))}
      </div>
      <span className="switch-hint">{value === 'both' ? hint.both : value === 'only' ? hint.only : 'Select both files to see them in one table'}</span>
    </div>
  )
}

// Merge for "Both": a collection row that has a cigarette entry is shown once (the cigarette
// version, with its PY/BRT in the Bill column); everything else follows.
function mergeBoth(plainRows, cigRows) {
  const linked = new Set(cigRows.map(r => r.id))
  return [...plainRows.filter(r => !linked.has(r.id)), ...cigRows]
}

function NoResult({ onGo, extra }) {
  return (
    <section className="panel empty-state">
      <h2>Nothing to show yet</h2>
      <p className="helper">Upload a file for this date to fill this module. The other files can follow in any order.</p>
      <button className="primary" onClick={onGo}>Go to Upload & Reconcile</button>
      {extra}
    </section>
  )
}

// Cigarette register entries drawn in the same shape as collection rows, so every
// table keeps identical headers. Matched entries borrow outlet / salesman / bill from
// the collection file; the rest fall back to the register's own customer and amount.
function buildCigRows(entries, rowById) {
  const out = []
  entries.forEach((e, i) => {
    const brt = { vr_no: e.vr_no, vr_date: e.vr_date }
    // Register entries are reconciled with the bank statement only (not with the collection file).
    const reason = e.bank_matched ? null : (e.bank_reason || 'Not matched in the bank statement')
    // Bill amount in the cigarette table is the register's Debit amount. When one entry covers
    // several bills each bill keeps its own amount, so totals are not counted twice.
    const debit = safeNumber(e.debit) > 0 ? e.debit : e.amount
    const cig = { entry: i, register_row_id: e.row_id, bank_matched: Boolean(e.bank_matched), pending: Boolean(e.pending), collection_matched: Boolean(e.collection_matched), amount: e.amount, transaction_no: e.bank_transaction_no || null }
    const found = (e.collection_row_ids || []).map(id => rowById.get(id)).filter(Boolean)
    if (found.length) {
      found.forEach(r => out.push({ ...r, ...(found.length === 1 ? { document_amount: debit } : {}), brt, _reason: reason, _cig: cig }))
    } else {
      out.push({
        id: `cig-${i}`, collection_number: null, customer_name: e.customer || e.ledger, customer_code: e.customer_code || null,
        salesman_name: null, salesman_code: null, doc_date: null, document_type: null, document_number: null,
        document_amount: debit, collected_amount: e.amount, collection_mode: e.instrument, collection_date: e.ref_date,
        cheque_no: e.ins_no, brt, bank_particulars: null, _reason: reason, _cig: cig,
      })
    }
  })
  return out
}

function App() {
  const initial = useMemo(initialFromUrl, [])
  const [reportDate, setReportDate] = useState(initial.date) // the date the whole page is showing
  const [dates, setDates] = useState([]) // dates that have stored uploads / reports
  const [restoring, setRestoring] = useState(true)
  const [reconciledAt, setReconciledAt] = useState('')
  const loadSeq = useRef(0)
  const autoRunKey = useRef('')
  const dateRef = useRef(initial.date)
  const [view, setView] = useState(initial.view)
  const [uploadLog, setUploadLog] = useState([]) // result of each dropped file: { id, name, status, message }
  const [uploadedFiles, setUploadedFiles] = useState({})
  const [uploading, setUploading] = useState(false)
  const [deletingUpload, setDeletingUpload] = useState('')
  const [reconciling, setReconciling] = useState(false)
  const [rerunning, setRerunning] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [debugInfo, setDebugInfo] = useState(null)
  const [result, setResult] = useState(null) // full reconcile response
  const [editing, setEditing] = useState(null) // carry forward row being corrected
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState('')
  const [cigMode, setCigMode] = useState('without') // collection module: without | only | both
  const [cigModeCarry, setCigModeCarry] = useState('without')
  const [cigModePartial, setCigModePartial] = useState('without')
  const [carryScope, setCarryScope] = useState('current') // Carry forward page: current | all dates
  const [allCarry, setAllCarry] = useState(null) // unmatched entries of every saved date
  const [allCarryLoading, setAllCarryLoading] = useState(false)
  const [allCarryError, setAllCarryError] = useState('')
  const allCarrySeq = useRef(0)

  const uploadedCount = FILE_ROLES.filter(r => uploadedFiles[r.key]?.upload_id).length
  const allFilesUploaded = uploadedCount === FILE_ROLES.length
  const busy = reconciling || rerunning
  // The saved report was built from other files than the ones now stored for this date.
  const reportStale = Boolean(result?.uploaded_files) && uploadedCount > 0 &&
    FILE_ROLES.some(r => (result.uploaded_files[r.key]?.upload_id || '') !== (uploadedFiles[r.key]?.upload_id || ''))

  function resetNotices() { setMessage(''); setError(''); setDebugInfo(null) }

  const refreshDates = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/api/bank-reconciliation/dates`, { cache: 'no-store' })
      if (response.ok) setDates((await response.json()).dates || [])
    } catch { /* the date list is a convenience; ignore */ }
  }, [])

  // Load everything stored for a date: its uploads and its saved report. Only the
  // upload form (chosen file / document type) starts fresh; results come back as saved.
  const loadDate = useCallback(async (day) => {
    const seq = ++loadSeq.current
    setRestoring(true)
    try {
      const response = await fetch(`${API_BASE}/api/bank-reconciliation/state?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`Could not load ${day} (HTTP ${response.status}).`)
      const data = await response.json()
      if (seq !== loadSeq.current) return // a newer date was picked meanwhile
      const restored = {}
      Object.entries(data.uploads || {}).forEach(([role, up]) => {
        restored[role] = { upload_id: up.upload_id, filename: up.file_name, file_size: up.file_size, role_label: up.role_label }
      })
      setUploadedFiles(restored)
      setResult(data.report || null)
      setReconciledAt(data.reconciled_at || '')
    } catch (err) {
      if (seq !== loadSeq.current) return
      setUploadedFiles({}); setResult(null); setReconciledAt('')
      setError(err?.message || 'Could not load the saved data for this date.')
    } finally {
      if (seq === loadSeq.current) setRestoring(false)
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

  // All Dates combines the independent historical Excel import and saved reconciliation reports.
  useEffect(() => {
    if (view !== 'carry' || carryScope !== 'all') return
    const seq = ++allCarrySeq.current
    setAllCarryLoading(true); setAllCarryError('')
    fetch(`${API_BASE}/api/bank-reconciliation/carry-forward/all-sources`, { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({}))
          throw new Error(body.detail || `Could not load Carry Forward for all dates (HTTP ${response.status}).`)
        }
        return response.json()
      })
      .then(data => {
        if (seq === allCarrySeq.current) {
          setAllCarry({
            imported_entries: Array.isArray(data.imported_entries) ? data.imported_entries : [],
            reconciliation_dates: Array.isArray(data.reconciliation_dates) ? data.reconciliation_dates : [],
          })
        }
      })
      .catch(err => { if (seq === allCarrySeq.current) setAllCarryError(err?.message || 'Could not load Carry Forward for all dates.') })
      .finally(() => { if (seq === allCarrySeq.current) setAllCarryLoading(false) })
  }, [view, carryScope, reconciledAt])

  // Keep ?date= & ?view= in the address bar so a refresh returns to the same date and module.
  useEffect(() => {
    try {
      const url = new URL(window.location.href)
      url.searchParams.set('date', reportDate)
      url.searchParams.set('view', view)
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
  async function processFiles(fileList) {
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
      const form = new FormData()
      form.append('report_date', uploadDay)
      form.append('file', files[i])
      try {
        const response = await fetch(endpoint, { method: 'POST', body: form, cache: 'no-store' })
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        if (!data.upload_id || !data.role) throw new Error('Upload response did not contain upload_id / role.')
        ;(data.report_dates || [data.report_date || uploadDay]).forEach(day => validIso(day) && reportDays.add(day))
        stored += 1
        patch(i, { status: 'ok', role_label: data.role_label, message: `${data.role_label} · ${Number(data.row_count || 0).toLocaleString('en-IN')} rows saved for ${(data.report_dates || []).map(day => formatDay(day, false)).join(', ') || formatDay(uploadDay, false)}` })
      } catch (err) {
        patch(i, { status: 'error', message: err?.message || 'Upload failed' })
      }
    }
    refreshDates()
    if (!stored) { setUploading(false); return }
    const orderedDays = [...reportDays].sort()
    if (orderedDays.length && !orderedDays.includes(dateRef.current)) changeDate(orderedDays[0])
    setMessage(`${stored} file${stored === 1 ? '' : 's'} saved to ${orderedDays.map(day => formatDay(day, false)).join(', ') || formatDay(uploadDay, false)}.`)
    for (const day of orderedDays) {
      try {
        const response = await fetch(`${API_BASE}/api/bank-reconciliation/restore/latest-uploads?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
        if (!response.ok) continue
        const data = await response.json()
        const byRole = Object.fromEntries(Object.entries(data.uploads || {}).map(([role, up]) => [role, {
          upload_id: up.upload_id, filename: up.file_name, file_size: up.file_size, role_label: up.role_label,
        }]))
        if (dateRef.current === day) setUploadedFiles(byRole)
        if (FILE_ROLES.some(role => byRole[role.key]?.upload_id)) await runReconcile('reconcile-four-files', false, byRole, day)
      } catch { /* can retry reconciliation from the saved date */ }
    }
    setUploading(false)
    if (dateRef.current === reportDate) await loadDate(reportDate)
  }

  async function deleteUpload(uploadId) {
    if (!uploadId || uploading || busy || deletingUpload) return
    const day = reportDate
    setDeletingUpload(uploadId)
    resetNotices()
    try {
      const response = await fetch(`${API_BASE}/api/bank-reconciliation/uploads/${encodeURIComponent(uploadId)}?date=${encodeURIComponent(day)}`, {
        method: 'DELETE', cache: 'no-store',
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      refreshDates()
      if (dateRef.current === day) await loadDate(day)
      const cleared = Number(data.invalidated_reports || 0)
      const remaining = Array.isArray(data.remaining_dates) ? data.remaining_dates : []
      const reportMessage = cleared
        ? ` ${cleared} saved reconciliation ${cleared === 1 ? 'report was' : 'reports were'} cleared.`
        : ''
      if (data.fully_deleted) {
        setMessage(`The uploaded document was completely deleted.${reportMessage}`)
      } else {
        setMessage(`Deleted this document's data for ${formatDay(day, false)}. Data for ${remaining.map(value => formatDay(value, false)).join(', ')} remains available.${reportMessage}`)
      }
    } catch (err) {
      setError(err?.message || 'Could not delete the uploaded document.')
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
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ upload_ids: uploadIds, report_date: runDay }),
        cache: 'no-store',
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) {
        setDebugInfo({ endpoint, method: 'POST', upload_ids: uploadIds, httpStatus: response.status, responseBody: rawText })
        throw new Error(describeError(data, rawText, response.status))
      }
      refreshDates()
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
        setMessage(`Rerun complete: ${n} ${n === 1 ? 'entry' : 'entries'} matched again (collection file ${nCollection}, cigarette file ${nCigarette}); ${leftCollection + leftCigarette} still in carry forward (collection file ${leftCollection}, cigarette file ${leftCigarette}).`)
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

  async function runRerunAllDates() {
    if (busy) return
    setRerunning(true)
    resetNotices()
    const endpoint = `${API_BASE}/api/bank-reconciliation/rerun-carry-forward/all`
    try {
      const response = await fetch(endpoint, { method: 'POST', cache: 'no-store' })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) {
        setDebugInfo({ endpoint, method: 'POST', httpStatus: response.status, responseBody: rawText })
        throw new Error(describeError(data, rawText, response.status))
      }
      refreshDates()
      // Reload the selected date if it was among the dates just processed.
      if ((data.processed || []).some(item => item.date === dateRef.current)) {
        await loadDate(dateRef.current)
      }
      setReconciledAt(new Date().toISOString()) // refresh the All Dates table
      const processed = data.processed_count ?? (data.processed || []).length
      const skipped = data.skipped_count ?? (data.skipped || []).length
      const failed = data.failed_count ?? (data.failed || []).length
      const details = [
        ...(data.skipped || []).map(item => `${item.date}: skipped (${item.reason})`),
        ...(data.failed || []).map(item => `${item.date}: failed (${item.reason})`),
      ]
      setMessage(`Rerun All Dates finished: ${processed} ${processed === 1 ? 'date processed' : 'dates processed'}, ${skipped} skipped, ${failed} failed.`)
      if (details.length) setError(details.join(' | '))
    } catch (err) {
      setError(err?.message || 'Rerun All Dates failed.')
    } finally {
      setRerunning(false)
    }
  }

  // Build the report automatically whenever a date has stored files but no valid report
  // (first upload, a file added or deleted later, or an interrupted upload session).
  useEffect(() => {
    if (restoring || uploading || busy || uploadedCount === 0 || (result && !reportStale)) return
    const uploadIds = FILE_ROLES.map(role => uploadedFiles[role.key]?.upload_id || '').join('|')
    const key = `${reportDate}:${uploadIds}`
    if (autoRunKey.current === key) return
    autoRunKey.current = key
    runReconcile('reconcile-four-files', false, uploadedFiles, reportDate)
  }, [reportDate, restoring, uploading, busy, uploadedCount, uploadedFiles, result, reportStale])

  async function saveEdit(target, chequeNo, amount) {
    const day = reportDate
    setEditSaving(true); setEditError('')
    try {
      const response = await fetch(`${API_BASE}/api/bank-reconciliation/carry-forward/edit`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ report_date: day, target: target.target, row_id: target.row_id, cheque_no: chequeNo, amount }),
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      if (dateRef.current !== day) return
      setResult(data); setReconciledAt(new Date().toISOString()); setEditing(null)
      const stillThere = (data.collection_details?.rows || []).some(r => r.id === target.row_id && isUnmatched(r))
      setMessage(target.target === 'collection' && !stillThere ? 'Entry corrected — it matched and left Carry forward.' : 'Entry corrected and saved.')
    } catch (err) {
      setEditError(err?.message || 'Could not save the correction.')
    } finally {
      setEditSaving(false)
    }
  }

  // Undo / redo of the last carry forward correction (one level each).
  async function stepEdit(action) {
    const day = reportDate
    setEditSaving(true); resetNotices()
    try {
      const response = await fetch(`${API_BASE}/api/bank-reconciliation/carry-forward/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify({ report_date: day }),
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      if (dateRef.current !== day) return
      setResult(data); setReconciledAt(new Date().toISOString()); setMessage(action === 'undo' ? 'Correction undone.' : 'Correction redone.')
    } catch (err) {
      setError(err?.message || `Could not ${action} the correction.`)
    } finally {
      setEditSaving(false)
    }
  }

  const undoEdit = () => stepEdit('undo')
  const redoEditAction = () => stepEdit('redo')

  const details = result?.collection_details
  const rows = Array.isArray(details?.rows) ? details.rows : []
  const bankDetails = result?.bank_statement_details
  const bankRows = Array.isArray(bankDetails?.rows) ? bankDetails.rows : []
  const carryRows = useMemo(() => rows.filter(isUnmatched), [rows])
  const lastEdit = result?.last_edit || null
  const redoEdit = result?.redo_edit || null

  // Ctrl+Z undo, Ctrl+Y / Ctrl+Shift+Z redo on the Carry forward page. Inside a text box the browser's own
  // undo keeps working, and nothing runs while the correction dialog is open or a save is in progress.
  const keyActions = useRef({})
  keyActions.current = { view, result, editing, editSaving, lastEdit, redoEdit, undoEdit, redoEditAction, carryAll: carryScope === 'all' }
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
      if (a.view !== 'carry' || a.carryAll || !a.result || a.editing || a.editSaving) return
      if (wantsUndo && a.lastEdit) { e.preventDefault(); a.undoEdit() }
      else if (wantsRedo && a.redoEdit) { e.preventDefault(); a.redoEditAction() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const carryAll = carryScope === 'all'
  const carryKey = `${carryScope}-${cigModeCarry}`
  const carryTableColumns = useMemo(() => {
    const base = cigModeCarry === 'without' ? CARRY_COLUMNS : CIG_COLUMNS
    // All Dates is read-only; corrections remain scoped to the Current Date view.
    return carryAll ? allDatesColumns(base) : [...base, editColumn(setEditing)]
  }, [cigModeCarry, carryAll])
  const partialRows = Array.isArray(details?.partially_paid) ? details.partially_paid : []
  const excessRows = Array.isArray(details?.excess) ? details.excess : []
  const cigEntries = Array.isArray(result?.cigarette_details?.entries) ? result.cigarette_details.entries : []

  const rowById = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows])
  const cigAllRows = useMemo(() => buildCigRows(cigEntries, rowById), [cigEntries, rowById])
  const cigCarryEntries = useMemo(() => cigEntries.filter(e => !e.bank_matched && !e.pending), [cigEntries])
  const cigCarryRows = useMemo(() => buildCigRows(cigCarryEntries, rowById), [cigCarryEntries, rowById])
  const collectionShown = useMemo(
    () => (cigMode === 'only' ? cigAllRows : cigMode === 'both' ? mergeBoth(rows, cigAllRows) : rows),
    [cigMode, rows, cigAllRows])
  // Rebuild saved reconciliation reports exactly like the original All Dates view,
  // while keeping historical Excel-import rows in their own table.
  const allCarryBuilt = useMemo(() => {
    const collection = []
    const cigarette = []
    ;(allCarry?.reconciliation_dates || []).forEach(d => {
      const byId = new Map([...(d.linked_rows || []), ...(d.collection_rows || [])].map(r => [r.id, r]))
      ;(d.collection_rows || []).forEach(r => collection.push({ ...r, _date: d.date }))
      buildCigRows(d.cigarette_entries || [], byId).forEach(r => cigarette.push({
        ...r, _date: d.date,
        id: typeof r.id === 'string' ? `${d.date}:${r.id}` : r.id,
        _cig: { ...r._cig, entry: `${d.date}:${r._cig.entry}` },
      }))
    })
    return { collection, cigarette }
  }, [allCarry])
  const allImportedRows = Array.isArray(allCarry?.imported_entries) ? allCarry.imported_entries : []
  const carryShown = useMemo(() => {
    const plain = carryAll ? allCarryBuilt.collection : carryRows
    const cig = carryAll ? allCarryBuilt.cigarette : cigCarryRows
    return cigModeCarry === 'only' ? cig : cigModeCarry === 'both' ? mergeBoth(plain, cig) : plain
  }, [carryAll, allCarryBuilt, cigModeCarry, carryRows, cigCarryRows])
  // One All Dates table: keep each source's original fields and fill the other
  // source's columns with the normal display dash. No matching or report logic changes.
  const allCarryDisplayRows = useMemo(() => [
    ...allImportedRows.map(row => ({ ...row, _date: row.date, _source: 'imported' })),
    ...carryShown.map(row => ({ ...row, _source: 'reconciliation' })),
  ], [allImportedRows, carryShown])
  // Partially paid: bills linked to a cigarette (BRT) entry vs bills that are not.
  const partialShown = useMemo(
    () => (cigModePartial === 'only' ? partialRows.filter(r => brtsOf(r).length)
      : cigModePartial === 'without' ? partialRows.filter(r => !brtsOf(r).length) : partialRows),
    [cigModePartial, partialRows])

  // Carry forward strip: figures for exactly the rows the carry forward table is showing.
  const [carryVisible, setCarryVisible] = useState(null)
  const carryStats = useMemo(() => {
    const visible = carryVisible?.mode === carryKey ? carryVisible.rows : carryShown
    const seen = new Set()
    const t = { collection: 0, cigarette: 0, amount: 0 }
    visible.forEach(r => {
      if (r._cig) {
        if (seen.has(r._cig.entry)) return
        seen.add(r._cig.entry)
        t.cigarette += 1
        t.amount += safeNumber(r._cig.amount)
      } else {
        t.collection += 1
        t.amount += safeNumber(r.collected_amount)
      }
    })
    return { ...t, entries: t.collection + t.cigarette }
  }, [carryVisible, carryKey, carryShown])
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
  // Register-entry strip: numbers for exactly the rows the collection table is showing.
  const [colVisible, setColVisible] = useState(null)
  const cigStats = useMemo(() => {
    const visible = colVisible?.mode === cigMode ? colVisible.rows : collectionShown
    const seen = new Set()
    const t = { rows: 0, entries: 0, mismatch: 0, bank: 0, amount: 0 }
    visible.forEach(r => {
      if (r._cig) {
        if (seen.has(r._cig.entry)) return // one register entry can link to several collection rows
        seen.add(r._cig.entry)
        t.entries += 1
        if (r._cig.bank_matched) t.bank += 1
        else if (!r._cig.pending) t.mismatch += 1
        t.amount += safeNumber(r._cig.amount)
      } else {
        if (r.bank_particulars?.matched) t.bank += 1
        else if (isUnmatched(r)) t.mismatch += 1
        t.amount += safeNumber(r.collected_amount)
      }
      t.rows += 1
    })
    return t
  }, [colVisible, cigMode, collectionShown])
  const dashCarryCount = useMemo(
    () => (cigMode === 'only' ? cigCarryRows.length : cigMode === 'both' ? mergeBoth(carryRows, cigCarryRows).length : carryRows.length),
    [cigMode, carryRows, cigCarryRows])

  // Bank statement: the sheet's own columns first (Date / Value date folded into Remarks),
  // then Collection No (PY / BRT) with the match dot as the last column.
  const bankColumns = useMemo(() => {
    const names = bankDetails?.columns || []
    const remarksName = names.find(n => /remark/i.test(n)) || names.find(n => /narration|description|particular/i.test(n))
    const valueDateName = names.find(n => /^value[\s_.-]*(date|dt)$/i.test(n.trim()))
    const isDateName = n => /^((txn|tran|trans|transaction|statement|posting|post|book|booking)[\s_.-]*)?(date|dt)$/i.test(n.trim())
    const fold = Boolean(remarksName)
    // Hidden sheet columns: the cheque number ("Chq No" / "Cheque No") and the spare "Column2".
    const isHidden = name => /^(chq|cheque)[\s_.-]*(no|number|num)?\.?$/i.test(name.trim()) || /^column[\s_-]*2$/i.test(name.trim())
    const original = names
      .filter(name => !isHidden(name))
      .filter(name => !(fold && (name === valueDateName || isDateName(name))))
      .map(name => {
        if (fold && name === remarksName) {
          const valueDate = r => (valueDateName && has(r.values?.[valueDateName]) ? String(r.values[valueDateName]) : '')
          const remark = r => (has(r.values?.[name]) ? String(r.values[name]) : '')
          return {
            key: `c:${name}`, label: name,
            text: r => [valueDate(r), remark(r)].filter(Boolean).join(' '),
            render: r => (
              <div className="cell">
                {valueDate(r) && <span className="sub">{valueDate(r)}</span>}
                {remark(r) ? <span className="wrap">{remark(r)}</span> : <span className="none">—</span>}
              </div>
            ),
          }
        }
        return {
          key: `c:${name}`, label: name,
          text: r => (has(r.values?.[name]) ? String(r.values[name]) : ''),
          render: r => (has(r.values?.[name]) ? <span className="wrap">{String(r.values[name])}</span> : <span className="none">—</span>),
        }
      })
    return [
      ...original,
      {
        key: 'collection_number', label: 'Collection No (PY / BRT)',
        text: r => [r.collection_number, r.py_no, brtLabel(r.brt), r.match_status].filter(has).join(' '),
        render: r => (
          <div className="with-dot">
            <StatusDot tone={r.match_status === 'Matched' ? 'ok' : r.match_status === 'Unmatched' ? 'bad' : 'muted'} label={display(r.match_status)} />
            <div className="cell">
              <b>{display(r.collection_number)}</b>
              {r.brt && <span className="brt">{brtLabel(r.brt)}</span>}
              {r.linked_by === 'py_no' && <span className="tiny">linked by PY no</span>}
            </div>
          </div>
        ),
      },
    ]
  }, [bankDetails])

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
    return { reconciledBillCount: stats.length || reconBills.length || safeNumber(recon?.bill_count) }
  }, [rows, reconBills, recon])
  const shownDocumentTotal = cigMode === 'without' ? documentTotal : dash.amount
  // The ring and bar show how many of the documents in the table are reconciled (matched), not amounts.
  const reconciledPct = dash.documents > 0 ? dash.matched / dash.documents * 100 : 0

  const counts = {
    collection: result ? rows.length : null,
    bank: result ? bankRows.length : null,
    carry: result ? carryRows.length : null,
    partial: result ? partialRows.length : null,
    excess: result ? excessRows.length : null,
  }
  const goUpload = () => setView('upload')
  // Which source file each module is built from, so an empty module can say what it is waiting for.
  const VIEW_NEEDS = { collection: 'collection_sheet', carry: 'collection_sheet', partial: 'collection_sheet', excess: 'collection_sheet', bank: 'bank_statement' }
  const missingRoles = result?.pending?.missing_roles || []
  const ownFileMissing = view !== 'upload' && VIEW_NEEDS[view] && missingRoles.includes(VIEW_NEEDS[view])
    ? FILE_ROLES.find(r => r.key === VIEW_NEEDS[view])?.label : ''

  return (
    <DateCtx.Provider value={reportDate}>
    <div className="shell">
      <aside className="sidebar" aria-label="Modules">
        <div className="side-brand">
          <div className="brand-mark">A</div>
          <div><strong>Avensons</strong><span>Bank Reconciliation</span></div>
        </div>
        <nav className="side-nav">
          {NAV.map(item => (
            <button key={item.key} className={`side-item ${view === item.key ? 'active' : ''}`} onClick={() => setView(item.key)}>
              <span className="side-icon">{item.icon}</span>
              <span className="side-label">{item.label}</span>
              {counts[item.key] !== undefined && counts[item.key] !== null && (
                <span className={`side-count ${item.key === 'carry' && counts.carry > 0 ? 'alert' : ''}`}>{counts[item.key].toLocaleString('en-IN')}</span>
              )}
            </button>
          ))}
        </nav>
        <div className={`side-foot ${allFilesUploaded ? 'complete' : ''}`}>{uploadedCount} / 4 files ready</div>
      </aside>

      <main className="page">
        <header className="header">
          <div className="header-copy">
            <p className="eyebrow">AVENSONS · FINANCE MODULE</p>
            <h1>{NAV.find(n => n.key === view)?.label}</h1>
            <p className="subtitle">{view === 'upload' ? 'Upload any of the source documents. Each one is shown under its own category.' : 'Results of the latest reconciliation run.'}</p>
          </div>
          <div className="header-right">
            <DateFilter date={reportDate} onChange={changeDate} dates={dates} />
            <div className={`upload-counter ${allFilesUploaded ? 'complete' : ''}`}>{uploadedCount} / 4 files ready</div>
          </div>
        </header>

        <div className="page-date" aria-live="polite">
          <span className="page-date-day">{formatDay(reportDate)}</span>
          <span className="page-date-meta">
            {restoring ? 'Loading saved data…' : result ? `Report saved${reconciledAt ? ` · reconciled ${formatStamp(reconciledAt)}` : ''}` : uploadedCount ? 'Uploads stored · not reconciled yet' : 'No uploads for this date'}
          </span>
        </div>
        {reportStale && view !== 'upload' && !uploading && !busy && <div className="notice warn">The saved report was built from different files than the ones now stored for this date. Drop the files again to rebuild it.</div>}

        {view !== 'upload' && result && !restoring && ownFileMissing && (
          <div className="notice warn">No {ownFileMissing} has been uploaded for this date, so this module is empty. Upload it on the Upload Files page.</div>
        )}
        {view !== 'upload' && result && !restoring && !ownFileMissing && missingRoles.length > 0 && (
          <div className="notice warn">Showing the files uploaded so far. Waiting for: {(result.pending?.missing_labels || []).join(', ')}. Entries that need {(result.pending?.missing_labels || []).length === 1 ? 'it' : 'them'} show as Pending until {(result.pending?.missing_labels || []).length === 1 ? 'it is' : 'they are'} uploaded.</div>
        )}

        {message && <div className="notice success">{message}</div>}
        {error && <div className="notice error">{error}</div>}
        {debugInfo && (
          <details className="debug-panel" open>
            <summary>API Debug Details</summary>
            <pre>{JSON.stringify(debugInfo, null, 2)}</pre>
          </details>
        )}

        {view === 'upload' && (
          <>
            <section className="panel">
              <div className="section-heading">
                <div>
                  <h2>Upload reconciliation files</h2>
                  <p className="helper">Drop the source files in any order. The app reads transaction dates from each file, groups entries under those report dates, and shows each file under its own category straight away. Matching with the other files fills in as they are uploaded. For multi-sheet collection workbooks, only the RAW sheet is imported when present.</p>
                </div>
                <span className={`completion-pill ${allFilesUploaded ? 'complete' : ''}`}>{uploadedCount} of 4</span>
              </div>

              <DropZone disabled={uploading || busy} busyText={uploading ? 'Uploading and checking files…' : 'Reconciling…'} onFiles={processFiles} />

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
              {uploadedCount > 0 && (!result || reportStale) && !busy && !uploading && (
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
              <div className="section-heading"><div><h2>Uploaded documents</h2><p className="helper">Delete removes this document’s data for the selected date only. The same combined file remains available for its other dates.</p></div></div>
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
                      {up && <button type="button" className="delete-upload" title={`Delete ${role.label} data for ${formatDay(reportDate, false)}`} aria-label={`Delete ${role.label} for this date`} disabled={uploading || busy || Boolean(deletingUpload)} onClick={() => deleteUpload(up.upload_id)}>
                        {deletingUpload === up.upload_id ? 'Deleting…' : 'Delete'}
                      </button>}
                    </div>
                  )
                })}
              </div>
            </section>
          </>
        )}

        {view !== 'upload' && !result && !(view === 'carry' && carryAll) && (restoring ? <section className="panel empty-state"><p className="helper">Loading saved report…</p></section> : <NoResult onGo={goUpload} extra={view === 'carry' ? <button className="secondary" onClick={() => setCarryScope('all')}>View carry forward of all dates</button> : null} />)}

        {view === 'collection' && result && (
          <>
            <section className="results-overview" aria-label="Reconciliation summary">
              <div className="overview-topline">
                <div>
                  <span className="overview-kicker"><span className="live-dot" /> RECONCILIATION COMPLETE</span>
                  <h2>Collection at a glance</h2>
                  <p>{cigMode === 'only' ? 'Cigarette file entries only.' : cigMode === 'both' ? 'Collection file and cigarette file entries together.' : 'A short summary of the bills and collections.'}</p>
                </div>
                <div className="coverage-ring" style={{ '--coverage': `${reconciledPct}%` }} aria-label={`${reconciledPct.toFixed(1)} percent of documents reconciled`}>
                  <div><strong>{reconciledPct.toFixed(0)}%</strong><span>reconciled</span></div>
                </div>
              </div>
              <div className="overview-metrics">
                <article className="metric-card metric-bills">
                  <span className="metric-icon">▤</span>
                  <span className="metric-label">Reconciled documents</span>
                  <strong>{dash.documents.toLocaleString('en-IN')}</strong>
                  <small>Documents in the table below</small>
                </article>
                <article className="metric-card metric-collected">
                  <span className="metric-icon">✓</span>
                  <span className="metric-label">Matched</span>
                  <strong>{dash.matched.toLocaleString('en-IN')}</strong>
                  <small>Matched to the bank statement or challan</small>
                </article>
                <article className="metric-card metric-mismatch">
                  <span className="metric-icon">✕</span>
                  <span className="metric-label">Mismatched</span>
                  <strong>{dash.mismatched.toLocaleString('en-IN')}</strong>
                  <small>Not matched to the bank statement or challan</small>
                </article>
                <article className="metric-card metric-outstanding">
                  <span className="metric-icon">↷</span>
                  <span className="metric-label">Carry forward</span>
                  <strong>{dashCarryCount.toLocaleString('en-IN')}</strong>
                  <small>Entries waiting to be matched</small>
                </article>
                <article className="metric-card metric-documents">
                  <span className="metric-icon">↗</span>
                  <span className="metric-label">Document value</span>
                  <strong>{formatAmount(shownDocumentTotal)}</strong>
                  <small>Across {(cigMode === 'without' ? rows.length : collectionShown.length).toLocaleString('en-IN')} {cigMode === 'without' ? 'collection rows' : 'entries'}</small>
                </article>
              </div>
              <div className="overview-bottomline">
                <div className="coverage-track" aria-hidden="true"><span style={{ width: `${reconciledPct}%` }} /></div>
                <div className="status-breakdown" aria-label="Reconciliation status">
                  <span><i className="status-dot settled" />{dash.matched.toLocaleString('en-IN')} matched</span>
                  <span><i className="status-dot open" />{dash.mismatched.toLocaleString('en-IN')} mismatched</span>
                </div>
              </div>
            </section>

            <section className="panel register-panel">
              <ModuleHeader
                title="Collection details"
                subtitle={`Worksheet: ${display(details?.sheet_name)} · Header row: ${display(details?.header_row)} · Instrument number matched: ${matchedBank.toLocaleString('en-IN')} · Carry forward: ${carryRows.length.toLocaleString('en-IN')}`}
                chip={`${(details?.row_count ?? rows.length).toLocaleString('en-IN')} records · ${formatAmount(collectedTotal)} collected`}
              />
              {details?.missing_columns?.length > 0 && (
                <div className="notice error">Columns not found in the collection file: {details.missing_columns.join(', ')}</div>
              )}
              <CigSwitch value={cigMode} onChange={setCigMode} hint={{ only: 'Showing the cigarette file (receipt register) entries', both: 'Collection file and cigarette file entries in one table' }} />
              {cigMode !== 'without' && (
                <Stats items={[
                  ...(cigMode === 'both' ? [['Rows in table', cigStats.rows.toLocaleString('en-IN')]] : []),
                  ['Register entries', cigStats.entries.toLocaleString('en-IN')],
                  ['Matched to bank', cigStats.bank.toLocaleString('en-IN')],
                  ['Mismatched', cigStats.mismatch.toLocaleString('en-IN')],
                  ['Total amount', formatAmount(cigStats.amount)],
                ]} />
              )}
              <DataTable
                key={`col-${cigMode}`} onVisibleRows={rowsNow => setColVisible({ mode: cigMode, rows: rowsNow })} columns={cigMode === 'without' ? COLLECTION_COLUMNS_WITH_SALESMAN : CIG_COLUMNS} rows={collectionShown}
                csvName={cigMode === 'without' ? 'collection_details.csv' : `collection_details_${cigMode}_cigarette.csv`} csvColumns={cigMode === 'without' ? CSV_COLUMNS_WITH_SALESMAN : CSV_COLUMNS}
                placeholder="Search collection, BRT, outlet, salesman, bill…"
                emptyText={cigMode === 'only' ? 'No cigarette receipt entries.' : 'No collection rows match the current filters.'} minWidth={1100}
              />
              {cigMode === 'without' && (
                <div className="footer-totals">
                  <span>Document total <strong>{formatAmount(documentTotal)}</strong></span>
                  <span>Collected total <strong>{formatAmount(collectedTotal)}</strong></span>
                  {recon && <span>Bills reconciled <strong>{reconciledBillCount.toLocaleString('en-IN')}</strong></span>}
                  {recon && <span>Balance <strong>{formatAmount(collectionBalance)}</strong></span>}
                </div>
              )}
            </section>
          </>
        )}

        {view === 'bank' && result && (
          <section className="panel register-panel">
            <ModuleHeader
              title="Bank statement"
              subtitle="Every column of the uploaded bank statement, with the collection number each row was matched to."
              chip={`${bankRows.length.toLocaleString('en-IN')} rows · ${(bankDetails?.matched ?? 0).toLocaleString('en-IN')} linked to a collection`}
            />
            <DataTable
              key={`bank-${bankColumns.length}`}
              columns={bankColumns} rows={bankRows} csvName="bank_statement.csv"
              placeholder="Search any bank statement column…" emptyText="No bank statement rows."
              minWidth={Math.max(1180, bankColumns.length * 160)}
            />
          </section>
        )}

        {view === 'carry' && (result || carryAll) && (
          <DateCtx.Provider value={carryAll ? '' : reportDate}>
          <section className="panel register-panel">
            <ModuleHeader
              title={carryAll ? 'Carry forward · all dates' : 'Carry forward'}
              subtitle={carryAll ? 'Historical Carry Forward records imported from Excel and unmatched entries from saved reconciliation reports. Both sources are displayed below.' : 'Entries of the collection file and the cigarette file that could not be matched. Rerun validates both again against the uploaded documents: collection entries by last 4 digits + dd/mm date (transfers) or cheque number + date (challans); cigarette entries by the register reference found in the bank remarks + amount + date.'}
              chip={`${carryStats.entries.toLocaleString('en-IN')} unmatched`}
            />
            <div className="mode-switch-row">
              <div className="mode-buttons" role="group" aria-label="Carry forward dates">
                {[['current', 'Current date'], ['all', 'All dates']].map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={carryScope === key}
                    className={`mode-btn ${carryScope === key ? 'active' : ''}`} onClick={() => setCarryScope(key)}>{label}</button>
                ))}
              </div>
              <span className="switch-hint">{carryAll
                ? (allCarryLoading ? 'Loading entries from all saved dates…' : `Loaded ${allImportedRows.length.toLocaleString('en-IN')} imported entries and ${(allCarry?.reconciliation_dates || []).length.toLocaleString('en-IN')} reconciliation dates.`)
                : `Showing ${formatDay(reportDate, false)} only`}</span>
            </div>
            {carryAll && allCarryError && <div className="notice error">{allCarryError}</div>}
            {!carryAll && <CigSwitch value={cigModeCarry} onChange={setCigModeCarry} hint={{ only: 'Showing unmatched cigarette file entries', both: 'Unmatched collection file and cigarette file entries in one table' }} />}
            {!carryAll && lastEdit && (
              <div className="notice undo-bar">
                <span>Corrected <strong>{display(lastEdit.label)}</strong>: {display(lastEdit.before?.cheque_no)} · {formatPlain(lastEdit.before?.amount)} → {display(lastEdit.after?.cheque_no)} · {formatPlain(lastEdit.after?.amount)}</span>
                <button type="button" className="secondary" onClick={undoEdit} disabled={editSaving} title="Ctrl+Z">↶ Undo <kbd>Ctrl+Z</kbd></button>
              </div>
            )}
            {!carryAll && !lastEdit && redoEdit && (
              <div className="notice undo-bar">
                <span>Undid the correction of <strong>{display(redoEdit.label)}</strong>.</span>
                <button type="button" className="secondary" onClick={redoEditAction} disabled={editSaving} title="Ctrl+Y">↷ Redo <kbd>Ctrl+Y</kbd></button>
              </div>
            )}
            {carryAll && <Stats items={[
              ['Historical imported entries', allImportedRows.length.toLocaleString('en-IN')],
              ['Reconciliation dates with carry forward', (allCarry?.reconciliation_dates || []).length.toLocaleString('en-IN')],
              ['Reconciliation unmatched entries', carryShown.length.toLocaleString('en-IN')],
            ]} />}
            {!carryAll && <Stats items={(
              cigModeCarry === 'only' ? [
                ['Unmatched cigarette entries', carryStats.cigarette.toLocaleString('en-IN')],
                ['Debit amount', formatAmount(carryStats.amount)],
                ['Matched on last rerun', rerunMatched.cigarette.toLocaleString('en-IN')],
              ] : cigModeCarry === 'both' ? [
                ['Unmatched entries', carryStats.entries.toLocaleString('en-IN')],
                ['Collection file', carryStats.collection.toLocaleString('en-IN')],
                ['Cigarette file', carryStats.cigarette.toLocaleString('en-IN')],
                ['Total amount', formatAmount(carryStats.amount)],
                ['Matched on last rerun', (rerunMatched.collection + rerunMatched.cigarette).toLocaleString('en-IN')],
              ] : [
                ['Unmatched entries', carryStats.collection.toLocaleString('en-IN')],
                ['Collected value', formatAmount(carryStats.amount)],
                ['Matched on last rerun', rerunMatched.collection.toLocaleString('en-IN')],
              ])} />}
            {carryAll && (
              <ModuleHeader
                title="Carry Forward · All Dates"
                subtitle="Historical Excel-import records and reconciliation-generated Carry Forward entries in one table."
                chip={`${allCarryDisplayRows.length.toLocaleString('en-IN')} total entries`}
              />
            )}
            {carryAll && <CigSwitch value={cigModeCarry} onChange={setCigModeCarry} hint={{ only: 'Showing unmatched cigarette file entries from reconciliation reports', both: 'Showing unmatched collection and cigarette entries from reconciliation reports' }} />}
            <DataTable
              key={`carry-${carryKey}`} onVisibleRows={rowsNow => setCarryVisible({ mode: carryKey, rows: rowsNow })}
              columns={carryTableColumns} rows={carryAll ? allCarryDisplayRows : carryShown} csvName={carryAll ? "carry_forward_all_dates.csv" : "carry_forward_reconciliation.csv"}
              csvColumns={carryAll ? ALL_CARRY_CSV_COLUMNS : CSV_COLUMNS}
              placeholder="Search carry forward entries…"
              emptyText={carryAll ? 'No Carry Forward entries were found.' : carryShown.length ? 'No entries match the current filters.' : 'Nothing to carry forward — every entry is matched.'}
              minWidth={1100}
              actions={(
                <div className="carry-rerun-actions">
                  <button className="rerun" disabled={busy || !allFilesUploaded}
                    onClick={() => runReconcile('rerun-carry-forward', true)}>
                    {rerunning ? 'Rerunning…' : '↻ Rerun Current Date'}
                  </button>
                  <button className="rerun rerun-secondary" disabled={busy || allCarryLoading}
                    onClick={runRerunAllDates}>
                    {rerunning ? 'Processing…' : '↻ Rerun All Dates'}
                  </button>
                </div>
              )}
            />

          </section>
          </DateCtx.Provider>
        )}

        {view === 'partial' && result && (
          <section className="panel register-panel">
            <ModuleHeader
              title="Partially paid"
              subtitle="Bills where the collected amount is less than the bill amount."
              chip={`${partialShown.length.toLocaleString('en-IN')} bills`}
            />
            <CigSwitch value={cigModePartial} onChange={setCigModePartial} hint={{ only: 'Showing bills linked to a cigarette file (BRT) entry', both: 'Bills with and without a cigarette file (BRT) entry' }} />
            <Stats items={[
              ['Partially paid bills', partialShown.length.toLocaleString('en-IN')],
              ['Collected so far', formatAmount(partialShown.reduce((s, r) => s + safeNumber(r.collected_amount), 0))],
              ['Balance due', formatAmount(partialShown.reduce((s, r) => s + safeNumber(r.balance), 0))],
            ]} />
            <DataTable
              key={`partial-${cigModePartial}`}
              columns={PARTIAL_COLUMNS} rows={partialShown} csvName="partially_paid.csv"
              placeholder="Search outlet, salesman, bill, BRT…"
              emptyText={cigModePartial === 'only' ? 'No partially paid bills are linked to a cigarette register entry.' : 'No partially paid bills.'} minWidth={1100}
            />
          </section>
        )}

        {view === 'excess' && result && (
          <section className="panel register-panel">
            <ModuleHeader
              title="Excess amount"
              subtitle="Bills collected above the bill amount, and challan / bank credits larger than the collected amount."
              chip={`${excessRows.length.toLocaleString('en-IN')} entries`}
            />
            <Stats items={[
              ['Entries', excessRows.length.toLocaleString('en-IN')],
              ['Total excess', formatAmount(excessRows.reduce((s, r) => s + safeNumber(r.excess_amount), 0))],
            ]} />
            <DataTable
              columns={EXCESS_COLUMNS} rows={excessRows} csvName="excess_amount.csv"
              placeholder="Search outlet, salesman, bill…" emptyText="No excess amounts found." minWidth={1180}
            />
          </section>
        )}

        {editing && <EditEntryDialog row={editing} saving={editSaving} error={editError} onSave={saveEdit} onClose={() => { setEditing(null); setEditError('') }} />}

        <footer>Avensons Bank Reconciliation · Four-source reconciliation</footer>
      </main>
    </div>
    </DateCtx.Provider>
  )
}

createRoot(document.getElementById('root')).render(<App />)