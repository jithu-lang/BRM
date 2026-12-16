import React, { useEffect, useMemo, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { editTargetOf } from '../../components/EditEntryDialog'
import Icon from '../../components/Icons'
import { tipProps } from '../../components/HoverTip'
import { PendingLine } from '../../components/PendingLine'
import { formatAmount, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { sourceOf } from './entries'

// Dates come as 11/12/2026, 2026-12-11 or 11 Dec 2026 depending on the file: show one format.
function niceDate(value) {
  const text = String(value ?? '').trim()
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return formatDay(`${m[1]}-${m[2]}-${m[3]}`, false)
  m = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/)
  if (m) return formatDay(`${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, false)
  return text || '—'
}

// References like 0328gpay21/10/26 may wrap only after a "/", never in the middle of a number.
const breakAfterSlash = text => String(text).split(/(?<=\/)/).map((part, i) => <React.Fragment key={i}>{i > 0 && <wbr />}{part}</React.Fragment>)

const PAGE = 150 // rows drawn at a time; "Show more" adds the next ones (long lists stay smooth)

// The open entries as clean rows: a coloured edge (red unmatched, amber amount only), date, party,
// the reference pill and the amount. Hovering a row shows where it comes from and why it is open.
// showReportDate: Carry Forward lists every date, so each row also names its report date.
// linking (compare view only): { activeKey, candidates, bankMatches(item), onPick(item) } — rows show
// how many unlinked bank rows share their amount, and clicking one traces it in the bank statement.
export default function EntryList({ items, compact = false, showReportDate = false, emptyTitle, emptyText, loading = false, search = true, linking = null }) {
  const { can } = useAuth()
  const { setEditing, decorateRow, setView } = useReport()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => { setLimit(PAGE) }, [items, query])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items
      .filter(item => !q || [item.party, item.code, item.document, item.reference, item.reason, sourceOf(item.source).label, item.reportDate, String(item.amount)]
        .join(' ').toLowerCase().includes(q))
      .map(item => ({ ...item, row: decorateRow && !item.tally ? decorateRow(item.row) : item.row }))
  }, [items, query, decorateRow])
  const total = shown.reduce((sum, item) => sum + item.amount, 0)

  return (
    <div className={`entry-list-wrap ${compact ? 'compact' : ''}`}>
      {search && (
        <div className="entry-toolbar">
          <label className="mismatch-search">
            <Icon name="search" size={17} />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search party, reference, amount…" aria-label="Search entries" />
          </label>
          {shown.length > 0 && <span className="entry-total"><b>{shown.length.toLocaleString('en-IN')}</b> {shown.length === 1 ? 'entry' : 'entries'} · <b>{formatAmount(total)}</b></span>}
        </div>
      )}

      {!shown.length ? (
        <div className="mismatch-clear">
          <span className="clear-icon">{loading ? '…' : '✓'}</span>
          <strong>{loading ? 'Checking…' : items.length ? 'Nothing matches the search' : emptyTitle || 'All clear'}</strong>
          {!loading && !items.length && emptyText && <span className="helper">{emptyText}</span>}
        </div>
      ) : (
        <div className="entry-list" role="table" aria-label="Open entries">
          <div className="entry-row entry-head" role="row">
            <span role="columnheader">Date</span>
            <span role="columnheader">Party</span>
            <span role="columnheader">Reference</span>
            <span role="columnheader" className="num">Amount</span>
            <span role="columnheader" aria-label="Actions" />
          </div>
          {shown.slice(0, limit).map(item => {
            const src = sourceOf(item.source)
            const canEdit = !item.tally && can.edit && editTargetOf(item.row)
            const inBank = linking ? linking.bankMatches(item) : 0
            const pick = linking ? e => {
              if (e.type === 'keydown' && e.key !== 'Enter') return
              if (e.target.closest('button, a, input')) return
              linking.onPick(item)
            } : undefined
            return (
              <div key={item.key} role="row" tabIndex={0}
                className={['entry-row', item.tone, item.row?._pendingEdit && 'pending', linking && 'linkable',
                  linking?.activeKey === item.key && 'traced', linking?.candidates && 'candidate', inBank > 0 && 'has-pair'].filter(Boolean).join(' ')}
                onClick={pick} onKeyDown={pick} aria-selected={linking ? linking.activeKey === item.key : undefined}
                {...tipProps(`${src.label} · ${item.status}`, linking
                  ? [item.reason, inBank ? `${inBank} unlinked bank ${inBank === 1 ? 'row has' : 'rows have'} this amount — click to see ${inBank === 1 ? 'it' : 'them'}` : 'No unlinked bank row has this amount'].filter(Boolean)
                  : item.reason, item.tone)}>
                <span role="cell" className="e-date">
                  {has(item.date) ? niceDate(item.date) : '—'}
                  {showReportDate && item.reportDate && formatDay(item.reportDate, false) !== niceDate(item.date) && <small>report {formatDay(item.reportDate, false)}</small>}
                </span>
                <span role="cell" className="e-party">
                  <b>{item.party || '—'}</b>
                  <small><span className={`src-tag src-${item.source}`}>{src.short}</span>{[item.code, item.document].filter(has).join(' · ')}</small>
                </span>
                <span role="cell" className="e-ref">
                  <span className={`ref-pill ${item.tone}`}><i />{item.reference ? breakAfterSlash(item.reference) : 'no reference'}</span>
                  <small className={`e-status ${item.tone}`}>{item.status}</small>
                  <PendingLine change={item.row?._pendingEdit} />
                </span>
                <span role="cell" className="num e-amount">
                  {formatAmount(item.amount)}
                  {linking && <small className={`bank-hit ${inBank ? 'yes' : 'no'}`}>{inBank ? `⇄ ${inBank} in bank` : 'not in bank'}</small>}
                </span>
                <span role="cell" className="e-actions">
                  {item.tally && <button type="button" className="icon-btn" aria-label={`Open ${item.party || 'voucher'} in Tally`} onClick={() => setView('tally')}>↗</button>}
                  {canEdit && <button type="button" className="icon-btn" aria-label={`Correct ${item.party || 'entry'}`} onClick={() => setEditing(item.row)}>✎</button>}
                </span>
              </div>
            )
          })}
          {shown.length > limit && (
            <button type="button" className="show-more" onClick={() => setLimit(l => l + PAGE)}>
              Show {Math.min(PAGE, shown.length - limit).toLocaleString('en-IN')} more of {(shown.length - limit).toLocaleString('en-IN')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
