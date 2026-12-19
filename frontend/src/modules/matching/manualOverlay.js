// Matches made by hand on the Compare page (and the corrected entries of "Create new entry") shown in
// every other module: a row that was matched there reads Matched (green) everywhere, and a
// corrected entry shows its corrected party / reference / amount.
import { has } from '../../lib/format'

const STATEMENT_ROLES = { tmb_bank_statement: 'tmb', hdfc_bank_statement: 'hdfc', bank_statement: 'bank_statement' }

// The key a row has in the manual matches: { book } for an entry, { bank } for a bank line.
export function manualKeyOf(row) {
  if (!row || typeof row !== 'object') return null
  if (row.bookKey) return { book: row.bookKey } // Books › All entries
  if (row._bookKey) return { book: row._bookKey } // Tally page rows
  if (row._cig) return row._cig.register_row_id != null ? { book: `receipt:${row._cig.register_row_id}` } : null
  if (row.source_role === 'tmb_receipt' || row.source_role === 'hdfc_receipt') return { book: `${row.source_role.split('_')[0]}:${row.row_id ?? row.id}` }
  if (STATEMENT_ROLES[row.source_role] && STATEMENT_ROLES[row.source_role] !== 'bank_statement') return { bank: `${STATEMENT_ROLES[row.source_role]}:${row.row_id ?? row.id}` }
  if (row.bank_row_id != null && row.values) return { bank: `${row.bank_role ? STATEMENT_ROLES[row.bank_role] || 'bank_statement' : 'bank_statement'}:${row.bank_row_id}` }
  if (row.id != null && ('collected_amount' in row || 'customer_name' in row) && 'bank_particulars' in row) return { book: `collection:${row.id}` }
  return null
}

const setValue = (values, names, value) => {
  if (!has(value)) return values
  const key = Object.keys(values || {}).find(k => names.some(n => k.toLowerCase().replace(/\s+/g, '') === n))
  return key ? { ...values, [key]: value } : values
}

// The row as the other modules should show it, given its manual match m.
export function withManualMatch(row, m) {
  const note = `Matched on the Compare page · ${m.match_uid}${m.note ? ` · ${m.note}` : ''}`
  const j = m.kind === 'journal' && m.journal ? m.journal : null
  const out = { ...row, _manual: m }
  if (row.bookKey) return { ...out, status: j ? 'Matched · corrected' : 'Matched · manual', tone: 'ok', ...(j ? { party: j.party ?? row.party, reference: j.ref ?? row.reference, amount: j.amount ?? row.amount } : {}) }
  if (row._cig) {
    return {
      ...out, _reason: null,
      _cig: { ...row._cig, bank_matched: true, pending: false, matched_by: 'Compare (by hand)', ...(j && has(j.ref) ? { ins_no: j.ref } : {}), ...(j && has(j.amount) ? { debit: j.amount } : {}) },
      ...(j ? { customer_name: j.party ?? row.customer_name, cheque_no: j.ref ?? row.cheque_no } : {}),
    }
  }
  if (row.source_role === 'tmb_receipt' || row.source_role === 'hdfc_receipt') {
    let values = row.values || {}
    if (j) {
      values = setValue(values, ['particulars'], j.party)
      values = setValue(values, ['instrumentnumber'], j.ref)
      values = setValue(values, [Number(row.values?.Debit) ? 'debit' : 'credit'], j.amount)
    }
    return { ...out, values, match: { ...(row.match || {}), status: 'Matched', rule: 'Manual', reason: note } }
  }
  if (row._bookKey) {
    return { ...out, ...(j ? { particulars: j.party ?? row.particulars, cheque_number: j.ref ?? row.cheque_number, amount: j.amount ?? row.amount } : {}), match: { ...(row.match || {}), status: 'Matched', reason: note } }
  }
  if ('bank_particulars' in row) {
    return {
      ...out, _reason: null,
      ...(j ? { customer_name: j.party ?? row.customer_name, cheque_no: j.ref ?? row.cheque_no, collected_amount: j.amount ?? row.collected_amount } : {}),
      bank_particulars: { ...(row.bank_particulars || {}), matched: true, status: 'Matched', reason: note, matched_by: 'Compare (by hand)' },
    }
  }
  return { ...out, match_status: 'Matched', match: row.match ? { ...row.match, status: 'Matched', reason: note } : row.match } // bank line
}

// Apply the manual matches to a list of rows (returns the same array when nothing changes).
export function applyManualMatches(rows, byBook, byBank) {
  if (!rows?.length || (!byBook?.size && !byBank?.size)) return rows
  let changed = false
  const out = rows.map(row => {
    const key = manualKeyOf(row)
    const m = key && (key.book ? byBook.get(key.book) : byBank.get(key.bank))
    if (!m) return row
    changed = true
    return withManualMatch(row, m)
  })
  return changed ? out : rows
}
