import { useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch } from '../../api/client'
import { mergeReports, useReport } from '../../app/ReportProvider'
import { useBankEntries } from '../bankAccounts/useBankEntries'
import { has, safeNumber } from '../../lib/format'
import { splitBooks, useTallyRows } from '../mismatch/entries'
import { useMatch } from './MatchContext'

// Data of the Bank Statement ⇄ Mismatched review for any set of dates.

// Saved report of each date, read once and shared by both tables (per data version).
const reportCache = new Map()
function readReport(day, version) {
  const key = `${day}|${version}`
  if (!reportCache.has(key)) {
    if (reportCache.size > 120) reportCache.clear()
    reportCache.set(key, apiFetch(`${API_BASE}/api/bank-reconciliation/state?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => data?.report || null)
      .catch(() => { reportCache.delete(key); return null }))
  }
  return reportCache.get(key)
}

export function useReportsFor(days) {
  const { dataVersion } = useReport()
  const key = days.join(',')
  const [state, setState] = useState({ report: null, loading: false })
  useEffect(() => {
    if (!key) { setState({ report: null, loading: false }); return undefined }
    let alive = true
    setState(prev => ({ ...prev, loading: true }))
    Promise.all(key.split(',').map(day => readReport(day, dataVersion).then(report => ({ day, report }))))
      .then(states => { if (alive) setState({ report: mergeReports(states), loading: false }) })
    return () => { alive = false }
  }, [key, dataVersion])
  return state
}

// Dates as written in the sheets (11/12/2026, 2026-12-11, 11-Dec-26 …) -> ISO, for comparing.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
export function isoOf(value) {
  const text = String(value ?? '').trim()
  let m = text.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/)
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  m = text.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-](\d{2,4})/)
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return ''
}

const pick = (names, pattern) => names.find(name => pattern.test(String(name).trim()))
function bankFields(columns = []) {
  const remarks = columns.find(n => /remark/i.test(n)) || columns.find(n => /narration|description|particular/i.test(n))
  const date = pick(columns, /^value[\s_.-]*(date|dt)$/i) || pick(columns, /^((txn|tran|trans|transaction|statement|posting|post|book|booking)[\s_.-]*)?(date|dt)$/i)
  const chq = pick(columns, /^(chq|cheque|check)([\s_./-]*(ref)?[\s_./-]*(no|number)?\.?)?$/i) || pick(columns, /chq|cheque/i)
  const debit = pick(columns, /^(debit( amount)?|withdrawal(s)?([\s_.-]*(amt|amount))?\.?)$/i)
  const credit = pick(columns, /^(credit( amount)?|deposit(s)?([\s_.-]*(amt|amount))?\.?)$/i)
  const get = name => row => (name && has(row.values?.[name]) ? String(row.values[name]) : '')
  return { date: get(date), remarks: get(remarks), chq: get(chq), debit: get(debit), credit: get(credit) }
}
const num = text => safeNumber(String(text || '').replace(/,/g, ''))

// Bank lines of one source ('bank_statement' = the reconciled statement, 'tmb', 'hdfc') for the dates.
export function useBankLines(source, days) {
  const reconciled = source === 'bank_statement'
  const reports = useReportsFor(reconciled ? days : [])
  const entries = useBankEntries(reconciled ? 'tmb' : source, 'statement', !reconciled, days)
  return useMemo(() => {
    const columns = reconciled ? reports.report?.bank_statement_details?.columns || [] : entries.data?.columns || []
    const rows = reconciled ? reports.report?.bank_statement_details?.rows || [] : entries.data?.rows || []
    const f = bankFields(columns)
    const lines = rows.map((row, i) => {
      const id = reconciled ? row.bank_row_id : row.id
      const debit = num(f.debit(row))
      const credit = num(f.credit(row))
      const date = f.date(row) || row.report_date || ''
      return {
        key: `${source}:${id ?? `${row.report_date}-${i}`}`, source, id, row,
        date, isoDate: isoOf(date) || row.report_date, reportDate: row.report_date,
        remarks: f.remarks(row), chq: f.chq(row) || row.chq_no || '',
        debit, credit, amount: credit || debit, side: credit ? 'credit' : 'debit',
        autoMatched: reconciled && row.match_status === 'Matched',
        collection: row.collection_number || row.py_no || '', brt: row.brt?.vr_no || '',
      }
    })
    return { lines, loading: reconciled ? reports.loading : entries.loading, error: reconciled ? '' : entries.error }
  }, [reconciled, reports, entries, source])
}

const LOCATION_CODES = { Coimbatore: '1UE', Irugur: '3LF', Mettupalayam: '1P6', Sulur: '38I', Tirupur: '1UF' }
const inLocation = location => row => {
  if (!location) return true
  const code = LOCATION_CODES[location]
  return Boolean(code && String(row?.customer_code || '').split(/[,;|]/).some(part => part.trim().toUpperCase().startsWith(code)))
}

// Book entries of the dates, split into open (mismatched) and matched (auto or by hand).
export function useBookSplit(days) {
  const { selectedLocation } = useReport()
  const { byBook } = useMatch()
  const { report, loading } = useReportsFor(days)
  const tmb = useBankEntries('tmb', 'receipt', days.length > 0, days)
  const hdfc = useBankEntries('hdfc', 'receipt', days.length > 0, days)
  const tally = useTallyRows()
  return useMemo(() => {
    const keep = inLocation(selectedLocation)
    const rows = (report?.collection_details?.rows || []).filter(keep)
    const cigEntries = (report?.cigarette_details?.entries || []).filter(keep)
    const split = splitBooks({
      rows, cigEntries, rowById: new Map(rows.map(r => [r.id, r])),
      tmbRows: tmb.data?.rows || [], hdfcRows: hdfc.data?.rows || [],
      tallyRows: tally.rows.filter(r => !r.voucher_date || days.includes(r.voucher_date)),
      manualByBook: byBook,
    })
    return { ...split, loading: loading || tmb.loading || hdfc.loading || tally.loading }
  }, [report, loading, tmb.data, hdfc.data, tmb.loading, hdfc.loading, tally, days, selectedLocation, byBook])
}
