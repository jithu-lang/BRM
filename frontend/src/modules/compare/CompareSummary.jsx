import React from 'react'
import { formatAmount } from '../../lib/format'
import { tipProps } from '../../components/HoverTip'
import { useCompare } from './CompareContext'

const n = value => value.toLocaleString('en-IN')

// Strip above the two boxes: how much of the bank statement is linked, what is still open in the
// books, how many open entries have a same-amount bank row (likely pairs) and the amount gap.
// "Likely pairs" filters both boxes; a traced amount shows as a chip that clears it.
export default function CompareSummary() {
  const ctx = useCompare()
  if (!ctx) return null
  const { bank, bookItems, pairs, pairsOnly, setPairsOnly, trace, setTrace } = ctx
  const linkedPct = bank.total ? Math.round((bank.linked / bank.total) * 100) : 0
  const bookTotal = bookItems.reduce((sum, item) => sum + (Number(item.amount) || 0), 0)
  const gap = bank.openTotal - bookTotal

  return (
    <div className="compare-summary" role="group" aria-label="Comparison summary">
      <div className="cs-tile" {...tipProps('Bank statement', [`${n(bank.linked)} of ${n(bank.total)} rows linked to a collection`, `${n(bank.openCount)} rows not linked yet`])}>
        <span className="cs-ring" style={{ '--pct': linkedPct }} aria-hidden="true"><b>{linkedPct}%</b></span>
        <span className="cs-text">
          <small>Bank linked</small>
          <strong>{n(bank.linked)}<em> / {n(bank.total)}</em></strong>
          <span>{n(bank.openCount)} open · {formatAmount(bank.openTotal)}</span>
        </span>
      </div>

      <div className="cs-tile" {...tipProps('Books', ['Open entries of the books that did not match the bank statement'])}>
        <span className="cs-icon bad" aria-hidden="true">!</span>
        <span className="cs-text">
          <small>Open in books</small>
          <strong>{n(bookItems.length)}</strong>
          <span>{formatAmount(bookTotal)}</span>
        </span>
      </div>

      <button type="button" className={`cs-tile cs-pairs ${pairsOnly ? 'active' : ''}`} aria-pressed={pairsOnly}
        disabled={!pairs.items && !pairsOnly} onClick={() => setPairsOnly(v => !v)}
        {...tipProps('Likely pairs', [`${n(pairs.items)} open entries have an unlinked bank row of the same amount`, pairsOnly ? 'Click to show every row again' : 'Click to show only these, on both sides'])}>
        <span className="cs-icon pair" aria-hidden="true">⇄</span>
        <span className="cs-text">
          <small>Likely pairs</small>
          <strong>{n(pairs.items)}</strong>
          <span>{pairsOnly ? 'Showing pairs only · show all' : `${formatAmount(pairs.amount)} · show only`}</span>
        </span>
      </button>

      <div className="cs-tile" {...tipProps('Amount gap', ['Unlinked bank amount minus open book amount', gap > 0 ? 'More money in the bank than open in the books' : gap < 0 ? 'More open in the books than unlinked in the bank' : 'Both sides balance'])}>
        <span className={`cs-icon ${Math.abs(gap) < 0.005 ? 'ok' : 'warn'}`} aria-hidden="true">Δ</span>
        <span className="cs-text">
          <small>Amount gap</small>
          <strong className="cs-gap">{gap > 0 ? '+' : gap < 0 ? '−' : ''}{formatAmount(Math.abs(gap))}</strong>
          <span>bank − books</span>
        </span>
      </div>

      {trace && (
        <div className={`cs-trace from-${trace.from}`} role="status">
          <span className="cs-trace-dot" aria-hidden="true" />
          <span>Tracing <b>{formatAmount(trace.amount / 100)}</b> from {trace.from === 'bank' ? 'the bank' : 'the books'}{trace.label ? <em> · {trace.label}</em> : null}</span>
          <button type="button" onClick={() => setTrace(null)} aria-label="Stop tracing this amount">✕</button>
        </div>
      )}
    </div>
  )
}
