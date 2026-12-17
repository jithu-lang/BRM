import React, { useEffect, useMemo, useRef, useState } from 'react'
import { mergeReports, useReport } from '../../app/ReportProvider'
import { API_BASE, apiFetch } from '../../api/client'
import { useAuth } from '../../auth/AuthProvider'
import Icon from '../../components/Icons'
import { tipProps } from '../../components/HoverTip'
import { useBankEntries } from '../bankAccounts/useBankEntries'
import { formatAmount } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import EntryList from './EntryList'
import { SOURCES, splitBooks, useSourceTotals, useTallyRows } from './entries'
import { useMatch } from '../matching/MatchContext'
import { useRecordNavigation } from '../matching/RecordNavigation'

// Home page: a small dashboard of the uploaded documents (open / total per file) and every entry of
// the books for the selected date (or range) that did not match the bank statement.
// compact: the right-hand box of the compare view (no dashboard, no upload card).
function useMismatches(dateOverride = null) {
  const { rows = [], cigEntries = [], rowById, uploadedFiles = {}, rangeActive, rangeDates = [], reportDate } = useReport()
  const [localReport, setLocalReport] = useState(null)
  const [localLoading, setLocalLoading] = useState(false)
  const days = useMemo(() => (Array.isArray(dateOverride) ? dateOverride : rangeActive ? rangeDates : [reportDate].filter(Boolean)), [dateOverride, rangeActive, rangeDates, reportDate])
  useEffect(() => {
    if (!Array.isArray(dateOverride)) return undefined
    let active = true
    setLocalReport(null)
    setLocalLoading(true)
    Promise.all((dateOverride.length ? dateOverride : [reportDate]).map(async day => {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/state?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`Could not load ${day} (HTTP ${response.status}).`)
      const data = await response.json()
      return { day, report: data.report || null }
    }))
      .then(states => { if (active) setLocalReport(mergeReports(states)) })
      .catch(() => { if (active) setLocalReport(null) })
      .finally(() => { if (active) setLocalLoading(false) })
    return () => { active = false }
  }, [dateOverride, reportDate])

  const selectedRows = Array.isArray(dateOverride) ? (localReport?.collection_details?.rows || []) : rows
  const selectedCigEntries = Array.isArray(dateOverride) ? (localReport?.cigarette_details?.entries || []) : cigEntries
  const selectedRowById = useMemo(() => Array.isArray(dateOverride)
    ? new Map(selectedRows.map(row => [row.id, row]))
    : rowById, [dateOverride, selectedRows, rowById])
  const tally = useTallyRows()
  const { mode, byBook } = useMatch()
  const tmb = useBankEntries('tmb', 'receipt', Array.isArray(dateOverride) || rangeActive || Boolean(uploadedFiles.tmb_receipt?.upload_id), dateOverride)
  const hdfc = useBankEntries('hdfc', 'receipt', Array.isArray(dateOverride) || rangeActive || Boolean(uploadedFiles.hdfc_receipt?.upload_id), dateOverride)

  return useMemo(() => {
    const inDays = row => !row.voucher_date || !days.length || days.includes(row.voucher_date)
    const tallyRows = tally.rows.filter(inDays)
    const soaRows = data => (data?.rows || []).filter(row => row.match && row.match.status !== 'Out of scope')
    // Open entries on the Mismatched face; matched ones (by the rules or by hand) on the Matched face.
    const split = splitBooks({
      rows: selectedRows, cigEntries: selectedCigEntries, rowById: selectedRowById,
      tmbRows: soaRows(tmb.data), hdfcRows: soaRows(hdfc.data), tallyRows, manualByBook: byBook,
    })
    const items = mode === 'matched' ? split.matched.map(withPartner) : split.open
    const totals = {
      collection: selectedRows.length || null,
      receipt: selectedCigEntries.filter(e => !e.pending).length || null,
      tmb: soaRows(tmb.data).length || null,
      hdfc: soaRows(hdfc.data).length || null,
      tally: tallyRows.length || null,
    }
    return {
      items, totals, waiting: selectedCigEntries.filter(e => e.pending).length,
      loading: localLoading || tmb.loading || hdfc.loading || tally.loading, tallyError: tally.error,
    }
  }, [selectedRows, selectedCigEntries, selectedRowById, tmb.data, hdfc.data, tmb.loading, hdfc.loading, tally, days, localLoading, mode, byBook])
}

// A matched entry shows the bank line it settled (in the reference cell and the hover tip).
function withPartner(item) {
  const l = item.link || {}
  const where = l.source === 'challan' ? 'Challan' : l.source === 'bank_statement' ? 'Bank' : String(l.source || '').toUpperCase()
  return {
    ...item,
    reason: [l.how, [where, l.date, l.chq && `Chq ${l.chq}`, l.remarks].filter(Boolean).join(' · '), l.uid && `Match id ${l.uid}`, l.note].filter(Boolean).join('\n'),
  }
}

// Dashboard: one card per uploaded document — open entries, out of how many, and a matched bar.
// The cards are also the filter of the list below (click again to show every file).
export function SourceCards({ totals, value, onChange, kind = 'mismatch' }) {
  const { mode } = useMatch()
  const allOpen = SOURCES.reduce((n, s) => n + (totals[s.key]?.open || 0), 0)
  const allAmount = SOURCES.reduce((n, s) => n + (totals[s.key]?.amount || 0), 0)
  const shown = SOURCES.filter(s => totals[s.key]?.total || totals[s.key]?.open)
  return (
    <div className="source-cards" role="group" aria-label="Files">
      <button type="button" className={`source-card all ${value === 'all' ? 'active' : ''}`} aria-pressed={value === 'all'} onClick={() => onChange('all')}>
        <span className="sc-label">{kind === 'carry' ? 'All carried forward' : mode === 'matched' ? 'All matched' : 'All mismatched'}</span>
        <strong>{allOpen.toLocaleString('en-IN')}</strong>
        <span className="sc-sub">{formatAmount(allAmount)}</span>
      </button>
      {shown.map(s => {
        const t = totals[s.key]
        const shownPart = kind !== 'carry' && mode === 'matched' ? t.open : t.total - t.open // t.open = entries listed on this face
        const matchedPct = t.total ? Math.max(0, Math.min(100, (shownPart / t.total) * 100)) : 0
        return (
          <button key={s.key} type="button" className={`source-card src-${s.key} ${value === s.key ? 'active' : ''} ${t.open ? '' : 'clear'}`}
            aria-pressed={value === s.key} onClick={() => onChange(value === s.key ? 'all' : s.key)}
            {...tipProps(s.label, t.total
              ? [`${t.open.toLocaleString('en-IN')} ${kind !== 'carry' && mode === 'matched' ? 'matched' : 'open'} of ${t.total.toLocaleString('en-IN')} entries`, `${matchedPct.toFixed(0)}% matched`, `Amount ${formatAmount(t.amount)}`]
              : [`${t.open.toLocaleString('en-IN')} open entries`, `Open amount ${formatAmount(t.amount)}`])}>
            <span className="sc-label"><i className={`src-dot src-${s.key}`} />{s.short}</span>
            <strong>{t.open.toLocaleString('en-IN')}{t.total ? <small> / {t.total.toLocaleString('en-IN')}</small> : null}</strong>
            {t.total ? <span className="sc-bar" aria-hidden="true"><span style={{ width: `${matchedPct}%` }} /></span> : <span className="sc-sub">{formatAmount(t.amount)}</span>}
          </button>
        )
      })}
    </div>
  )
}

export default function MismatchPage({ compact = false }) {
  const { can } = useAuth()
  const { result, restoring, uploadedCount, uploading, busy, reconciling, processFiles, runReconcile, rangeActive, rangeDates, reportDate } = useReport()
  const [tableDates, setTableDates] = useState(() => rangeActive ? rangeDates : [reportDate])
  useEffect(() => {
    if (compact) setTableDates(rangeActive ? rangeDates : [reportDate])
  }, [compact, rangeActive, rangeDates, reportDate])
  const { items, totals, waiting, loading, tallyError } = useMismatches(compact ? tableDates : null)
  const { mode: face } = useMatch()
  const perSource = useSourceTotals(items, totals)
  const [source, setSource] = useState('all')
  const fileRef = useRef(null)
  const target = useRecordNavigation()?.target
  useEffect(() => {
    if (compact && target?.date) setTableDates(days => days.includes(target.date) ? days : [target.date])
  }, [compact, target])
  const shownItems = useMemo(() => items.filter(item => source === 'all' || item.source === source || item.bookKey === target?.key), [items, source, target])
  const dayLabel = rangeActive ? `${formatDay(rangeDates[0], false)} – ${formatDay(rangeDates[rangeDates.length - 1], false)}` : formatDay(reportDate, false)

  // Nothing uploaded yet for the date: one simple upload card.
  if (!compact && !restoring && !uploadedCount && !rangeActive && !items.length && !loading) {
    return (
      <section className="panel upload-hero"
        onDragOver={e => { if (can.edit) e.preventDefault() }}
        onDrop={e => { if (!can.edit) return; e.preventDefault(); processFiles(Array.from(e.dataTransfer.files || [])) }}>
        <span className="hero-icon"><Icon name="upload" size={30} /></span>
        <h2>Nothing uploaded for {dayLabel}</h2>
        <p>Drop your books and the bank statement here. Only what does not match will show up.</p>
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
    <section className={`panel mismatch-panel face-${face === 'matched' ? 'matched' : 'mismatched'} ${compact ? 'compact' : ''}`} aria-label={face === 'matched' ? 'Matched entries' : 'Mismatched entries'}>
      {!compact && <SourceCards totals={perSource} value={source} onChange={setSource} />}
      {compact && (
        <div className="compact-sources" role="group" aria-label="Show entries from">
          {[{ key: 'all', short: 'All' }, ...SOURCES.filter(s => perSource[s.key]?.open)].map(s => (
            <button key={s.key} type="button" className={`source-chip ${source === s.key ? 'active' : ''}`} aria-pressed={source === s.key} onClick={() => setSource(s.key)}>
              {s.short}<span>{(s.key === 'all' ? items.length : perSource[s.key].open).toLocaleString('en-IN')}</span>
            </button>
          ))}
        </div>
      )}

      {!result && !rangeActive && uploadedCount > 0 && (
        <div className="notice warn slim">
          {reconciling || busy ? 'Comparing with the bank statement…' : 'Not compared with the bank statement yet.'}
          {can.reconcile && !reconciling && !busy && <button type="button" className="primary inline-action" onClick={() => runReconcile('reconcile-four-files', false)}>Compare now</button>}
        </div>
      )}
      {waiting > 0 && <div className="notice slim muted-notice">{waiting} register {waiting === 1 ? 'entry waits' : 'entries wait'} for a file that is not uploaded yet.</div>}
      {tallyError && <div className="notice warn slim">Tally: {tallyError}</div>}

      <EntryList items={shownItems} compact={compact} registerLayout showDateRange={compact} dateValues={tableDates} onDateValuesChange={setTableDates} dateLoading={loading} loading={loading && !items.length}
        emptyTitle={face === 'matched' ? 'No matched entries for these dates yet' : result || rangeActive ? 'Everything matches the bank statement' : 'Nothing to compare yet'} />
    </section>
  )
}