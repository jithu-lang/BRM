import React, { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { DateCtx } from '../app/DateContext'
import { useOptionalReport } from '../app/ReportProvider'
import { formatDay } from '../lib/dates'

// Shown first when several report dates are viewed together.
const REPORT_DATE_COLUMN = {
  key: 'report_date', label: 'Report date', text: r => r.report_date || '',
  render: r => <div className="cell"><b>{r.report_date ? formatDay(r.report_date, false) : '—'}</b></div>,
}

// Every cell carries its column key as a class (col-bank-debit…), so a view can size columns.
const colClass = c => `col-${String(c.key).replace(/[^a-z0-9_-]/gi, '-')}`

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
  onVisibleRows,
  csvDate,
  tableClassName = '',
  rowClassName, // row => extra class for its <tr> (e.g. highlighted in the compare view)
  onRowClick, // row => void; clicks on buttons, links and inputs inside the row are ignored
}) {
  const reportDate = useContext(DateCtx)
  const report = useOptionalReport()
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
    const day = csvDate || (rangeDates ? `${rangeDates[0]}_to_${rangeDates[rangeDates.length - 1]}` : reportDate) || 'all'
    a.download = (csvName || 'export.csv').replace(/\.csv$/i, `_${day}.csv`)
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
        <table className={`bill-table ${tableClassName}`.trim()} style={minWidth ? { minWidth } : undefined}>
          <thead>
            <tr>
              {columns.map(c => (
                <th key={c.key} aria-label={c.ariaLabel} className={[colClass(c), c.center && 'center', c.num && 'num', c.noFilter && 'narrow', c.hideHeader && 'icon-only-header'].filter(Boolean).join(' ')} onClick={c.noFilter ? undefined : () => toggleSort(c.key)}>
                  {!c.hideHeader && <div className="th-label">{c.label}{!c.noFilter && <span className={`sort${sort.key === c.key ? ' active' : ''}`}>{sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : '▴▾'}</span>}</div>}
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
              <tr key={idx} className={[row?._pendingEdit && 'row-pending', rowClassName?.(row), onRowClick && 'row-clickable'].filter(Boolean).join(' ') || undefined}
                onClick={onRowClick ? e => { if (!e.target.closest('button, a, input, select, textarea')) onRowClick(row) } : undefined}>{columns.map(c => <td key={c.key} className={[colClass(c), c.center && 'center', c.num && 'num'].filter(Boolean).join(' ')}>{c.render ? c.render(row) : c.text(row)}</td>)}</tr>
            ))}
            {!visibleRows.length && <tr><td className="empty" colSpan={columns.length}>{emptyText || 'No rows match the current filters.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  )
}
