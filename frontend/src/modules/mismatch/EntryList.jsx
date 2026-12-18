import React, { useEffect, useMemo, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { EntryDeleteButton, EntryEditButton, canDeleteTarget, deleteTargetOf, editTargetOf } from '../../components/EditEntryDialog'
import { ToolButton } from '../../components/Icons'
import SearchToggle from '../../components/SearchToggle'
import { tipProps } from '../../components/HoverTip'
import { PendingLine } from '../../components/PendingLine'
import { formatAmount, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { sourceOf } from './entries'
import { DateRangeButton } from '../../components/GlobalBar'

// Dates come as 11/12/2026, 2026-12-11 or 11 Dec 2026 depending on the file: show one format.
function niceDate(value) {
  const text = String(value ?? '').trim()
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return formatDay(`${m[1]}-${m[2]}-${m[3]}`, false)
  m = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/)
  if (m) return formatDay(`${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, false)
  return text || '—'
}

const PAGE = 150 // rows drawn at a time; "Show more" adds the next ones (long lists stay smooth)

// The open entries as clean rows: a coloured edge (red unmatched, amber amount only), date, party,
// the reference pill and the amount. Hovering a row shows where it comes from and why it is open.
// showReportDate: Carry Forward lists every date, so each row also names its report date.
const RECORD_COLUMNS = [
  { key: 'date', label: 'Date', text: item => niceDate(item.date) },
  { key: 'party', label: 'Party', text: item => [item.party, item.code, item.document, sourceOf(item.source).label].filter(has).join(' ') },
  { key: 'reference', label: 'Reference', text: item => item.reference },
  { key: 'amount', label: 'Amount', className: 'num', text: item => `${item.amount} ${formatAmount(item.amount)}` },
]
const COMPARE_COLUMNS = [...RECORD_COLUMNS, { key: 'status', label: 'Status', text: item => item.status }]

export default function EntryList({ items, compact = false, registerLayout = false, showReportDate = false, emptyTitle, emptyText, loading = false, search = true, showDateRange = false, dateValues, onDateValuesChange, dateLoading = false }) {
  const { can } = useAuth()
  const { setEditing, decorateRow, setView, deleteEntry, deletingEntry } = useReport()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const [filters, setFilters] = useState({})
  const columns = showDateRange ? COMPARE_COLUMNS : RECORD_COLUMNS
  const showColumnFilters = registerLayout
  useEffect(() => { setLimit(PAGE) }, [items, query, filters])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const activeFilters = showColumnFilters
      ? columns.filter(column => filters[column.key]?.trim()).map(column => [column, filters[column.key].trim().toLowerCase()])
      : []
    return items
      .filter(item => !q || [item.party, item.code, item.document, item.reference, item.reason, sourceOf(item.source).label, item.reportDate, String(item.amount)]
        .join(' ').toLowerCase().includes(q))
      .filter(item => activeFilters.every(([column, value]) => String(column.text(item) ?? '').toLowerCase().includes(value)))
      .map(item => ({ ...item, row: decorateRow && !item.tally ? decorateRow(item.row) : item.row }))
  }, [items, query, filters, columns, showColumnFilters, decorateRow])

  function exportCsv() {
    const esc = value => `"${String(value ?? '').replace(/"/g, '""')}"`
    const columns = [
      ['Date', item => item.date], ['Party', item => item.party], ['Source', item => sourceOf(item.source).label],
      ['Reference', item => item.reference], ['Amount', item => item.amount], ['Status', item => item.status],
    ]
    const lines = [columns.map(([label]) => esc(label)).join(',')]
    shown.forEach(item => lines.push(columns.map(([, value]) => esc(value(item))).join(',')))
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'mismatched-entries.csv'
    link.click()
    URL.revokeObjectURL(link.href)
  }

  return (
    <div className={`entry-list-wrap ${compact ? 'compact' : ''}`}>
      {search && (
        <div className="entry-toolbar">
          {showDateRange && <DateRangeButton singlePill calendarStrip datesValue={dateValues} onDatesChange={onDateValuesChange} loading={dateLoading} />}
          {query.trim() && <span className="entry-total search-count"><b>{shown.length.toLocaleString('en-IN')}</b> {shown.length === 1 ? 'result' : 'results'}</span>}
          <div className="entry-toolbar-actions tool-icons" role="group" aria-label="Search, print and export">
            <SearchToggle value={query} onChange={setQuery} placeholder="Search party, reference, amount…" label="Search entries" />
            {showDateRange && <ToolButton icon="print" label="Print" onClick={() => window.print()} />}
            {showDateRange && <ToolButton icon="download" label="Export (CSV)" onClick={exportCsv} />}
          </div>
        </div>
      )}

      {!shown.length && (!showColumnFilters || !items.length) ? (
        <div className="mismatch-clear">
          <span className="clear-icon">{loading ? '…' : '✓'}</span>
          <strong>{loading ? 'Checking…' : items.length ? 'Nothing matches the search' : emptyTitle || 'All clear'}</strong>
          {!loading && !items.length && emptyText && <span className="helper">{emptyText}</span>}
        </div>
      ) : (
        <div className={`entry-list ${showDateRange ? 'compare-entry-list' : ''} ${registerLayout ? 'register-entries' : ''}`} role="table" aria-label="Open entries">
          <div className="entry-row entry-head" role="row">
            {columns.map(({ key, label, className }) => (
              <div key={key} role="columnheader" className={className}>
                <div>{label}</div>
                {showColumnFilters && (
                  <input value={filters[key] || ''} aria-label={`Filter by ${label.toLowerCase()}`} placeholder="Filter…"
                    onChange={event => setFilters(current => ({ ...current, [key]: event.target.value }))} />
                )}
              </div>
            ))}
            <span role="columnheader" aria-label="Actions" />
          </div>
          {!shown.length && (
            <div className="mismatch-clear" role="row">
              <strong role="cell" aria-colspan={columns.length + 1}>No entries match the current filters.</strong>
            </div>
          )}
          {shown.slice(0, limit).map(item => {
            const src = sourceOf(item.source)
            const canEdit = !item.tally && can.edit && editTargetOf(item.row)
            return (
              <div key={item.key} role="row" tabIndex={0}
                className={`entry-row ${item.tone} ${item.reversed ? 'reversed' : ''} ${item.row?._pendingEdit ? 'pending' : ''}`}
                {...tipProps(`${src.label} · ${item.status}`, item.reason, item.tone)}>
                <span role="cell" className="e-date">
                  {has(item.date) ? niceDate(item.date) : '—'}
                  {showReportDate && item.reportDate && formatDay(item.reportDate, false) !== niceDate(item.date) && <small>report {formatDay(item.reportDate, false)}</small>}
                </span>
                <span role="cell" className="e-party">
                  <b>{item.party || '—'}</b>
                  <small><span className={`src-tag src-${item.source}`}>{src.short}</span><span className="e-party-details">{[item.code, item.document].filter(has).join(' · ')}</span></small>
                </span>
                <span role="cell" className="e-ref">
                  <span className={`ref-pill ${item.tone}`}><i /><span className="ref-value">{item.reference || 'no reference'}</span></span>
                  {!showDateRange && <small className={`e-status ${item.tone}`}>{item.status}</small>}
                  <PendingLine change={item.row?._pendingEdit} />
                </span>
                <span role="cell" className="num e-amount">{formatAmount(item.amount)}</span>
                {showDateRange && <span role="cell" className={`e-status-col ${item.tone}`}>{item.status}</span>}
                <span role="cell" className="e-actions">
                  {item.tally && <button type="button" className="icon-btn" aria-label={`Open ${item.party || 'voucher'} in Tally`} onClick={() => setView('tally')}>↗</button>}
                  {canEdit && (
                    <EntryEditButton label={`Correct ${item.party || 'entry'}`} onClick={() => setEditing(item.row)} />
                  )}
                  {!item.tally && item.row && canDeleteTarget(can, deleteTargetOf(item.row)) && (
                    <EntryDeleteButton label={`Delete ${item.party || 'entry'}`} disabled={deletingEntry} onClick={() => deleteEntry(deleteTargetOf(item.row), item.row)} />
                  )}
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
