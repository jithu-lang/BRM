import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { CandidateBadge } from './MatchReview'
import { tipProps } from '../../components/HoverTip'
import { useProgressive } from '../../lib/progressive'

// One table of the review desk. Same on both sides: equal spacing, solid sticky header, click a
// header to sort, drag a header edge to resize (double-click resets), click a row to select it.
// marks: { [rowKey]: { selected?, score?, best?, pair? } } — painted on the rows; dim: fade the rest.
// paired: fixed row height so row n on the left lines up with row n on the right (matched view).
// column: { key, label, pct, min, num, sort(row), text(row), render(row) }
const MIN_WIDTH = 60
const loadWidths = id => { try { return JSON.parse(window.localStorage.getItem(`brm-desk-cols-${id}`) || '{}') || {} } catch { return {} } }
const saveWidths = (id, w) => { try { window.localStorage.setItem(`brm-desk-cols-${id}`, JSON.stringify(w)) } catch { /* private mode */ } }

export function sortRows(rows, columns, sort) {
  if (!sort.key) return rows
  const col = columns.find(c => c.key === sort.key)
  if (!col) return rows
  const value = col.sort || col.text
  return [...rows].sort((a, b) => {
    const x = value(a)
    const y = value(b)
    const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true })
    return sort.dir === 'asc' ? cmp : -cmp
  })
}

export function exportCsv(columns, rows, fileName) {
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`
  const cols = columns.filter(c => c.text && c.label)
  const lines = [cols.map(c => esc(c.label)).join(','), ...rows.map(r => cols.map(c => esc(c.text(r))).join(','))]
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' }))
  a.download = fileName
  a.click()
  URL.revokeObjectURL(a.href)
}

export function printTable(title, columns, rows) {
  const cols = columns.filter(c => c.text && c.label)
  const esc = v => String(v ?? '').replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font:12px system-ui,sans-serif;margin:24px;color:#111} h1{font-size:16px;margin:0 0 12px}
    table{border-collapse:collapse;width:100%} th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}
    th{background:#f3f5f1} .num{text-align:right}</style></head><body><h1>${esc(title)}</h1><table><thead><tr>
    ${cols.map(c => `<th class="${c.num ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(r => `<tr>${cols.map(c => `<td class="${c.num ? 'num' : ''}">${esc(c.text(r))}</td>`).join('')}</tr>`).join('')}
    </tbody></table></body></html>`
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  document.body.appendChild(frame)
  frame.contentDocument.open(); frame.contentDocument.write(html); frame.contentDocument.close()
  frame.contentWindow.focus(); frame.contentWindow.print()
  window.setTimeout(() => frame.remove(), 1500)
}

const DeskTable = forwardRef(function DeskTable({
  id, columns, rows, sort, onSort, rowKey, rowTip, rowTone, marks = {}, dim = false, paired = false,
  onRowClick, focusKey, focusRequest, onScroll, emptyText, loading,
  canDragRow, onRowDragStart, onRowDragOver, onRowDrop, onRowDragEnd, isDropTarget,
}, ref) {
  const [widths, setWidths] = useState(() => loadWidths(id))
  const wrap = useRef(null)
  useImperativeHandle(ref, () => wrap.current)
  // Rows are drawn in pages (the focused row is always drawn so it can be scrolled to).
  const focusIndex = focusKey ? rows.findIndex(r => rowKey(r) === focusKey) : -1
  const page = useProgressive(rows, 120, focusIndex)

  // Scroll the comparison pane without shifting the page or the other table.
  useEffect(() => {
    const pane = wrap.current
    if (!focusKey || !pane) return
    const row = pane.querySelector(`[data-row="${window.CSS.escape(focusKey)}"]`)
    if (!row) return
    const header = pane.querySelector('thead')?.getBoundingClientRect().height || 0
    const rowRect = row.getBoundingClientRect()
    const paneRect = pane.getBoundingClientRect()
    if (rowRect.top >= paneRect.top + header && rowRect.bottom <= paneRect.top + pane.clientHeight) return
    const visibleHeight = Math.max(0, pane.clientHeight - header)
    const offset = header + Math.max(0, (visibleHeight - rowRect.height) / 2)
    const top = pane.scrollTop + rowRect.top - paneRect.top - offset
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    pane.scrollTo({ top, behavior: paired || reducedMotion ? 'instant' : 'smooth' })
  }, [focusKey, focusRequest, paired])

  const colStyle = c => (widths[c.key] ? { width: widths[c.key] } : c.pct ? { width: `${c.pct}%` } : undefined)
  const minTotal = columns.reduce((t, c) => t + (widths[c.key] || c.min || MIN_WIDTH), 0)

  function startResize(e, col) {
    e.preventDefault(); e.stopPropagation()
    const startX = e.clientX
    const startW = e.currentTarget.parentElement.getBoundingClientRect().width
    const move = ev => setWidths(prev => ({ ...prev, [col.key]: Math.max(col.min || MIN_WIDTH, Math.round(startW + ev.clientX - startX)) }))
    const up = () => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up)
      document.body.classList.remove('col-resizing')
      setWidths(prev => { saveWidths(id, prev); return prev })
    }
    document.body.classList.add('col-resizing')
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up)
  }
  const resetWidth = col => setWidths(prev => { const next = { ...prev }; delete next[col.key]; saveWidths(id, next); return next })

  return (
    <div className={`desk-table-wrap ${dim ? 'has-focus' : ''}`} ref={wrap} onScroll={onScroll}>
      <table className={`desk-table ${paired ? 'paired' : ''}`} style={{ minWidth: minTotal }}>
        <colgroup>{columns.map(c => <col key={c.key} style={colStyle(c)} />)}</colgroup>
        <thead>
          <tr>
            {columns.map(c => (
              <th key={c.key} className={c.num ? 'num' : undefined}>
                {c.label ? (
                  <button type="button" className={`th-sort ${sort.key === c.key ? 'active' : ''}`} onClick={() => onSort(c.key)}>
                    {c.label}<i aria-hidden="true">{sort.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</i>
                  </button>
                ) : <span className="sr-only">{c.srLabel || 'Actions'}</span>}
                {c.label && <span className="col-grip" role="separator" aria-label={`Resize ${c.label}`} title="Drag to resize · double-click to reset"
                  onPointerDown={e => startResize(e, c)} onDoubleClick={() => resetWidth(c)} />}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {page.shown.map(r => {
            const k = rowKey(r)
            const m = marks[k] || {}
            const cls = [`tone-${rowTone?.(r) || 'muted'}`, m.selected && 'is-selected', m.best && 'is-best', m.score != null && 'is-candidate', m.activeCandidate && 'is-active-candidate', dim && !m.selected && m.score == null && 'is-dim', isDropTarget?.(r) && 'is-drop-target'].filter(Boolean).join(' ')
            return (
              <tr key={k} data-row={k} className={cls} tabIndex={0} aria-selected={Boolean(m.selected || m.activeCandidate)}
                draggable={Boolean(canDragRow?.(r))}
                onDragStart={e => onRowDragStart?.(e, r)} onDragOver={e => onRowDragOver?.(e, r)}
                onDrop={e => onRowDrop?.(e, r)} onDragEnd={e => onRowDragEnd?.(e, r)}
                onClick={() => onRowClick?.(r)} onKeyDown={e => { if (e.key === ' ' && e.target === e.currentTarget) { e.preventDefault(); onRowClick?.(r) } }}
                {...(rowTip ? tipProps(...rowTip(r)) : {})}>
                {columns.map((c, i) => (
                  <td key={c.key} className={c.num ? 'num' : undefined}>
                    {i === 0 && m.score != null ? (
                      <span className="desk-scored-date">
                        <CandidateBadge score={m.score} best={m.best} amountFallback={m.amountFallback} />
                        <span>{c.render ? c.render(r) : c.text(r)}</span>
                      </span>
                    ) : i === 0 && m.pair ? (
                      <span className="row-mark"><span className="pair-no">{m.pair}</span><span>{c.render ? c.render(r) : c.text(r)}</span></span>
                    ) : (c.render ? c.render(r) : c.text(r))}
                  </td>
                ))}
              </tr>
            )
          })}
          {page.hidden > 0 && (
            <tr className="desk-more" ref={page.sentinel}><td colSpan={columns.length}>
              {page.hidden.toLocaleString('en-IN')} more · scroll <button type="button" className="link-btn" onClick={e => { e.stopPropagation(); page.showAll() }}>Show all</button>
            </td></tr>
          )}
          {!rows.length && <tr className="desk-empty"><td colSpan={columns.length}>{loading ? 'Loading…' : emptyText}</td></tr>}
        </tbody>
      </table>
    </div>
  )
})

export default DeskTable
