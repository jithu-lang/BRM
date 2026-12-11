import { useContext, useEffect, useState } from 'react'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { DateCtx } from '../../app/DateContext'
import { useReport } from '../../app/ReportProvider'

// Rows of one bank's Statement of Account (kind 'receipt') or bank statement (kind 'statement')
// for the selected report date. Reloads when the date changes or that document is re-uploaded.
export function useBankEntries(bank, kind) {
  const reportDate = useContext(DateCtx)
  const { uploadedFiles, selectedLocation } = useReport()
  const role = `${bank}_${kind === 'receipt' ? 'receipt' : 'bank_statement'}`
  const uploadId = uploadedFiles?.[role]?.upload_id || ''
  const [state, setState] = useState({ data: null, loading: false, error: '' })

  useEffect(() => {
    if (!bank) return undefined
    let alive = true
    setState(prev => ({ ...prev, loading: true, error: '' }))
    const query = new URLSearchParams({ bank, kind, date: reportDate })
    if (selectedLocation) query.set('location', selectedLocation)
    apiFetch(`${API_BASE}/api/bank-reconciliation/bank-entries?${query}`, { cache: 'no-store' })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        if (alive) setState({ data, loading: false, error: '' })
      })
      .catch(err => { if (alive) setState({ data: null, loading: false, error: err?.message || 'Could not load the entries.' }) })
    return () => { alive = false }
  }, [bank, kind, reportDate, uploadId, selectedLocation])

  return state
}
