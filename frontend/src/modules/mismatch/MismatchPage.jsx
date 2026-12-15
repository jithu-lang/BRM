import React, { useEffect, useMemo, useRef, useState } from 'react'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { editTargetOf } from '../../components/EditEntryDialog'
import Icon from '../../components/Icons'
import { RefGlow } from '../../components/cells'
import { PendingLine } from '../../components/PendingLine'
import { useBankEntries } from '../bankAccounts/useBankEntries'
import { buildCigRows } from '../../lib/rows'
import { brtLabel, formatAmount, has, isUnmatched, safeNumber } from '../../lib/format'
import { formatDay } from '../../lib/dates'

// The home page: every entry of the user's books (food collection file, receipt register, TMB /
// HDFC Statement of Account, Tally Cheque in Hand Book) that did NOT match the bank statement, with
// the reason.
// Matching is the same as in the modules: a collection row is mismatched when its bank match is
// false, a register entry when it has no bank credit (pending entries wait for a missing file),
// a Statement of Account line or a Tally receipt when its match status is not "Matched".
// compact: the right-hand box of the compare view (fewer columns, no upload card).

const norm = h => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '')
const valueOf = (values, ...headers) => {
  const keys = Object.keys(values || {})
  for (const header of headers) {
    const key = keys.find(k => norm(k) === norm(header))
    if (key && has(values[key])) return values[key]
  }
  return null
}

// Tally Cheque in Hand Book: Receipt vouchers of the latest Tally workbook (every sheet) whose
// match with the bank statement is not "Matched" (server: tally/matching.py). Only vouchers dated
// on the report date (or inside the selected range) are listed; a voucher without a date is kept.
const MAX_TALLY_SHEETS = 8
function useTallyMismatches(days) {
  const { dataVersion } = useReport()
  const [state, setState] = useState({ rows: [], loading: false, error: '' })
  useEffect(() => {
    let alive = true
    const read = async url => {
      const response = await apiFetch(url, { cache: 'no-store' })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      return data
    }
    setState(prev => ({ ...prev, loading: true, error: '' }))
    ;(async () => {
      const uploads = await read(`${API_BASE}/api/tally/uploads`)
      const latest = Array.isArray(uploads) ? uploads[0] : null
      if (!latest) return []
      const sheets = (latest.sheets || []).slice(0, MAX_TALLY_SHEETS)
      const results = await Promise.all(sheets.map(async (sheet, sheetIndex) => {
        const query = new URLSearchParams({ sheet: sheet.sheet_name })
        const data = await read(`${API_BASE}/api/tally/uploads/${latest.id}/matches?${query}`)
        return (data.rows || []).map((row, position) => ({ ...row, _upload: latest, _sheet: sheet.sheet_name, _sheetIndex: sheetIndex, _position: row.index ?? position }))
      }))
      return results.flat()
    })()
      .then(rows => { if (alive) setState({ rows, loading: false, error: '' }) })
      .catch(err => { if (alive) setState({ rows: [], loading: false, error: err?.message || 'Could not read the Tally workbook.' }) })
    return () => { alive = false }
  }, [dataVersion])
  return useMemo(() => {
    const inScope = row => !row.voucher_date || !days.length || days.includes(row.voucher_date)
    const rows = state.rows.filter(inScope)
    return { ...state, rows, matched: rows.filter(r => r.match?.status === 'Matched').length }
  }, [state, days])
}

const tallyCheque = row => (row.cheque_number !== undefined && row.cheque_number !== null ? String(row.cheque_number) : row.instrument || '')

function useMismatches() {
  const { rows = [], cigEntries = [], rowById, uploadedFiles = {}, rangeActive, rangeDates = [], reportDate } = useReport()
  const days = useMemo(() => (rangeActive ? rangeDates : [reportDate].filter(Boolean)), [rangeActive, rangeDates, reportDate])
  const tally = useTallyMismatches(days)
  const tmb = useBankEntries('tmb', 'receipt', rangeActive || Boolean(uploadedFiles.tmb_receipt?.upload_id))
  const hdfc = useBankEntries('hdfc', 'receipt', rangeActive || Boolean(uploadedFiles.hdfc_receipt?.upload_id))

  return useMemo(() => {
    const list = []
    let matched = 0
    let waiting = 0

    rows.forEach(r => {
      if (!isUnmatched(r)) { if (r.bank_particulars?.matched) matched += 1; return }
      const bp = r.bank_particulars || {}
      list.push({
        key: `c-${r.id}`, source: 'collection', sourceLabel: 'Food collection', row: r,
        date: r.collection_date || r.report_date, party: r.customer_name, code: r.customer_code,
        document: [r.collection_number, r.document_number].filter(has).join(' · '),
        reference: r.cheque_no, amount: safeNumber(r.collected_amount ?? r.document_amount),
        reason: bp.reason || bp.status || 'Not found in the bank statement', tone: 'bad',
      })
    })

    const cigOpen = []
    cigEntries.forEach(e => {
      if (e.pending) waiting += 1
      else if (e.bank_matched) matched += 1
      else cigOpen.push(e)
    })
    buildCigRows(cigOpen, rowById || new Map()).forEach((r, i) => {
      list.push({
        key: `r-${r._cig?.register_row_id ?? i}-${r.id}`, source: 'receipt', sourceLabel: 'Receipt register', row: r,
        date: r.brt?.vr_date || r.report_date, party: r.customer_name, code: r.customer_code,
        document: brtLabel(r.brt), reference: r._cig?.ins_no, amount: safeNumber(r._cig?.debit),
        reason: r._reason || 'Not found in the bank statement', tone: 'bad',
      })
    })

    ;[['tmb', 'TMB', tmb.data], ['hdfc', 'HDFC', hdfc.data]].forEach(([bank, label, data]) => {
      ;(data?.rows || []).forEach(row => {
        const m = row.match
        if (!m) return
        if (m.status === 'Matched') { matched += 1; return }
        if (m.status === 'Out of scope') return // RE vouchers are not compared
        const values = row.values || {}
        const editable = { ...row, row_id: row.id, source_role: `${bank}_receipt` }
        list.push({
          key: `${bank}-${row.id}-${row.report_date || ''}`, source: bank, sourceLabel: `${label} Statement of Account`, row: editable,
          date: valueOf(values, 'Voucher Date') || row.report_date, party: valueOf(values, 'Particulars'), code: null,
          document: valueOf(values, 'Voucher Number'), reference: valueOf(values, 'InstrumentNumber', 'Instrument Number'),
          amount: safeNumber(valueOf(values, 'Debit')) || safeNumber(valueOf(values, 'Credit')),
          reason: m.reason || m.status, tone: m.status === 'Amount matched' ? 'warn' : 'bad',
        })
      })
    })
    tally.rows.forEach(row => {
      const m = row.match || {}
      if (m.status === 'Matched') return
      const bank = m.bank
      list.push({
        key: `tally-${row._upload?.id}-${row._sheetIndex}-${row._position}`, source: 'tally', sourceLabel: 'Tally', row, tally: true,
        date: row.voucher_date ? formatDay(row.voucher_date, false) : row.date, party: row.particulars, code: null,
        document: [row.vch_no && `Vch ${row.vch_no}`, row._sheet].filter(has).join(' · '),
        reference: tallyCheque(row) || null, amount: safeNumber(row.amount),
        reason: [m.reason || m.status || 'Not found in the bank statement',
          bank ? `bank ${bank.bank} ${formatDay(bank.date, false)}${bank.bank_statement_id ? ` · ID ${bank.bank_statement_id}` : ''}` : ''].filter(Boolean).join(' · '),
        tone: m.status === 'Amount matched' ? 'warn' : 'bad',
      })
    })
    return {
      list, matched: matched + tally.matched, waiting,
      loading: tmb.loading || hdfc.loading || tally.loading, tallyError: tally.error,
    }
  }, [rows, cigEntries, rowById, tmb.data, hdfc.data, tmb.loading, hdfc.loading, tally])
}

const SOURCES = [
  { key: 'all', label: 'All' },
  { key: 'collection', label: 'Food collection' },
  { key: 'receipt', label: 'Receipts' },
  { key: 'tmb', label: 'TMB' },
  { key: 'hdfc', label: 'HDFC' },
  { key: 'tally', label: 'Tally' },
]

export default function MismatchPage({ compact = false }) {
  const { can } = useAuth()
  const report = useReport()
  const { result, restoring, uploadedCount, uploading, busy, reconciling, setEditing, processFiles, runReconcile, rangeActive, rangeDates, reportDate, decorateRow, setView } = report
  const { list, matched, waiting, loading, tallyError } = useMismatches()
  const [source, setSource] = useState('all')
  const [query, setQuery] = useState('')
  const fileRef = useRef(null)

  const counts = useMemo(() => {
    const out = { all: list.length }
    list.forEach(item => { out[item.source] = (out[item.source] || 0) + 1 })
    return out
  }, [list])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return list
      .filter(item => source === 'all' || item.source === source)
      .filter(item => !q || [item.party, item.code, item.document, item.reference, item.reason, item.sourceLabel, String(item.amount)].join(' ').toLowerCase().includes(q))
      .map(item => ({ ...item, row: decorateRow && !item.tally ? decorateRow(item.row) : item.row }))
  }, [list, source, query, decorateRow])
  const total = shown.reduce((sum, item) => sum + item.amount, 0)
  const dayLabel = rangeActive ? `${formatDay(rangeDates[0], false)} – ${formatDay(rangeDates[rangeDates.length - 1], false)}` : formatDay(reportDate, false)

  // Nothing uploaded yet for the date: one simple upload card.
  if (!compact && !restoring && !uploadedCount && !rangeActive && !list.length) {
    return (
      <section className="panel mismatch-empty upload-hero"
        onDragOver={e => { if (can.edit) e.preventDefault() }}
        onDrop={e => { if (!can.edit) return; e.preventDefault(); processFiles(Array.from(e.dataTransfer.files || [])) }}>
        <span className="hero-icon"><Icon name="upload" size={30} /></span>
        <h2>Upload your books and the bank statement</h2>
        <p>Drop the account book / ERP files (food collection, receipt register, Statement of Account, Tally Cheque in Hand Book) and the TMB or HDFC bank statement for {dayLabel}. They are compared with the bank statement and only the entries that do not match are shown here.</p>
        {can.edit && (
          <>
            <input ref={fileRef} type="file" multiple accept=".csv,.xlsx,.xls" hidden onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; if (files.length) processFiles(files) }} />
            <button type="button" className="lime-btn" disabled={uploading || busy} onClick={() => fileRef.current?.click()}>
              <Icon name="upload" size={18} /> {uploading ? 'Uploading…' : 'Upload files'}
            </button>
          </>
        )}
      </section>
    )
  }

  return (
    <section className={`panel tone-questions mismatch-panel ${compact ? 'compact' : ''}`} aria-label="Mismatched entries">
      <div className="mismatch-head">
        <div>
          <h2>Mismatched <span className="title-count">{list.length.toLocaleString('en-IN')} {list.length === 1 ? 'entry' : 'entries'}</span></h2>
          <p className="helper">{dayLabel} · entries of your books not found in the bank statement{matched ? ` · ${matched.toLocaleString('en-IN')} matched` : ''}{waiting ? ` · ${waiting} waiting for a missing file` : ''}</p>
        </div>
        <label className="mismatch-search">
          <Icon name="search" size={17} />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search…" aria-label="Search mismatched entries" />
        </label>
      </div>

      <div className="mismatch-sources" role="group" aria-label="Show entries from">
        {SOURCES.filter(s => s.key === 'all' || counts[s.key]).map(s => (
          <button key={s.key} type="button" className={`source-chip ${source === s.key ? 'active' : ''}`} aria-pressed={source === s.key} onClick={() => setSource(s.key)}>
            {s.label}<span>{(counts[s.key] || 0).toLocaleString('en-IN')}</span>
          </button>
        ))}
        {shown.length > 0 && <span className="mismatch-total">Total {formatAmount(total)}</span>}
      </div>

      {!result && !rangeActive && uploadedCount > 0 && (
        <div className="notice warn">
          {reconciling || busy ? 'Comparing the uploaded files with the bank statement…' : 'The uploaded files have not been compared with the bank statement yet.'}
          {can.reconcile && !reconciling && !busy && <button type="button" className="primary inline-action" onClick={() => runReconcile('reconcile-four-files', false)}>Compare now</button>}
        </div>
      )}

      {tallyError && <div className="notice warn">Tally: {tallyError}</div>}

      {!shown.length ? (
        <div className="mismatch-clear">
          <span className="clear-icon">✓</span>
          <strong>{list.length ? 'No entry matches the search' : loading ? 'Checking the Statements of Account and Tally…' : result || rangeActive ? 'Every entry matches the bank statement' : 'Nothing to compare yet'}</strong>
        </div>
      ) : (
        <div className="mismatch-list" role="table" aria-label="Mismatched entries">
          <div className="mismatch-row mismatch-header" role="row">
            <span role="columnheader">Date</span>
            <span role="columnheader">Outlet / Party</span>
            {!compact && <span role="columnheader">From</span>}
            <span role="columnheader">Reference</span>
            <span role="columnheader" className="num">Amount</span>
            <span role="columnheader" aria-label="Edit" />
          </div>
          {shown.map(item => {
            const canEdit = !item.tally && can.edit && editTargetOf(item.row)
            return (
              <div key={item.key} role="row" className={`mismatch-row ${item.row?._pendingEdit ? 'pending' : ''}`}>
                <span role="cell" className="m-date">{has(item.date) ? item.date : '—'}{rangeActive && item.row?.report_date && <small>report {formatDay(item.row.report_date, false)}</small>}</span>
                <span role="cell" className="m-party">
                  <span className="party-icon"><Icon name="store" size={17} /></span>
                  <span><b>{item.party || '—'}</b><small>{[item.code, item.document].filter(has).join(' · ') || ' '}</small></span>
                </span>
                {!compact && <span role="cell"><span className="badge muted">{item.sourceLabel}</span></span>}
                <span role="cell" className="m-ref">
                  <RefGlow tone={item.tone} label={item.tone === 'warn' ? 'Amount matched' : 'Unmatched'} reason={item.reason}>{item.reference || 'no reference'}</RefGlow>
                  <span className={`reason-chip ${item.tone}`}>{item.reason}</span>
                  <PendingLine change={item.row?._pendingEdit} />
                </span>
                <span role="cell" className="num m-amount">{formatAmount(item.amount)}</span>
                <span role="cell" className="m-actions">
                  {item.tally && <button type="button" className="icon-btn" aria-label={`Open ${item.party || 'voucher'} in Tally`} title={can.admin ? 'Open in Tally to correct the cheque number' : 'Open in Tally'} onClick={() => setView('tally')}>↗</button>}
                  {canEdit && <button type="button" className="icon-btn" aria-label={`Correct ${item.party || 'entry'}`} title="Correct the reference" onClick={() => setEditing(item.row)}>✎</button>}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}