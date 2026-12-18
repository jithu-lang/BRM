import React, { useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { DateCtx } from '../app/DateContext'
import { useOptionalReport } from '../app/ReportProvider'
import { formatDay } from '../lib/dates'
import Icon from './Icons'
import { useProgressive } from '../lib/progressive'

// Shown first when several report dates are viewed together.
const REPORT_DATE_COLUMN = {
  key: 'report_date', label: 'Report date', text: r => r.report_date || '',
  render: r => <div className="cell"><b>{r.report_date ? formatDay(r.report_date, false) : '—'}</b></div>,
}

// Searchable / filterable / sortable table with CSV export, used by every module.
export default function DataTable({
  columns: baseColumns,
  rows: baseRows,
  csvName,
  csvColumns: baseCsvColumns,
  emptyText,
  minWidth,
  placeholder,
  actions,
  toolbarLeading,
  comparisonToolbar = false,
  countLabel,
  showColumnFilters = true,
  onVisibleRows,
  csvDate,
  tableClassName = '',
}) {
  const reportDate = useContext(DateCtx)
  const report = useOptionalReport()
  const comparisonActive = Boolean(report?.compareKey)
  const rangeDates = report?.rangeActive ? report.rangeDates : null
  const decorate = report?.decorateRow
  // Several dates: lead with the report date (table and CSV) when the rows carry one.
  const datedRows = Boolean(rangeDates) && baseRows.some(r => r?.report_date)
  const columns = useMemo(() => (datedRows && !baseColumns.some(c => c.key === 'report_date') ? [REPORT_DATE_COLUMN, ...baseColumns] : baseColumns), [datedRows, baseColumns])
  const csvColumns = datedRows && baseCsvColumns && !baseCsvColumns.some(([label]) => /report date/i.test(label))
    ? [['Report Date', r => r.report_date], ...baseCsvColumns] : baseCsvColumns
  // Staged (unsaved) edits are shown on their rows.
  const rows = useMemo(() => (decorate ? baseRows.map(decorate) : baseRows), [baseRows, decorate])
  const reportVisible = useRef(onVisibleRows)
  reportVisible.current = onVisibleRows
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState({})
  const [sort, setSort] = useState({ key: null, dir: 'asc' })

  // Typing stays instant: the filtering follows a moment later (deferred), and each row's
  // searchable text is built once per data change instead of on every keystroke.
  const query = useDeferredValue(search)
  const columnFilters = useDeferredValue(filters)
  const searching = Boolean(query.trim()) || Object.values(columnFilters).some(Boolean)
  const texts = useMemo(() => (searching ? rows.map(row => columns.map(c => String(c.text(row) ?? '').toLowerCase())) : null), [rows, columns, searching])
  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const active = columns.map((c, i) => [i, (columnFilters[c.key] || '').toLowerCase()]).filter(([, f]) => f)
    let out = !texts ? rows : rows.filter((row, r) => {
      const cells = texts[r]
      if (q && !cells.some(t => t.includes(q))) return false
      return active.every(([i, f]) => cells[i].includes(f))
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
  }, [rows, columns, query, columnFilters, texts, sort])
  const page = useProgressive(visibleRows)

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
    const day = csvDate || (rangeDates ? `${rangeDates[0]}_to_${rangeDates[rangeDates.length - 1]}` : reportDate) || 'all'
    a.download = (csvName || 'export.csv').replace(/\.csv$/i, `_${day}.csv`)
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <>
      <div className={`register-toolbar ${comparisonToolbar ? 'comparison-toolbar' : ''} ${comparisonActive ? 'comparison-active-toolbar' : ''}`}>
        {toolbarLeading}
        {comparisonToolbar ? (
          <label className="register-search-combo">
            <Icon name="search" size={16} />
            <input className="register-search" placeholder={placeholder || 'Search…'} value={search} onChange={e => setSearch(e.target.value)} />
          </label>
        ) : (
          <input className="register-search" placeholder={placeholder || 'Search…'} value={search} onChange={e => setSearch(e.target.value)} />
        )}
        {(!comparisonActive || searching) && <span className="row-count" aria-live="polite">{countLabel ? countLabel(visibleRows, rows) : `Showing ${visibleRows.length.toLocaleString('en-IN')} of ${rows.length.toLocaleString('en-IN')}`}</span>}
        {actions}
        {comparisonActive ? (
          <>
            <button type="button" className="outline comparison-icon-action" title="Print" aria-label="Print entries" onClick={() => window.print()}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8V3h10v5M7 17H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M7 14h10v7H7z"/><path d="M18 11h.01"/></svg>
            </button>
            <button type="button" className="outline blue comparison-icon-action" title="Export CSV" aria-label="Export entries as CSV" onClick={exportCsv}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 17v4h14v-4"/></svg>
            </button>
          </>
        ) : (
          <>
            <button className="outline" onClick={() => window.print()}>Print</button>
            <button className="outline blue" onClick={exportCsv}>Export (CSV)</button>
          </>
        )}
      </div>
      <div className="table-wrap">
        <table className={`bill-table ${tableClassName}`.trim()} style={minWidth ? { minWidth } : undefined}>
          <thead>
            <tr>
              {columns.map(c => (
                <th key={c.key} aria-label={c.ariaLabel} className={[c.center && 'center', c.noFilter && 'narrow', c.hideHeader && 'icon-only-header'].filter(Boolean).join(' ') || undefined} onClick={c.noFilter ? undefined : () => toggleSort(c.key)}>
                  {!c.hideHeader && <div className="th-label">{c.label}{!c.noFilter && <span className={`sort${sort.key === c.key ? ' active' : ''}`}>{sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : '▴▾'}</span>}</div>}
                  {!c.noFilter && showColumnFilters && <input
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
            {page.shown.map((row, idx) => (
              <tr key={idx} className={[row?._pendingEdit && 'row-pending', rowTone(row) && `row-${rowTone(row)}`].filter(Boolean).join(' ') || undefined}>{columns.map(c => <td key={c.key} className={c.center ? 'center' : undefined}>{c.render ? c.render(row) : c.text(row)}</td>)}</tr>
            ))}
            {page.hidden > 0 && (
              <tr className="more-row" ref={page.sentinel}><td colSpan={columns.length}>
                Showing {(visibleRows.length - page.hidden).toLocaleString('en-IN')} of {visibleRows.length.toLocaleString('en-IN')} rows · scroll for more
                <button type="button" className="link-btn" onClick={page.showAll}>Show all</button>
              </td></tr>
            )}
            {!visibleRows.length && <tr><td className="empty" colSpan={columns.length}>{emptyText || 'No rows match the current filters.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  )
}

// Row colour by match status, the same in every module: green = matched, red = mismatch, none when
// it does not apply (pending, out of scope, tables without a status).
const MISMATCH = new Set(['Not matched', 'Amount matched', 'Unmatched', 'Mismatch'])
export function rowTone(row) {
  if (!row || typeof row !== 'object') return ''
  if (row.bookKey && row.tone) return row.tone === 'ok' ? 'ok' : row.tone === 'bad' || row.tone === 'warn' ? 'bad' : '' // Books › All
  if (row._cig) return row._cig.pending ? '' : row._cig.bank_matched ? 'ok' : 'bad' // receipt register entry
  const bp = row.bank_particulars
  if (bp && typeof bp === 'object') return bp.matched === true ? 'ok' : bp.matched === false ? 'bad' : ''
  if ('bank_matched' in row) return row.pending ? '' : row.bank_matched ? 'ok' : 'bad'
  const status = row.match?.status ?? row.match_status
  if (status === 'Matched') return 'ok'
  return MISMATCH.has(status) ? 'bad' : ''
}
