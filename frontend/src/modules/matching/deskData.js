import { useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { readReports } from '../../lib/reportCache'
import { mergeReports, useReport } from '../../app/ReportProvider'
import { useBankEntries } from '../bankAccounts/useBankEntries'
import { has, safeNumber } from '../../lib/format'
import { splitBooks, useTallyRows } from '../mismatch/entries'
import { useMatch } from './MatchContext'
import { validIso } from '../../lib/dates'

// Data of the Bank Statement ⇄ Mismatched review for any set of dates.


export function useReportsFor(days) {
  const { dataVersion } = useReport()
  const key = days.join(',')
  const [state, setState] = useState({ report: null, loading: false })
  useEffect(() => {
    if (!key) { setState({ report: null, loading: false }); return undefined }
    let alive = true
    setState(prev => ({ ...prev, loading: true }))
    readReports(key.split(','), dataVersion)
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

// Same Remarks: bank lines whose remarks repeat ("EBANK 1009") for different transactions, from
// the Same Remarks module, as desk lines (each keyed by its own bank: tmb:123, so a match by hand
// is saved like any other line). A line is "done" once it is matched or its review is saved.
const SR_SOURCE = { bank_statement: 'bank_statement', tmb_bank_statement: 'tmb', hdfc_bank_statement: 'hdfc' }
export function useSameRemarkLines(days) {
  const { dataVersion } = useReport()
  const key = days.join(',')
  const [state, setState] = useState({ groups: [], loading: false, error: '' })
  useEffect(() => {
    if (!key) { setState({ groups: [], loading: false, error: '' }); return undefined }
    const list = key.split(',').sort()
    let alive = true
    setState(prev => ({ ...prev, loading: true, error: '' }))
    apiFetch(`${API_BASE}/api/bank-reconciliation/same-remarks?start=${list[0]}&end=${list[list.length - 1]}`, { cache: 'no-store' })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        if (alive) setState({ groups: data?.groups || [], loading: false, error: '' })
      })
      .catch(error => { if (alive) setState({ groups: [], loading: false, error: error?.message || 'Could not load the same-remarks lines.' }) })
    return () => { alive = false }
  }, [key, dataVersion])
  return useMemo(() => {
    const wanted = new Set(key.split(','))
    const lines = []
    state.groups.forEach(group => group.rows.forEach((row, index) => {
      if (!wanted.has(row.report_date) && !wanted.has(row.date)) return
      const source = SR_SOURCE[row.bank_role] || 'bank_statement'
      lines.push({
        key: `${source}:${row.bank_row_id}`, source, id: row.bank_row_id, row, role: row.bank_role,
        sameRemarks: { key: group.remarks_key, remarks: group.remarks, count: group.count, index: index + 1, kind: group.kind },
        date: row.date, isoDate: row.date, reportDate: row.report_date,
        remarks: row.remarks || '', chq: row.chq_no || '',
        debit: safeNumber(row.debit), credit: safeNumber(row.credit), amount: safeNumber(row.credit) || safeNumber(row.debit),
        side: safeNumber(row.credit) ? 'credit' : 'debit',
        autoMatched: row.match_status === 'Matched' || Boolean(row.review), review: row.review,
        collection: row.collection_number || '', brt: row.brt?.vr_no || '',
      })
    }))
    return { lines, loading: state.loading, error: state.error }
  }, [state, key])
}

// Bank lines of one source ('bank_statement' = the reconciled statement, 'tmb', 'hdfc', or
// 'same_remarks' = the repeated-remark lines of any bank) for the dates.
export function useBankLines(source, days) {
  const reconciled = source === 'bank_statement'
  const sameRemarks = source === 'same_remarks'
  const reports = useReportsFor(reconciled ? days : [])
  const entries = useBankEntries(reconciled || sameRemarks ? 'tmb' : source, 'statement', !reconciled && !sameRemarks, days)
  const repeated = useSameRemarkLines(sameRemarks ? days : [])
  return useMemo(() => {
    if (sameRemarks) return repeated
    const columns = reconciled ? reports.report?.bank_statement_details?.columns || [] : entries.data?.columns || []
    const rows = reconciled ? reports.report?.bank_statement_details?.rows || [] : entries.data?.rows || []
    const f = bankFields(columns)
    const lines = rows.map((row, i) => {
      const id = reconciled ? row.bank_row_id : row.id
      const debit = num(f.debit(row))
      const credit = num(f.credit(row))
      const rawDate = f.date(row)
      const rawIso = isoOf(rawDate)
      const date = rawIso && validIso(rawIso) ? rawDate : row.report_date || rawDate || ''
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
  }, [reconciled, sameRemarks, repeated, reports, entries, source])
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
