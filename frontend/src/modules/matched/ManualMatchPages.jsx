import React, { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import DataTable from '../../components/DataTable'
import Icon from '../../components/Icons'
import ModuleHeader from '../../components/ModuleHeader'
import { formatDay, formatStamp } from '../../lib/dates'
import { display, formatAmount, has, safeNumber } from '../../lib/format'
import { useMatch } from '../matching/MatchContext'

// Two read-outs of the matches made by hand on the Mismatched page:
//  · Newly Matched — every manual match, newest first; the ones made since the module was last
//    opened carry a "New" tag (and a dot on the module in the left rail).
//  · Reviewed Entries — the original entries replaced with "Create new entry": they stay on record,
//    marked reversed with the reviewer's note, next to the new entry that was matched instead.
const BOOK_LABEL = { collection: 'Food collection', receipt: 'Receipt', tmb: 'TMB SOA', hdfc: 'HDFC SOA', tally: 'Tally' }
const BANK_LABEL = { bank_statement: 'Bank statement', tmb: 'TMB bank', hdfc: 'HDFC bank' }
const day = iso => (iso ? formatDay(iso, false) : '—')
const bankText = m => [m.bank.remarks, has(m.bank.chq_no) && `Chq ${m.bank.chq_no}`].filter(Boolean).join(' · ')

function UnmatchButton({ match }) {
  const { removeMatch } = useMatch()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <button type="button" className="icon-btn entry-delete-btn" disabled={busy}
      data-tip={error || 'Unmatch — the entry goes back to Mismatched'} aria-label={`Unmatch ${match.match_uid}`}
      onClick={async () => {
        setBusy(true); setError('')
        try { await removeMatch(match.match_uid) } catch (err) { setError(err?.message || 'Could not unmatch.') } finally { setBusy(false) }
      }}>
      <Icon name="history" size={16} />
    </button>
  )
}

export function NewlyMatchedPage() {
  const { can } = useAuth()
  const { manual, manualError, seenAt, unseenCount, markMatchesSeen } = useMatch()
  // The "New" tags keep the moment the module was opened, so they stay while the reviewer reads.
  const [since] = useState(seenAt)
  useEffect(() => { if (unseenCount) markMatchesSeen() }, [unseenCount, markMatchesSeen])

  const rows = useMemo(() => manual.map(m => {
    const entry = m.kind === 'journal' && m.journal ? { ...m.book, ...Object.fromEntries(Object.entries(m.journal).filter(([, v]) => has(v))) } : m.book
    return { ...m, entry, match_status: 'Matched', isNew: Boolean(m.matched_at && (!since || m.matched_at > since)) }
  }), [manual, since])
  const fresh = rows.filter(r => r.isNew).length

  const columns = [
    {
      key: 'when', label: 'Matched on', text: r => `${formatStamp(r.matched_at)} ${r.matched_by || ''}`, value: r => r.matched_at || '',
      render: r => <div className="cell"><b>{formatStamp(r.matched_at)}</b><span className="tiny">{display(r.matched_by)}</span></div>,
    },
    {
      key: 'uid', label: 'Match ID', text: r => r.match_uid,
      render: r => <div className="cell"><code className="match-uid">{r.match_uid}</code>{r.isNew && <span className="new-tag">New</span>}</div>,
    },
    {
      key: 'book', label: 'Book entry', text: r => `${BOOK_LABEL[r.entry.source] || r.entry.source} ${r.entry.party || ''} ${r.entry.date || ''}`,
      render: r => (
        <div className="cell">
          <b>{display(r.entry.party)}</b>
          <span className="tiny">{BOOK_LABEL[r.entry.source] || r.entry.source} · {day(r.entry.date)}{r.kind === 'journal' && ' · new entry'}</span>
        </div>
      ),
    },
    { key: 'ref', label: 'Reference', text: r => r.entry.ref || '', render: r => <code>{display(r.entry.ref)}</code> },
    { key: 'amount', label: 'Amount', numeric: true, value: r => safeNumber(r.entry.amount), text: r => String(r.entry.amount ?? ''), render: r => <span className="amt">{formatAmount(r.entry.amount)}</span> },
    {
      key: 'bank', label: 'Bank line', text: r => `${BANK_LABEL[r.bank.source] || r.bank.source} ${bankText(r)} ${r.bank.date || ''}`,
      render: r => <div className="cell"><span className="review-truncate">{display(bankText(r))}</span><span className="tiny">{BANK_LABEL[r.bank.source] || r.bank.source} · {day(r.bank.date)}</span></div>,
    },
    { key: 'bank_amount', label: 'Bank amount', numeric: true, value: r => safeNumber(r.bank.amount), text: r => String(r.bank.amount ?? ''), render: r => <span className="amt">{formatAmount(r.bank.amount)}</span> },
    { key: 'note', label: 'Note', text: r => r.note || '', render: r => <span className="tiny">{display(r.note)}</span> },
    ...(can.edit ? [{ key: 'undo', label: '', ariaLabel: 'Unmatch', hideHeader: true, noFilter: true, center: true, text: () => '', render: r => <UnmatchButton match={r} /> }] : []),
  ]

  return (
    <section className="panel register-panel">
      <ModuleHeader title="Newly matched" tag="All dates"
        subtitle="Entries matched by hand on the Mismatched page, newest first. Matches made since you last opened this module are tagged New."
        chip={`${rows.length.toLocaleString('en-IN')} matched${fresh ? ` · ${fresh} new` : ''}`} />
      {manualError && <div className="notice error">{manualError}</div>}
      <DataTable columns={columns} rows={rows} csvName="newly_matched.csv" comparisonKey={r => r.match_uid}
        placeholder="Search party, reference, match id, bank remarks…" emptyText="No entries have been matched by hand yet." minWidth={1100} />
    </section>
  )
}

export function ReviewedPage() {
  const { manual, manualError } = useMatch()
  const rows = useMemo(() => manual.filter(m => m.kind === 'journal'), [manual])

  const columns = [
    {
      key: 'when', label: 'Reviewed on', text: r => `${formatStamp(r.matched_at)} ${r.matched_by || ''}`, value: r => r.matched_at || '',
      render: r => <div className="cell"><b>{formatStamp(r.matched_at)}</b><span className="tiny">{display(r.matched_by)}</span></div>,
    },
    {
      key: 'old', label: 'Original entry', text: r => `${BOOK_LABEL[r.book.source] || r.book.source} ${r.book.party || ''} ${r.book.date || ''}`,
      render: r => <div className="cell"><b>{display(r.book.party)}</b><span className="tiny">{BOOK_LABEL[r.book.source] || r.book.source} · {day(r.book.date)}</span></div>,
    },
    { key: 'old_ref', label: 'Reference', text: r => r.book.ref || '', render: r => <code>{display(r.book.ref)}</code> },
    { key: 'old_amount', label: 'Amount', numeric: true, value: r => safeNumber(r.book.amount), text: r => String(r.book.amount ?? ''), render: r => <span className="amt">{formatAmount(r.book.amount)}</span> },
    {
      key: 'status', label: 'Status', text: r => `Reversed ${r.note || ''}`,
      render: r => <div className="cell"><span className="reviewed-tag">Reversed</span><span className="tiny">{display(r.note)}</span></div>,
    },
    {
      key: 'new', label: 'Replaced by', text: r => [r.journal?.party, r.journal?.ref, r.journal?.amount].filter(has).join(' '),
      render: r => (
        <div className="cell">
          <b>{display(r.journal?.party ?? r.book.party)}</b>
          <span className="tiny">{[has(r.journal?.ref) && r.journal.ref, has(r.journal?.amount) && formatAmount(r.journal.amount), has(r.journal?.date) && day(r.journal.date)].filter(Boolean).join(' · ') || 'Same details'}</span>
        </div>
      ),
    },
    { key: 'uid', label: 'Match ID', text: r => r.match_uid, render: r => <code className="match-uid">{r.match_uid}</code> },
  ]

  return (
    <section className="panel register-panel">
      <ModuleHeader title="Reviewed entries" tag="All dates"
        subtitle="Original entries replaced with “Create new entry” on the Mismatched page. They stay on record, marked reversed with the note, beside the new entry that was matched."
        chip={`${rows.length.toLocaleString('en-IN')} reviewed`} />
      {manualError && <div className="notice error">{manualError}</div>}
      <DataTable columns={columns} rows={rows} csvName="reviewed_entries.csv" comparisonKey={r => r.match_uid}
        placeholder="Search party, reference, note, match id…" emptyText="No entries have been replaced with a new entry yet." minWidth={1050} />
    </section>
  )
}
