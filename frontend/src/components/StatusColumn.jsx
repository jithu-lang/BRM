import React from 'react'

// Match status shown as its own column, next to the edit / delete buttons.
// Matched (green) · Amount matched (amber: amount found, instrument / reject check failed) ·
// Unmatched (red) · Out of scope (grey, e.g. RE vouchers) · anything else as it comes.
const LABELS = { 'Not matched': 'Mismatch', Unmatched: 'Mismatch' }
const TONES = { Matched: 'ok', 'Amount matched': 'warn', 'Not matched': 'bad', Unmatched: 'bad', 'Out of scope': 'muted' }

export const statusLabel = status => (/^(unmatched|not matched)$/i.test(String(status || '')) ? 'Mismatch' : LABELS[status] || status || '')
export const statusTone = status => (/^(unmatched|not matched)$/i.test(String(status || '')) ? 'bad' : TONES[status] || 'muted')

export function StatusBadge({ status, reason }) {
  if (!status || status === '—') return <span className="none">—</span>
  return <span className={`badge status-badge ${statusTone(status)}`} title={reason || undefined}>{statusLabel(status)}</span>
}

// getStatus(row) -> status text; getReason(row) -> tooltip (optional).
export function statusColumn(getStatus, getReason = () => '') {
  return {
    key: 'match-status',
    label: 'Status',
    center: true,
    text: row => statusLabel(getStatus(row)),
    render: row => <StatusBadge status={getStatus(row)} reason={getReason(row)} />,
  }
}
