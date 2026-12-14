import { safeNumber } from './format'

// Row shaping for the cigarette (register) tables.
// Merge for "Both": a collection row that has a cigarette entry is shown once (the cigarette
// version, with its PY/BRT in the Bill column); everything else follows.
export function mergeBoth(plainRows, cigRows) {
  const linked = new Set(cigRows.map(r => r.id))
  return [...plainRows.filter(r => !linked.has(r.id)), ...cigRows]
}

// Cigarette register entries drawn in the same shape as collection rows, so every
// table keeps identical headers. Matched entries borrow outlet / salesman / bill from
// the collection file; the rest fall back to the register's own customer and amount.
export function buildCigRows(entries, rowById) {
  const out = []
  entries.forEach((e, i) => {
    const brt = { vr_no: e.vr_no, vr_date: e.vr_date }
    // Register entries are reconciled with the bank statement only (not with the collection file).
    const reason = e.bank_matched ? null : (e.bank_reason || 'Not matched in the bank statement')
    // Bill amount in the cigarette table is the register's Debit amount. When one entry covers
    // several bills each bill keeps its own amount, so totals are not counted twice.
    const debit = safeNumber(e.debit) > 0 ? e.debit : e.amount
    const cig = { entry: i, register_row_id: e.row_id, ins_no: e.ins_no, debit: e.debit ?? e.amount, bank_matched: Boolean(e.bank_matched), pending: Boolean(e.pending), collection_matched: Boolean(e.collection_matched), amount: e.amount, transaction_no: e.bank_transaction_no || null, matched_by: e.matched_rerun_all ? e.bank_matched_by : null }
    const day = e.report_date ? { report_date: e.report_date } : {}
    const found = (e.collection_row_ids || []).map(id => rowById.get(id)).filter(Boolean)
    if (found.length) {
      found.forEach(r => out.push({ ...r, ...day, ...(found.length === 1 ? { document_amount: debit } : {}), brt, _reason: reason, _cig: cig }))
    } else {
      out.push({
        id: `cig-${i}`, collection_number: null, customer_name: e.customer || e.ledger, customer_code: e.customer_code || null,
        salesman_name: null, salesman_code: null, doc_date: null, document_type: null, document_number: null,
        document_amount: debit, collected_amount: e.amount, collection_mode: e.instrument, collection_date: e.ref_date,
        cheque_no: e.ins_no, brt, bank_particulars: null, _reason: reason, _cig: cig, ...day,
      })
    }
  })
  return out
}
