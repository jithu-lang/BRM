import React from 'react'
import { CollectionNumberCell, InstrumentCell, billCell, billText, cigBillCell, cigBillText, matchState, outletCell, outletText } from './cells'
import { brtsOf, display, formatAmount, formatPlain, has, safeNumber } from '../lib/format'
import { formatDay } from '../lib/dates'

// Column sets of the collection / carry forward tables (`text` feeds search, filter, sort).
// outlet | salesman | bill | amount | collected | Instrument/cheque (with match dot)
// `text` feeds search / filter / sort, `render` draws the cell.
export const COLUMNS = [
  { key: 'outlet', label: 'Outlet', text: outletText, render: outletCell },
  { key: 'bill', label: 'Bill', text: billText, render: billCell },
  {
    key: 'amount', label: 'Bill amount', numeric: true, value: r => safeNumber(r.document_amount),
    text: r => [r.payment_mode, r.document_amount].filter(has).join(' '),
    render: r => (has(r.document_amount) ? <span className="amt">{formatAmount(r.document_amount)}</span> : <span className="none">—</span>),
  },
  {
    key: 'collected', label: 'Collected', numeric: true, value: r => safeNumber(r.collected_amount),
    text: r => [r.collection_mode, r.collection_date, r.collected_amount].filter(has).join(' '),
    render: r => (
      <div className="cell">
        <span className="sub">{display(r.collection_mode)}</span>
        <span className="sub">{display(r.collection_date)}</span>
        <span className="money">{formatPlain(r.collected_amount)}</span>
      </div>
    ),
  },
  {
    key: 'collection_number', label: 'Collection number',
    text: r => [r.collection_number, ...(r._cig ? brtsOf(r).flatMap(b => [b.vr_date, b.vr_no]) : [])].filter(has).join(' '),
    render: r => <CollectionNumberCell r={r} />,
  },
  {
    key: 'instrument', label: 'Instrument/cheque',
    text: r => (r._cig
      ? [r.cheque_no, r._cig.transaction_no]
      : [r.cheque_no, r.bank_particulars?.instrument_number, r.bank_particulars?.reference, r.bank_particulars?.matched_by]).filter(has).concat(matchState(r).label, matchState(r).reason || []).join(' '),
    render: r => <InstrumentCell r={r} />,
  },
]

// "With cigarette" tables: no Collection number column; PY / BRT entries sit in the Bill column.
export const CIG_COLUMNS = COLUMNS
  .filter(c => c.key !== 'collection_number')
  .map(c => (c.key === 'bill' ? { ...c, center: true, text: cigBillText, render: cigBillCell } : c))

export const SALESMAN_COLUMN = {
  key: 'salesman', label: 'Salesman',
  text: r => [r.salesman_name, r.salesman_code, r.salesman_type].filter(has).join(' '),
  render: r => (
    <div className="cell">
      <b>{display(r.salesman_name)}</b>
      <span className="sub">{display(r.salesman_code)}{has(r.salesman_type) ? ` · ${r.salesman_type}` : ''}</span>
    </div>
  ),
}
// Keep the cigarette table unchanged; restore salesman only in the regular collection table.
export const COLLECTION_COLUMNS_WITH_SALESMAN = [COLUMNS[0], SALESMAN_COLUMN, ...COLUMNS.slice(1)]

const exportedMatchStatus = r => {
  if (r._cig) return r._cig.pending ? 'Pending' : r._cig.bank_matched ? 'Matched' : 'Mismatch'
  const status = r._reason ? 'Mismatch' : r.bank_particulars?.status
  return /^(unmatched|not matched)$/i.test(String(status || '')) ? 'Mismatch' : status
}

export const CSV_COLUMNS = [
  ['Customer Name', r => r.customer_name], ['Customer Code', r => r.customer_code],
  ['Doc Date', r => r.doc_date], ['Doc Type', r => r.document_type], ['Doc Number', r => r.document_number],
  ['Payment Mode', r => r.payment_mode], ['Doc Amount', r => r.document_amount],
  ['Collection Mode', r => r.collection_mode], ['Collection Date', r => r.collection_date], ['Collected Amount', r => r.collected_amount],
  ['PY No', r => r.collection_number], ['BRT No', r => r._cig ? brtsOf(r).map(b => b.vr_no).join(', ') : null],
  ['BRT Date', r => r._cig ? brtsOf(r).map(b => b.vr_date).join(', ') : null],
  ['Instrument/Cheque', r => r._cig ? (r._cig.bank_matched ? r._cig.transaction_no : null) : r.bank_particulars?.matched ? (r.bank_particulars?.instrument_number || r.bank_particulars?.reference) : null],
  ['Match Status', exportedMatchStatus],
  ['Mismatch Reason', r => r._reason || r.bank_particulars?.reason], ['Matched By', r => r.bank_particulars?.matched_by], ['Cheque No (food collection file)', r => r.cheque_no],
]


export const CSV_COLUMNS_WITH_SALESMAN = [
  ['Customer Name', r => r.customer_name], ['Customer Code', r => r.customer_code],
  ['Salesman Name', r => r.salesman_name], ['Salesman Code', r => r.salesman_code], ['Salesman Type', r => r.salesman_type],
  ...CSV_COLUMNS.slice(2),
]

// ---- Carry forward (unmatched entries): uses the base columns (no salesman insertion) ----
export const CARRY_COLUMNS = COLUMNS

// ---- All carry forward (every report date): the report date leads every row ----
export const REPORT_DATE_COLUMN = {
  key: 'report_date', label: 'Report date', text: r => r.report_date || '',
  render: r => <div className="cell"><b>{has(r.report_date) ? formatDay(r.report_date, false) : '—'}</b></div>,
}
export const ALL_CSV_COLUMNS = [['Report Date', r => r.report_date], ...CSV_COLUMNS]
