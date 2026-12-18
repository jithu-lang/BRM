import React, { useEffect, useMemo } from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import NoResult from '../../components/NoResult'
import { RefGlow } from '../../components/cells'
import { useReport } from '../../app/ReportProvider'
import { display, formatAmount, formatPlain, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { useSessionState } from '../../lib/useSessionState'
import CollectionPage from '../collection/CollectionPage'
import { RegisterReceipts } from '../receipt/ReceiptPage'
import TallyPage from '../tally/TallyPage'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'
import { SOURCES, sourceOf } from '../mismatch/entries'
import { isoOf, useBookSplit } from '../matching/deskData'

// Books: every book file in one module. The tabs switch between the files (All, Food collection,
// Receipt register, TMB / HDFC Statement of Account, Tally); every table uses the Food Collection
// layout and follows the dates chosen in the calendar at the top of the page.
export const BOOK_TABS = [{ key: 'all', label: 'All' }, ...SOURCES.map(s => ({ key: s.key, label: s.short }))]
const TAB_OF_VIEW = { collection: 'collection', receipt: 'receipt', tally: 'tally' }

export default function BooksPage({ openTab, compare = false }) {
  const { reportDate, rangeActive, rangeDates, result, restoring, rangeLoading, goUpload } = useReport()
  const [tab, setTab] = useSessionState('brm-books-tab', 'all')
  // Opened as "Food collection" / "Receipt" / "Tally" (links elsewhere in the app): show that tab.
  useEffect(() => { if (TAB_OF_VIEW[openTab]) setTab(TAB_OF_VIEW[openTab]) }, [openTab, setTab])
  const days = useMemo(() => (rangeActive ? rangeDates : [reportDate]).filter(Boolean), [rangeActive, rangeDates, reportDate])
  const books = useBookSplit(days)
  const counts = useMemo(() => {
    const out = { all: 0 }
    for (const item of [...books.open, ...books.matched, ...(books.reversed || [])]) {
      if (!days.includes(item.reportDate) && !days.includes(isoOf(item.date))) continue
      out[item.source] = (out[item.source] || 0) + 1
      out.all += 1
    }
    return out
  }, [books, days])

  const needsReport = (tab === 'collection' || tab === 'receipt') && !result
  return (
    <div className="books-page">
      <div className="cmp-sources books-tabs" role="tablist" aria-label="Book files">
        {BOOK_TABS.map(t => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
            {t.label}{counts[t.key] ? <span>{counts[t.key].toLocaleString('en-IN')}</span> : null}
          </button>
        ))}
      </div>
      {needsReport ? (restoring || rangeLoading ? <section className="panel empty-state"><p className="helper">Loading…</p></section> : <NoResult onGo={goUpload} />)
        : tab === 'collection' ? <CollectionPage />
        : tab === 'receipt' ? <RegisterReceipts />
        : tab === 'tally' ? <TallyPage />
        : tab === 'tmb' || tab === 'hdfc' ? <SoaPanel bank={tab} />
        : <AllBooks books={books} days={days} compare={compare} />}
    </div>
  )
}

function SoaPanel({ bank }) {
  const label = bank.toUpperCase()
  return (
    <section className="panel register-panel">
      <ModuleHeader title={`${label} Statement of Account`}
        subtitle={`Receipts booked to the ${label} account, checked against the ${label} bank statement by the voucher rules (CO, JV, BP, BRT, DR …). Hover an instrument for the rule and the bank line.`} />
      <AccountEntriesTable key={bank} bank={bank} kind="receipt" />
    </section>
  )
}

// ---- All: one table of every book entry, in the Food Collection layout ------------------------
const TONE_LABEL = { ok: 'Matched', bad: 'Mismatch', warn: 'Amount matched', muted: 'Pending' }
const ALL_COLUMNS = [
  {
    key: 'party', label: 'Party', text: r => [r.party, r.code, sourceOf(r.source).label].filter(has).join(' '),
    render: r => (
      <div className="cell">
        <b>{display(r.party)}</b>
        <span className="sub"><span className={`src-tag src-${r.source}`}>{sourceOf(r.source).short}</span> {[r.code].filter(has).join(' · ')}</span>
      </div>
    ),
  },
  {
    key: 'voucher', label: 'Bill / voucher', value: r => Date.parse(isoOf(r.date) || r.reportDate || '') || 0, text: r => [r.date, r.document].filter(has).join(' '),
    render: r => <div className="cell"><span className="sub">{isoOf(r.date) ? formatDay(isoOf(r.date), false) : display(r.date)}</span><b>{display(r.document)}</b></div>,
  },
  {
    key: 'amount', label: 'Amount', numeric: true, value: r => r.amount || 0, text: r => String(r.amount ?? ''),
    render: r => (r.amount ? <span className="amt">{formatAmount(r.amount)}</span> : <span className="none">—</span>),
  },
  {
    key: 'received', label: 'Received', numeric: true, value: r => r.link?.amount || 0, text: r => [r.link?.date, r.link?.remarks, r.link?.amount].filter(has).join(' '),
    render: r => (r.link ? (
      <div className="cell">
        <span className="sub">{r.link.source === 'challan' ? 'Challan' : r.link.source === 'tmb' ? 'TMB bank' : r.link.source === 'hdfc' ? 'HDFC bank' : 'Bank statement'}</span>
        <span className="sub">{isoOf(r.link.date) ? formatDay(isoOf(r.link.date), false) : display(r.link.date)}</span>
        <span className="money">{formatPlain(r.link.amount)}</span>
      </div>
    ) : <span className="none">—</span>),
  },
  {
    key: 'instrument', label: 'Instrument/cheque', text: r => [r.reference, r.status, r.reason, r.link?.how, r.link?.remarks].filter(has).join(' '),
    render: r => (
      <div className="cell">
        <RefGlow tone={r.tone || 'muted'} label={r.status || TONE_LABEL[r.tone] || ''} reason={[r.link?.how, r.link?.remarks, r.link?.note, r.tone !== 'ok' && r.reason].filter(Boolean).join('\n')}>
          {has(r.reference) ? <b>{r.reference}</b> : <span className="none">No instrument</span>}
        </RefGlow>
      </div>
    ),
  },
]
const ALL_CSV = [
  ['Source', r => sourceOf(r.source).label], ['Date', r => r.date], ['Party', r => r.party], ['Code', r => r.code],
  ['Bill / voucher', r => r.document], ['Reference', r => r.reference], ['Amount', r => r.amount], ['Status', r => r.status],
  ['Bank date', r => r.link?.date], ['Bank remarks', r => r.link?.remarks], ['Bank amount', r => r.link?.amount],
  ['How it matched', r => r.link?.how], ['Reason / note', r => r.link?.note || r.reason],
]

function AllBooks({ books, days, compare = false }) {
  const rows = useMemo(() => [...books.open, ...books.matched, ...(books.reversed || [])]
    .filter(item => days.includes(item.reportDate) || days.includes(isoOf(item.date)))
    .map(item => ({ ...item, report_date: item.reportDate }))
    .sort((a, b) => String(isoOf(a.date) || a.reportDate).localeCompare(String(isoOf(b.date) || b.reportDate))), [books, days])
  const open = rows.filter(r => r.tone === 'bad' || r.tone === 'warn').length
  const total = rows.reduce((t, r) => t + (r.amount || 0), 0)
  const matchedTotal = rows.filter(r => r.tone === 'ok').reduce((t, r) => t + (r.amount || 0), 0)
  return (
    <section className="panel register-panel">
      <ModuleHeader title="All books" subtitle="Every entry of every book file for the chosen dates — food collection, receipt register, TMB / HDFC Statement of Account and Tally — with its bank match. Hover an instrument for how it matched or why not."
        chip={`${rows.length.toLocaleString('en-IN')} entries · ${open.toLocaleString('en-IN')} mismatches`} />
      <DataTable columns={ALL_COLUMNS} rows={rows} csvName="books_all.csv" csvColumns={ALL_CSV}
        placeholder="Search party, voucher, instrument, bank line…" minWidth={1100}
        comparisonToolbar={compare}
        emptyText={books.loading ? 'Loading the books…' : 'No book entries for these dates.'} />
      <div className="footer-totals">
        <span>Entries <strong>{formatAmount(total)}</strong></span>
        <span>Matched <strong>{formatAmount(matchedTotal)}</strong></span>
      </div>
    </section>
  )
}
