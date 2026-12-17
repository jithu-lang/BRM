import React, { useState } from 'react'
import { formatAmount } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { scoreZone } from './scoring'

export function CandidateBadge({ score, best, amountFallback }) {
  const label = amountFallback ? 'Amount comparison' : best ? 'Best match' : 'Candidate'
  return (
    <span className={`review-candidate-badge ${scoreZone(score).tone}`} style={{ '--score': `${score}%` }}
      title={`${label} · ${score}%`} aria-label={`${label}, ${score} percent`}>
      <b>{score}</b>
    </span>
  )
}

function Gauge({ comparison }) {
  const { score, points, cap, raw, amount } = comparison
  const { tone, label } = scoreZone(score)
  const contributions = Object.entries(points).filter(([, value]) => value !== 0)
  const capReason = cap === 59 ? 'Reference unverified'
    : amount.level === 'side' ? `Expected a ${amount.expectedSide}, found a ${amount.side}` : 'Amount incompatible'
  return (
    <div className={`review-gauge ${tone}`}>
      <div className="review-gauge-heading">
        <span>Match score</span>
        <details className="review-score-details" onKeyDown={event => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return
          event.stopPropagation()
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }}>
          <summary>Why {score}%?</summary>
          <div className="review-score-popover">
            <ul>
              {contributions.length ? contributions.map(([field, value]) => <li key={field}>{field} {value > 0 ? '+' : '−'}{Math.abs(value)}</li>) : <li>0 points</li>}
            </ul>
            {cap < 100 && <p>{capReason} · capped at {cap}%</p>}
            {raw < 0 && <p>Minimum score 0%</p>}
            {raw > 100 && <p>Maximum score 100%</p>}
          </div>
        </details>
      </div>
      <div className="review-meter" aria-hidden="true">
        <span className="review-dial">
          <span className="review-needle" style={{ '--needle-angle': `${score * 1.8 - 180}deg` }} />
        </span>
        {[0, 25, 60, 85, 100].map(tick => <span key={tick} className="review-tick" data-tick={tick}>{tick}</span>)}
      </div>
      <div className="review-verdict" aria-live="polite"><strong>{score}%</strong><b>{label}</b></div>
      <div className="review-gauge-summary">
        <span>Date: {comparison.days === null ? 'Unknown' : comparison.days === 0 ? 'Exact' : `${comparison.days}d apart`}</span>
        <span>Name: {comparison.party >= 7 ? 'High' : comparison.party > 0 ? 'Partial' : 'Low'}</span>
      </div>
    </div>
  )
}

function Check({ tone, label }) {
  return (
    <span className={`review-check ${tone}`} title={label}>
      <span aria-hidden="true">{({ ok: '✓', warn: '△', bad: '✕' })[tone]}</span>
      <span className="review-check-text">{label}</span>
    </span>
  )
}

const dateText = iso => iso ? formatDay(iso, false) : '—'
const valueText = value => value == null || value === '' ? '—' : value

export function CandidateStrip({ candidates, candidateKey, onCandidate }) {
  const [expanded, setExpanded] = useState(false)
  if (!candidates.length) return null
  const label = candidates[0].amountFallback ? 'Nearest amounts' : 'Candidates'
  const displayed = expanded ? candidates : candidates.slice(0, 3)
  const remaining = candidates.length - 3
  return (
    <div className="match-candidate-strip" role="group" aria-label={label}>
      <span>{label} ({candidates.length})</span>
      {displayed.map(({ item, bank, amount, amountFallback, score }, index) => {
        const name = item.party || bank?.party || item.remarks || 'Bank line'
        const candidateAmount = item.amount ?? amount.bankAmount
        const difference = item.amount == null ? amount.diff : 0 - amount.diff
        const detail = amountFallback && candidateAmount !== null
          ? ` · ${formatAmount(candidateAmount)} (${difference > 0 ? '+' : ''}${formatAmount(difference)})`
          : ''
        return (
          <button key={item.key} type="button" className={`review-candidate ${scoreZone(score).tone}`}
            aria-pressed={candidateKey === item.key} aria-label={`Candidate ${index + 1}, ${name}${detail}, ${score} percent, ${scoreZone(score).label}`}
            title={name + detail} onClick={() => onCandidate(index)}>
            <span className="review-candidate-name">{index + 1}. {name}</span>
            {detail && <span className="review-candidate-amount">{detail}</span>}
            <b className="review-candidate-score">{score}%</b>
          </button>
        )
      })}
      {remaining > 0 && (
        <button type="button" className="review-candidate" aria-expanded={expanded}
          aria-label={expanded ? 'Show fewer candidates' : `Show ${remaining} more candidates`} onClick={() => setExpanded(value => !value)}>
          {expanded ? 'Show less' : `+${remaining} more`}
        </button>
      )}
    </div>
  )
}

export default function MatchReview({ book, line, comparison: c, editing, draft, onDraft }) {
  const amountDifference = c.amount.diff
  const differenceLabel = amountDifference ? `Δ ${formatAmount(Math.abs(amountDifference))}` : 'Different amount'
  const amountStatuses = {
    same: ['ok', 'Exact amount'],
    close: ['warn', differenceLabel],
    side: ['bad', amountDifference ? `Wrong side · Δ ${formatAmount(Math.abs(amountDifference))}` : 'Wrong bank side'],
    different: ['bad', differenceLabel],
    missing: ['warn', 'Enter an amount'],
  }
  const referenceStatuses = {
    full: ['ok', 'Full UPI ID matches'],
    cheque: ['ok', 'Cheque number matches'],
    exact: ['ok', 'Reference matches'],
    last4: ['ok', 'Last four digits match'],
    different: ['bad', 'References differ'],
    missing: ['warn', 'Reference unavailable'],
    'date-only': ['warn', 'Date-only reference'],
  }
  const referenceBank = c.entry.cheque ? c.bank.cheque : c.bank.id ? `${c.bank.mode} ${c.bank.id}` : c.bank.cheque
  const dateStatus = c.days === null ? ['warn', 'Date unavailable']
    : c.days === 0 ? ['ok', 'Same date']
      : [c.days <= 7 ? 'warn' : 'bad', `${c.days} ${c.days === 1 ? 'day' : 'days'} apart`]
  return (
    <>
      <Gauge comparison={c} />
      <div className="review-table-frame">
        <table className="review-table" aria-label="Match comparison">
          <thead><tr><th scope="col">Field</th><th scope="col">Entry (from records)</th><th scope="col">Bank line</th><th scope="col">Comparison status</th></tr></thead>
          <tbody>
            <tr>
              <th scope="row">Amount</th>
              <td>{editing ? <input aria-label="Entry amount" type="number" min="0.01" step="0.01" value={draft.amount}
                title={`Expected ${c.amount.expectedSide}`} onChange={e => onDraft('amount', e.target.value)} />
                : <span title={`Expected ${c.amount.expectedSide}`}>{formatAmount(book.amount)}</span>}</td>
              <td>
                <span title={c.amount.side ? `Bank ${c.amount.side}` : undefined}>{c.amount.bankAmount === null ? '—' : formatAmount(c.amount.bankAmount)}</span>
              </td>
              <td><Check tone={amountStatuses[c.amount.level][0]} label={amountStatuses[c.amount.level][1]} /></td>
            </tr>
            <tr>
              <th scope="row">Date</th><td>{dateText(c.entryDate)}</td>
              <td>
                <span>{dateText(c.bankDate)}</span>
              </td>
              <td><Check tone={dateStatus[0]} label={dateStatus[1]} /></td>
            </tr>
            <tr>
              <th scope="row">Reference</th>
              <td>{editing ? <input className="review-ref" aria-label="Entry reference" maxLength={255} value={draft.reference} onChange={e => onDraft('reference', e.target.value)} /> : <code className="review-truncate" title={book.reference}>{valueText(book.reference)}</code>}</td>
              <td>
                <code className="review-truncate" title={referenceBank}>{valueText(referenceBank)}</code>
              </td>
              <td><Check tone={referenceStatuses[c.reference.level][0]} label={referenceStatuses[c.reference.level][1]} /></td>
            </tr>
            <tr>
              <th scope="row">Party</th><td><span className="review-truncate" title={book.party}>{valueText(book.party)}</span></td>
              <td>
                <span className="review-truncate" title={c.bank.party || line.remarks}>{valueText(c.bank.party || line.remarks)}</span>
              </td>
              <td><Check tone={c.party >= 7 ? 'ok' : 'warn'} label={c.party >= 7 ? 'Name agrees' : c.party > 0 ? 'Partial name match' : 'Name differs'} /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  )
}
