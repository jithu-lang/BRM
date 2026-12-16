import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import Icon from '../../components/Icons'
import { tipProps } from '../../components/HoverTip'
import { useBankEntries } from '../bankAccounts/useBankEntries'
import { formatAmount } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import EntryList from './EntryList'
import { amountKey, useCompare } from '../compare/CompareContext'
import {
  SOURCES, collectionItem, openCollection, openRegister, receiptItems, soaItem, tallyItem, useSourceTotals, useTallyRows,
} from './entries'

// Home page: a small dashboard of the uploaded documents (open / total per file) and every entry of
// the books for the selected date (or range) that did not match the bank statement.
// compact: the right-hand box of the compare view (no dashboard, no upload card).
function useMismatches() {
  const { rows = [], cigEntries = [], rowById, uploadedFiles = {}, rangeActive, rangeDates = [], reportDate } = useReport()
  const days = useMemo(() => (rangeActive ? rangeDates : [reportDate].filter(Boolean)), [rangeActive, rangeDates, reportDate])
  const tally = useTallyRows()
  const tmb = useBankEntries('tmb', 'receipt', rangeActive || Boolean(uploadedFiles.tmb_receipt?.upload_id))
  const hdfc = useBankEntries('hdfc', 'receipt', rangeActive || Boolean(uploadedFiles.hdfc_receipt?.upload_id))

  return useMemo(() => {
    const inDays = row => !row.voucher_date || !days.length || days.includes(row.voucher_date)
    const tallyRows = tally.rows.filter(inDays)
    const soaRows = data => (data?.rows || []).filter(row => row.match && row.match.status !== 'Out of scope')
    const items = [
      ...openCollection(rows).map(collectionItem),
      ...receiptItems(openRegister(cigEntries), rowById),
      ...soaRows(tmb.data).filter(r => r.match.status !== 'Matched').map(r => soaItem('tmb', r)),
      ...soaRows(hdfc.data).filter(r => r.match.status !== 'Matched').map(r => soaItem('hdfc', r)),
      ...tallyRows.filter(r => r.match?.status !== 'Matched').map(tallyItem),
    ]
    const totals = {
      collection: rows.length || null,
      receipt: cigEntries.filter(e => !e.pending).length || null,
      tmb: soaRows(tmb.data).length || null,
      hdfc: soaRows(hdfc.data).length || null,
      tally: tallyRows.length || null,
    }
    return {
      items, totals, waiting: cigEntries.filter(e => e.pending).length,
      loading: tmb.loading || hdfc.loading || tally.loading, tallyError: tally.error,
    }
  }, [rows, cigEntries, rowById, tmb.data, hdfc.data, tmb.loading, hdfc.loading, tally, days])
}

// Dashboard: one card per uploaded document — open entries, out of how many, and a matched bar.
// The cards are also the filter of the list below (click again to show every file).
export function SourceCards({ totals, value, onChange, kind = 'mismatch' }) {
  const allOpen = SOURCES.reduce((n, s) => n + (totals[s.key]?.open || 0), 0)
  const allAmount = SOURCES.reduce((n, s) => n + (totals[s.key]?.amount || 0), 0)
  const shown = SOURCES.filter(s => totals[s.key]?.total || totals[s.key]?.open)
  return (
    <div className="source-cards" role="group" aria-label="Files">
      <button type="button" className={`source-card all ${value === 'all' ? 'active' : ''}`} aria-pressed={value === 'all'} onClick={() => onChange('all')}>
        <span className="sc-label">{kind === 'carry' ? 'All carried forward' : 'All mismatched'}</span>
        <strong>{allOpen.toLocaleString('en-IN')}</strong>
        <span className="sc-sub">{formatAmount(allAmount)}</span>
      </button>
      {shown.map(s => {
        const t = totals[s.key]
        const matchedPct = t.total ? Math.max(0, Math.min(100, ((t.total - t.open) / t.total) * 100)) : 0
        return (
          <button key={s.key} type="button" className={`source-card src-${s.key} ${value === s.key ? 'active' : ''} ${t.open ? '' : 'clear'}`}
            aria-pressed={value === s.key} onClick={() => onChange(value === s.key ? 'all' : s.key)}
            {...tipProps(s.label, t.total
              ? [`${t.open.toLocaleString('en-IN')} open of ${t.total.toLocaleString('en-IN')} entries`, `${matchedPct.toFixed(0)}% matched`, `Open amount ${formatAmount(t.amount)}`]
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
  const { items, totals, waiting, loading, tallyError } = useMismatches()
  const perSource = useSourceTotals(items, totals)
  const [source, setSource] = useState('all')
  const fileRef = useRef(null)
  const compare = useCompare() // set only in the Bank Statement ⇄ Mismatched view
  const setBookItems = compare?.setBookItems
  useEffect(() => { setBookItems?.(items) }, [items, setBookItems])
  const trace = compare?.trace
  const shownItems = useMemo(() => {
    let out = source === 'all' ? items : items.filter(item => item.source === source)
    if (compare?.trace?.from === 'bank') out = out.filter(item => amountKey(item.amount) === compare.trace.amount)
    else if (compare?.pairsOnly) out = out.filter(item => compare.bank.open.has(amountKey(item.amount)))
    return out
  }, [items, source, compare])
  // Compare view: each open entry shows how many unlinked bank rows have its amount; a click traces it.
  const linking = compare ? {
    activeKey: trace?.from === 'books' ? trace.id : null,
    candidates: trace?.from === 'bank',
    bankMatches: item => compare.bank.open.get(amountKey(item.amount)) || 0,
    onPick: item => {
      const amount = amountKey(item.amount)
      if (amount != null) compare.toggleTrace({ amount, from: 'books', id: item.key, label: item.party })
    },
  } : null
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
    <section className={`panel mismatch-panel ${compact ? 'compact' : ''}`} aria-label="Mismatched entries">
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

      <EntryList items={shownItems} compact={compact} loading={loading && !items.length} linking={linking}
        emptyTitle={trace?.from === 'bank' ? 'No open entry in the books has this amount'
          : result || rangeActive ? 'Everything matches the bank statement' : 'Nothing to compare yet'}
        emptyText={trace?.from === 'bank' ? 'This bank row is either linked already or has no entry in the books yet.' : undefined} />
    </section>
  )
}