import React from 'react'
import { brtsOf, display, has } from '../lib/format'
import { PendingLine } from './PendingLine'

// Table cell renderers shared by the collection, carry forward and other tables.
export const outletText = r => [r.customer_name, r.customer_code].filter(has).join(' ')
export const billText = r => [r.doc_date, r.document_type, r.document_number].filter(has).join(' ')
export const salesmanText = r => [r.salesman_name, r.salesman_code].filter(has).join(' ')
export const outletCell = r => (
  <div className="cell"><b>{display(r.customer_name)}</b>{has(r.customer_code) && <span className="sub">{r.customer_code}</span>}</div>
)
export const billCell = r => (
  <div className="cell">
    <span className="sub">{display(r.doc_date)}</span>
    <span className="sub">{display(r.document_type)}</span>
    <b>{display(r.document_number)}</b>
  </div>
)
export const salesmanCell = r => (
  <div className="cell"><b>{display(r.salesman_name)}</b><span className="sub">{display(r.salesman_code)}</span></div>
)

// Cigarette tables: BRT date on its own line above the BRT number.
export function BrtBlock({ b }) {
  return (
    <>
      {has(b?.vr_date) && <span className="sub">{b.vr_date}</span>}
      {has(b?.vr_no) && <span className="brt">{b.vr_no}</span>}
    </>
  )
}

export function CollectionNumberCell({ r }) {
  return (
    <div className="cell">
      <b>{display(r.collection_number)}</b>
      {r._cig && brtsOf(r).map((b, i) => <BrtBlock key={`${b.vr_no || 'brt'}-${i}`} b={b} />)}
    </div>
  )
}

// Bill column of the cigarette tables: the bill plus its related entries
// (collection / PY number, then BRT date above the BRT number).
export const cigBillText = r => [billText(r), r.collection_number, ...brtsOf(r).flatMap(b => [b.vr_date, b.vr_no])].filter(has).join(' ')
export const cigBillCell = r => (
  <div className="cell center">
    {has(r.doc_date) && <span className="sub">{r.doc_date}</span>}
    {has(r.document_type) && <span className="sub">{r.document_type}</span>}
    {has(r.document_number) && <b>{r.document_number}</b>}
    {has(r.collection_number) && <span className="sub">{r.collection_number}</span>}
    {brtsOf(r).map((b, i) => <BrtBlock key={`${b.vr_no || 'brt'}-${i}`} b={b} />)}
  </div>
)


// Match state of a collection row: { label, tone: ok | bad | muted, reason }.
export function matchState(r) {
  const bp = r.bank_particulars
  if (r._cig) {
    if (r._cig.pending) return { label: 'Pending', tone: 'muted', reason: r._reason }
    return { label: r._cig.bank_matched ? 'Matched' : 'Unmatched', tone: r._cig.bank_matched ? 'ok' : 'bad', reason: r._reason }
  }
  if (r._reason) return { label: 'Unmatched', tone: 'bad', reason: r._reason }
  const label = bp?.status || (bp?.matched ? 'Matched' : 'Unmatched')
  const low = String(label).toLowerCase()
  return { label, tone: low === 'matched' ? 'ok' : low.includes('unmatched') ? 'bad' : 'muted', reason: bp?.reason }
}

// Match status shown on the reference numbers themselves: the numbers sit in a box with a glowing
// background and border — green matched, red unmatched, amber partly matched, grey pending.
// (Replaces the green / red dot.) The status is also read out for screen readers.
export function RefGlow({ tone = 'muted', label, reason, children, className = '' }) {
  const title = reason ? `${label} — ${reason}` : label
  return (
    <span className={`ref-glow ${tone} ${className}`.trim()} title={title}>
      {children}
      <span className="sr-only">{` (${title})`}</span>
    </span>
  )
}

// Kept for any page that still asks for the old dot: it now draws the glow box around its children.
export function StatusDot({ tone, label, reason, children }) {
  return <RefGlow tone={tone} label={label} reason={reason}>{children ?? label}</RefGlow>
}

// Instrument/cheque: the collection cheque reference, then the matched bank transaction / challan
// ref in bold. Both numbers glow in the colour of the match status; an unsaved change shows below.
export function InstrumentCell({ r }) {
  const cheque = has(r.cheque_no) ? <span className="ref-num">{r.cheque_no}</span> : null
  const bp = r.bank_particulars
  let main = null
  let how = null
  if (r._cig) {
    if (r._cig.bank_matched && has(r._cig.transaction_no)) main = <b className="wrap">{r._cig.transaction_no}</b>
    if (r._cig.bank_matched && has(r._cig.matched_by)) how = <span className="tiny">{r._cig.matched_by}</span>
    else if (!r._cig.bank_matched && r._reason) how = <span className={r._cig.pending ? 'tiny' : 'tiny bad-text'}>{r._reason}</span>
  } else if (bp?.source && bp.matched) {
    if (bp.source === 'bank_statement' && has(bp.instrument_number)) main = <b>{display(bp.instrument_number)}</b>
    else if (bp.source === 'challan') main = <b>{display(bp.reference)}</b>
    if (main && bp.matched_by) how = <span className="tiny">{bp.matched_by}</span>
  }
  const state = matchState(r)
  return (
    <div className="cell">
      <RefGlow {...state}>{cheque}{main || (!cheque && <span className="none">—</span>)}</RefGlow>
      {how}
      <PendingLine change={r._pendingEdit} />
    </div>
  )
}
