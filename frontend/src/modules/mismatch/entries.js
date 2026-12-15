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
    key: `c-${r.report_date || ''}-${r.id}`, source: 'collection', row: r, reportDate: r.report_date,
    date: r.collection_date || r.report_date, party: r.customer_name, code: r.customer_code,
    document: [r.collection_number, r.document_number].filter(has).join(' · '),
    reference: r.cheque_no, amount: safeNumber(r.collected_amount ?? r.document_amount),
    reason: bp.reason || bp.status || (pending ? 'Waiting for a file that is not uploaded yet' : 'Not found in the bank statement'),
    status: pending ? 'Pending' : 'Unmatched', tone: pending ? 'muted' : 'bad',
  }
}

export function receiptItems(openEntries, rowById) {
  return buildCigRows(openEntries, rowById || new Map()).map((r, i) => ({
    key: `r-${r.report_date || ''}-${r._cig?.register_row_id ?? i}-${r.id}`, source: 'receipt', row: r, reportDate: r.report_date,
    date: r.brt?.vr_date || r.report_date, party: r.customer_name, code: r.customer_code,
    document: brtLabel(r.brt), reference: r._cig?.ins_no, amount: safeNumber(r._cig?.debit),
    reason: r._reason || 'Not found in the bank statement', status: 'Unmatched', tone: 'bad',
  }))
}

export function soaItem(bank, row) {
  const m = row.match || {}
  const values = row.values || {}
  const label = bank.toUpperCase()
  const bankLine = m.bank && `${m.deposit ? 'Reject row' : 'Bank row'} ${m.bank.date || ''} · ${[m.bank.chq_no && `Chq ${m.bank.chq_no}`, m.bank.remarks].filter(Boolean).join(' · ')}`
  return {
    key: `${bank}-${row.id}-${row.report_date || ''}`, source: bank, reportDate: row.report_date,
    row: { ...row, row_id: row.id, source_role: `${bank}_receipt` },
    date: valueOf(values, 'Voucher Date') || row.report_date, party: valueOf(values, 'Particulars'), code: null,
    document: valueOf(values, 'Voucher Number'), reference: valueOf(values, 'InstrumentNumber', 'Instrument Number'),
    amount: safeNumber(valueOf(values, 'Debit')) || safeNumber(valueOf(values, 'Credit')),
    reason: [m.reason || `Not found in the ${label} bank statement`, m.rule && `${m.rule} rule`, bankLine].filter(Boolean).join('\n'),
    status: m.status === 'Amount matched' ? 'Amount matched' : 'Unmatched',
    tone: m.status === 'Amount matched' ? 'warn' : 'bad',
  }
}

const tallyCheque = row => (row.cheque_number !== undefined && row.cheque_number !== null ? String(row.cheque_number) : row.instrument || '')

export function tallyItem(row) {
  const m = row.match || {}
  const bank = m.bank
  return {
    key: `tally-${row._upload?.id}-${row._sheetIndex}-${row._position}`, source: 'tally', row, tally: true, reportDate: row.voucher_date,
    date: row.voucher_date ? formatDay(row.voucher_date, false) : row.date, party: row.particulars, code: null,
    document: [row.vch_no && `Vch ${row.vch_no}`, row._sheet].filter(has).join(' · '),
    reference: tallyCheque(row) || null, amount: safeNumber(row.amount),
    reason: [m.reason || 'Not found in the bank statement',
      bank && `${bank.bank} ${formatDay(bank.date, false)}${bank.bank_statement_id ? ` · Bank Statement ID ${bank.bank_statement_id}` : ''}`].filter(Boolean).join('\n'),
    status: m.status === 'Amount matched' ? 'Amount matched' : 'Unmatched',
    tone: m.status === 'Amount matched' ? 'warn' : 'bad',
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
      const t = out[item.source] || (out[item.source] = { open: 0, amount: 0, total: null })
      t.open += 1
      t.amount += item.amount
    })
    return out
  }, [items, totals])
}