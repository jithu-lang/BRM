import { useContext, useEffect, useState } from 'react'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { DateCtx } from '../../app/DateContext'
import { useReport } from '../../app/ReportProvider'

// Rows of one bank's Statement of Account (kind 'receipt') or bank statement (kind 'statement')
// for the selected report date, or for every date of the global date range (each row then keeps
// its report_date). Follows the global location. Reloads when the date(s), location or that
// document change.
// enabled = false: nothing is requested (e.g. no such document uploaded).
export function useBankEntries(bank, kind, enabled = true, datesOverride = null) {
  const reportDate = useContext(DateCtx)
  const { uploadedFiles, selectedLocation, rangeActive, rangeDates, dataVersion } = useReport()
  const role = `${bank}_${kind === 'receipt' ? 'receipt' : 'bank_statement'}`
  const uploadId = uploadedFiles?.[role]?.upload_id || ''
  const days = Array.isArray(datesOverride) ? datesOverride : rangeActive ? rangeDates : [reportDate]
  const daysKey = days.join(',')
  const [state, setState] = useState({ data: null, loading: false, error: '' })

  useEffect(() => {
    if (!bank || !enabled) { setState({ data: null, loading: false, error: '' }); return undefined }
    let alive = true
    setState(prev => ({ ...prev, loading: true, error: '' }))
    const load = day => {
      const query = new URLSearchParams({ bank, kind, date: day })
      if (selectedLocation) query.set('location', selectedLocation)
      return apiFetch(`${API_BASE}/api/bank-reconciliation/bank-entries?${query}`, { cache: 'no-store' })
        .then(async response => {
          const { rawText, data } = await parseResponse(response)
          if (!response.ok) throw new Error(describeError(data, rawText, response.status))
          return { day, data }
        })
    }
    Promise.all(daysKey.split(',').map(load))
      .then(results => { if (alive) setState({ data: results.length === 1 ? results[0].data : mergeEntries(results), loading: false, error: '' }) })
      .catch(err => { if (alive) setState({ data: null, loading: false, error: err?.message || 'Could not load the entries.' }) })
    return () => { alive = false }
  }, [bank, kind, daysKey, uploadId, selectedLocation, dataVersion, enabled])

  return state
}

// Several dates' responses as one: columns in first-seen order, rows tagged with their date,
// totals and match counts added up.
function mergeEntries(results) {
  const out = { columns: [], rows: [], totals: { debit: 0, credit: 0 }, match_summary: null, upload: null, row_count: 0 }
  const files = new Set()
  results.forEach(({ day, data }) => {
    if (!data) return
    ;(data.columns || []).forEach(column => { if (!out.columns.includes(column)) out.columns.push(column) })
    out.rows.push(...(data.rows || []).map(row => ({ ...row, report_date: row.report_date || day })))
    out.totals.debit += Number(data.totals?.debit) || 0
    out.totals.credit += Number(data.totals?.credit) || 0
    if (data.upload?.file_name) files.add(data.upload.file_name)
    if (data.match_summary) {
      out.match_summary = out.match_summary || {}
      Object.entries(data.match_summary).forEach(([key, n]) => { out.match_summary[key] = (out.match_summary[key] || 0) + (Number(n) || 0) })
    }
  })
  out.row_count = out.rows.length
  out.upload = files.size ? { file_name: [...files].join(', ') } : null
  return out
}
