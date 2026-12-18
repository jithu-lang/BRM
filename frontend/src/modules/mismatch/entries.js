import { useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { useReport } from '../../app/ReportProvider'
import { buildCigRows } from '../../lib/rows'
import { brtLabel, has, isUnmatched, safeNumber } from '../../lib/format'
import { formatDay } from '../../lib/dates'

// One list item per open (not matched) entry of the user's books, whatever file it came from.
// Used by the Mismatched page (one date) and Carry Forward (every date). Matching is the server's:
//   food collection  bank match false            receipt register  no bank credit (pending = waiting)
//   Statement of Account / Tally  match status other than "Matched" (RE vouchers: out of scope)
// item: { key, source, date, party, code, document, reference, amount, reason, status, tone, row,
//         reportDate, tally? }

export const SOURCES = [
  { key: 'collection', label: 'Food collection', short: 'Food' },
  { key: 'receipt', label: 'Receipt register', short: 'Receipt' },
  { key: 'tmb', label: 'TMB Statement of Account', short: 'TMB SOA' },
  { key: 'hdfc', label: 'HDFC Statement of Account', short: 'HDFC SOA' },
  { key: 'tally', label: 'Tally', short: 'Tally' },
]
export const sourceOf = key => SOURCES.find(s => s.key === key) || { key, label: key, short: key }

const norm = h => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '')
export const valueOf = (values, ...headers) => {
  const keys = Object.keys(values || {})
  for (const header of headers) {
    const key = keys.find(k => norm(k) === norm(header))
    if (key && has(values[key])) return values[key]
  }
  return null
}

export function collectionItem(r) {
  const bp = r.bank_particulars || {}
  // Carry forward also holds rows still waiting for a missing file (match not decided yet).
  const pending = bp.matched === null || bp.matched === undefined
  return {
    key: `c-${r.report_date || ''}-${r.id}`, bookKey: `collection:${r.id}`, side: 'credit', source: 'collection', row: r, reportDate: r.report_date,
    date: r.collection_date || r.report_date, party: r.customer_name, code: r.customer_code,
    document: [r.collection_number, r.document_number].filter(has).join(' · '),
    reference: r.cheque_no, amount: safeNumber(r.collected_amount ?? r.document_amount),
    reason: bp.reason || bp.status || (pending ? 'Waiting for a file that is not uploaded yet' : 'Not found in the bank statement'),
    status: pending ? 'Pending' : 'Mismatch', tone: pending ? 'muted' : 'bad',
  }
}

export function receiptItems(openEntries, rowById) {
  return buildCigRows(openEntries, rowById || new Map()).map((r, i) => ({
    key: `r-${r.report_date || ''}-${r._cig?.register_row_id ?? i}-${r.id}`, bookKey: `receipt:${r._cig?.register_row_id ?? `${r.report_date}-${i}`}`,
    side: 'credit', entry: openEntries[r._cig?.entry ?? i], source: 'receipt', row: r, reportDate: r.report_date,
    date: r.brt?.vr_date || r.report_date, party: r.customer_name, code: r.customer_code,
    document: brtLabel(r.brt), reference: r._cig?.ins_no, amount: safeNumber(r._cig?.debit),
    reason: r._reason || 'Not found in the bank statement', status: 'Mismatch', tone: 'bad',
  }))
}

export function soaItem(bank, row) {
  const m = row.match || {}
  const values = row.values || {}
  const label = bank.toUpperCase()
  const bankLine = m.bank && `${m.deposit ? 'Reject row' : 'Bank row'} ${m.bank.date || ''} · ${[m.bank.chq_no && `Chq ${m.bank.chq_no}`, m.bank.remarks].filter(Boolean).join(' · ')}`
  return {
    key: `${bank}-${row.id}-${row.report_date || ''}`, bookKey: `${bank}:${row.id}`, source: bank, reportDate: row.report_date,
    // SOA debit (money in) is a bank credit; SOA credit (money out) is a bank debit
    side: safeNumber(valueOf(values, 'Debit')) ? 'credit' : 'debit',
    row: { ...row, row_id: row.id, source_role: `${bank}_receipt` },
    date: valueOf(values, 'Voucher Date') || row.report_date, party: valueOf(values, 'Particulars'), code: null,
    document: valueOf(values, 'Voucher Number'), reference: valueOf(values, 'InstrumentNumber', 'Instrument Number'),
    amount: safeNumber(valueOf(values, 'Debit')) || safeNumber(valueOf(values, 'Credit')),
    reason: [m.reason || `Not found in the ${label} bank statement`, m.rule && `${m.rule} rule`, bankLine].filter(Boolean).join('\n'),
    status: m.status === 'Amount matched' ? 'Amount matched' : 'Mismatch',
    tone: m.status === 'Amount matched' ? 'warn' : 'bad',
  }
}

const tallyCheque = row => (row.cheque_number !== undefined && row.cheque_number !== null ? String(row.cheque_number) : row.instrument || '')

export function tallyItem(row) {
  const m = row.match || {}
  const bank = m.bank
  return {
    key: `tally-${row._upload?.id}-${row._sheetIndex}-${row._position}`, bookKey: `tally:${row._upload?.id}:${row._sheetIndex}:${row._position}`,
    side: 'credit', source: 'tally', row, tally: true, reportDate: row.voucher_date,
    date: row.voucher_date ? formatDay(row.voucher_date, false) : row.date, party: row.particulars, code: null,
    document: [row.vch_no && `Vch ${row.vch_no}`, row._sheet].filter(has).join(' · '),
    reference: tallyCheque(row) || null, amount: safeNumber(row.amount),
    reason: [m.reason || 'Not found in the bank statement',
      bank && `${bank.bank} ${formatDay(bank.date, false)}${bank.bank_statement_id ? ` · Bank Statement ID ${bank.bank_statement_id}` : ''}`].filter(Boolean).join('\n'),
    status: m.status === 'Amount matched' ? 'Amount matched' : 'Mismatch',
    tone: m.status === 'Amount matched' ? 'warn' : 'bad',
  }
}

// ---- Matched side (the Matched face of the top bar) -----------------------------------------
// link: the bank statement line an entry matched — { source: bank_statement | tmb | hdfc | challan,
// id, date, remarks, chq, amount, how, manual?, uid? }. Lines are joined by their row id, so a pair is
// exactly what the reconciliation (or the reviewer) decided.
const TALLY_BANK = { TMB: 'tmb', HDFC: 'hdfc', Bank: 'bank_statement' }
const asMatched = (item, link) => ({ ...item, status: link.manual ? 'Matched · manual' : 'Matched', tone: 'ok', link })

function autoLink(item) {
  const r = item.row || {}
  if (item.source === 'collection') {
    const bp = r.bank_particulars || {}
    if (bp.matched !== true) return null
    if (bp.source === 'challan') return { source: 'challan', id: bp.challan_row_id, date: bp.date, remarks: `Challan ${bp.serial_no || ''} · ${bp.bank || ''}`.trim(), chq: bp.reference, amount: safeNumber(bp.amount), how: 'Challan cheque number' }
    return { source: 'bank_statement', id: bp.bank_row_id, date: bp.date, remarks: bp.instrument_number, chq: null, amount: safeNumber(bp.amount), how: bp.matched_by || bp.kind || 'Transaction id and amount' }
  }
  if (item.source === 'receipt') {
    const e = item.entry || {}
    if (!e.bank_matched) return null
    return { source: 'bank_statement', id: e.bank_row_id, date: null, remarks: e.bank_transaction_no, chq: null, amount: safeNumber(e.debit ?? e.amount), how: e.bank_matched_by || 'Instrument and amount' }
  }
  const m = r.match || {}
  if (m.status !== 'Matched' || !m.bank) return null
  if (item.source === 'tally') {
    return { source: TALLY_BANK[m.bank.bank] || 'bank_statement', id: m.bank.bank_statement_id, date: m.bank.date, remarks: m.bank.remarks, chq: m.bank.chq_no, amount: safeNumber(m.bank.credit), how: 'Amount and instrument number' }
  }
  return { source: item.source, id: m.bank.id, date: m.bank.date, remarks: m.bank.remarks, chq: m.bank.chq_no, amount: safeNumber(m.bank[item.side] ?? (m.bank.credit || m.bank.debit)), how: `${m.rule || ''} rule`.trim() }
}

const manualLink = mm => ({
  source: mm.bank.source, id: mm.bank.id, date: mm.bank.date, remarks: mm.bank.remarks, chq: mm.bank.chq_no,
  amount: safeNumber(mm.bank.amount), manual: true, uid: mm.match_uid, note: mm.note, journal: mm.kind === 'journal',
  how: `${mm.kind === 'journal' ? 'New entry (journal) matched by hand' : 'Matched by hand'}${mm.matched_by ? ` · ${mm.matched_by}` : ''}`,
})

// Every book entry of the given data, split into open (still mismatched) and matched.
// manualByBook: Map bookKey -> manual match; a manual match moves an open entry to matched.
export function splitBooks({ rows = [], cigEntries = [], rowById, tmbRows = [], hdfcRows = [], tallyRows = [], manualByBook = new Map() }) {
  const all = [
    ...rows.filter(r => r.bank_particulars?.matched === true || isUnmatched(r)).map(collectionItem),
    ...receiptItems(cigEntries.filter(e => !e.pending), rowById),
    ...tmbRows.filter(r => r.match && r.match.status !== 'Out of scope').map(r => soaItem('tmb', r)),
    ...hdfcRows.filter(r => r.match && r.match.status !== 'Out of scope').map(r => soaItem('hdfc', r)),
    ...tallyRows.map(tallyItem),
  ]
  const open = []
  const matched = []
  const reversed = []
  for (const item of all) {
    const manual = manualByBook.get(item.bookKey)
    if (manual?.kind === 'journal' && manual.journal) {
      // Reversed like a journal: the original stays (marked, with the note); the corrected entry is
      // the one matched to the bank line.
      reversed.push(reversedItem(item, manual))
      matched.push(asMatched(journalItem(item, manual), manualLink(manual)))
      continue
    }
    const link = manual ? manualLink(manual) : autoLink(item)
    if (link) {
      const reviewed = manual ? { ...item, reference: manual.book.ref ?? '', amount: manual.book.amount ?? item.amount } : item
      matched.push(asMatched(reviewed, link))
    }
    else open.push(item)
  }
  return { open, matched, reversed }
}

const money = value => `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// The original entry of a journal: still listed, greyed, with why and by whom it was reversed.
function reversedItem(item, manual) {
  const j = manual.journal
  return {
    ...item, key: `rev-${item.key}`, status: 'Reversed', tone: 'muted', reversed: true, journalUid: manual.match_uid,
    reason: [`Reversed by journal ${manual.match_uid}${manual.matched_by ? ` · ${manual.matched_by}` : ''}${manual.matched_at ? ` · ${formatDay(manual.matched_at.slice(0, 10), false)}` : ''}`,
      manual.note && `Note: ${manual.note}`,
      `New entry: ${[j.party || item.party, j.ref && `Ref ${j.ref}`, money(j.amount)].filter(Boolean).join(' · ')}`].filter(Boolean).join('\n'),
  }
}

// The corrected (new) entry of a journal, matched to the bank line.
function journalItem(item, manual) {
  const j = manual.journal
  return {
    ...item, key: `journal-${manual.match_uid}`, journal: true, journalUid: manual.match_uid, original: item,
    date: j.date ? formatDay(j.date, false) : item.date, reportDate: j.date || item.reportDate,
    party: j.party || item.party, reference: j.ref ?? item.reference, amount: safeNumber(j.amount),
    document: [`New entry ${manual.match_uid}`, item.document].filter(has).join(' · '),
  }
}

// Collection rows / register entries split into open and matched.
export const openCollection = rows => rows.filter(isUnmatched)
export const openRegister = entries => entries.filter(e => !e.bank_matched && !e.pending)

// Receipt vouchers of the newest Tally workbook (every sheet, up to MAX_TALLY_SHEETS) with their
// bank match. Refreshed when data changes (dataVersion).
const MAX_TALLY_SHEETS = 8
export function useTallyRows() {
  const { dataVersion } = useReport()
  const [state, setState] = useState({ rows: [], loading: false, error: '', loaded: false })
  useEffect(() => {
    let alive = true
    const read = async url => {
      const response = await apiFetch(url, { cache: 'no-store' })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      return data
    }
    setState(prev => ({ ...prev, loading: true, error: '' }))
    ;(async () => {
      const uploads = await read(`${API_BASE}/api/tally/uploads`)
      const latest = Array.isArray(uploads) ? uploads[0] : null
      if (!latest) return []
      const sheets = (latest.sheets || []).slice(0, MAX_TALLY_SHEETS)
      const results = await Promise.all(sheets.map(async (sheet, sheetIndex) => {
        const query = new URLSearchParams({ sheet: sheet.sheet_name || '' })
        const data = await read(`${API_BASE}/api/tally/uploads/${latest.id}/matches?${query}`)
        return (data.rows || []).map((row, position) => ({ ...row, _upload: latest, _sheet: sheet.sheet_name, _sheetIndex: sheetIndex, _position: row.index ?? position }))
      }))
      return results.flat()
    })()
      .then(rows => { if (alive) setState({ rows, loading: false, error: '', loaded: true }) })
      .catch(err => { if (alive) setState({ rows: [], loading: false, error: err?.message || 'Could not read the Tally workbook.', loaded: true }) })
    return () => { alive = false }
  }, [dataVersion])
  return state
}

// Open Statement of Account entries of every business date for one bank (server: bank-entries/carry).
export function useSoaCarry(bank, enabled = true) {
  const { dataVersion } = useReport()
  const [state, setState] = useState({ data: null, loading: false, error: '' })
  useEffect(() => {
    if (!enabled) { setState({ data: null, loading: false, error: '' }); return undefined }
    let alive = true
    setState(prev => ({ ...prev, loading: true, error: '' }))
    apiFetch(`${API_BASE}/api/bank-reconciliation/bank-entries/carry?bank=${bank}`, { cache: 'no-store' })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        if (alive) setState({ data, loading: false, error: '' })
      })
      .catch(err => { if (alive) setState({ data: null, loading: false, error: err?.message || 'Could not load the carry forward entries.' }) })
    return () => { alive = false }
  }, [bank, enabled, dataVersion])
  return state
}

// Per source: { open, total, amount } for the dashboard cards and file buttons.
export function useSourceTotals(items, totals) {
  return useMemo(() => {
    const out = {}
    SOURCES.forEach(s => { out[s.key] = { open: 0, amount: 0, total: totals?.[s.key] ?? null } })
    items.forEach(item => {
      if (item.reversed) return // reversed by a journal: shown, not counted
      const t = out[item.source] || (out[item.source] = { open: 0, amount: 0, total: null })
      t.open += 1
      t.amount += item.amount
    })
    return out
  }, [items, totals])
}
