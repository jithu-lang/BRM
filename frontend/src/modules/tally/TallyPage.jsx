
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, parseResponse, describeError } from '../../api/client'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import DataTable from '../../components/DataTable'

function extractChequeNumber(narration) {
  const text = String(narration || '')

  const match = text.match(
    /\b(?:cheque|chq)\s*(?:no\.?|number)?\s*[:.#-]?\s*([A-Z0-9/-]+)/i
  )

  return match ? match[1].trim() : ''
}

export default function TallyPage() {
  const [uploads, setUploads] = useState([])
  const [selectedUploadId, setSelectedUploadId] = useState('')
  const [selectedSheet, setSelectedSheet] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadUploads = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const response = await apiFetch(`${API_BASE}/api/tally/uploads`, {
        cache: 'no-store',
      })
      const { rawText, data } = await parseResponse(response)

      if (!response.ok) {
        throw new Error(describeError(data, rawText, response.status))
      }

      const items = Array.isArray(data) ? data : []
      setUploads(items)

      const current = items[0]
      setSelectedUploadId(current ? String(current.id) : '')
      setSelectedSheet(current?.sheets?.[0]?.sheet_name || '')
    } catch (err) {
      setError(err.message || 'Could not load Tally transactions.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadUploads()
  }, [loadUploads])

  const selectedUpload = uploads.find(
    item => String(item.id) === String(selectedUploadId)
  )

  const sheets = selectedUpload?.sheets || []

  const activeSheet = sheets.find(
    sheet => sheet.sheet_name === selectedSheet
  ) || sheets[0]

  const allTransactions = activeSheet?.transactions || []

  // Keep every voucher type in the backend; filter only the frontend display.
  const transactions = useMemo(
    () => allTransactions.filter(row =>
      String(row.vch_type || '').trim().toLowerCase() === 'receipt'
    ),
    [allTransactions]
  )

  const columns = useMemo(() => [
    {
      key: 'transaction_details',
      label: 'Date / Particulars / Vch No.',
      text: row =>
        `${row.date || ''} ${row.particulars || ''} ${row.vch_no || ''}`,
      render: row => (
        <div className="tally-particulars">
          <small>{row.date || ''}</small>
          <span>{row.particulars || '—'}</span>
          <small>Vch No.: {row.vch_no || '—'}</small>
        </div>
      ),
    },
    {
      key: 'debit',
      label: 'Debit',
      text: row => String(row.debit || ''),
      render: row => row.debit || '—',
    },
    {
      key: 'credit',
      label: 'Credit',
      text: row => String(row.credit || ''),
      render: row => row.credit || '—',
    },
    {
      key: 'vch_type',
      label: 'Vch Type',
      text: row => String(row.vch_type || ''),
      render: row => row.vch_type || '',
    },
    {
      key: 'instrument',
      label: 'Instrument / Cheque',
      text: row => extractChequeNumber(row.narration) || 'Pending',
      render: row => {
        const chequeNumber = extractChequeNumber(row.narration)

        return (
          <div className="tally-instrument">
            <span className="tally-status-dot pending" />
            <span>{chequeNumber || 'Pending'}</span>
          </div>
        )
      },
    },
  ], [])

  function handleWorkbookChange(event) {
    const id = event.target.value
    setSelectedUploadId(id)

    const upload = uploads.find(item => String(item.id) === id)
    setSelectedSheet(upload?.sheets?.[0]?.sheet_name || '')
  }

  const totalTransactions = sheets.reduce(
    (total, sheet) => total + (sheet.transaction_count || 0), 0
  )

  return (
    <div className="module-page">
      <ModuleHeader
        title="Tally"
        subtitle="Cheque in Hand Book transactions"
        tag=""
      />

      {error && <div className="notice error">{error}</div>}

      {loading ? (
        <p className="helper">Loading Tally transactions...</p>
      ) : uploads.length === 0 ? (
        <div className="panel empty-state">
          <p>No Tally transactions are available yet.</p>
          <p className="helper">
            Upload a Tally Cheque in Hand Book workbook from the Upload Files section.
          </p>
        </div>
      ) : (
        <>
          {uploads.length > 1 && (
            <div className="tally-selection">
              <div>
                <label htmlFor="tally-workbook">Uploaded workbook</label>
                <select
                  id="tally-workbook"
                  value={selectedUploadId}
                  onChange={handleWorkbookChange}
                >
                  {uploads.map(item => (
                    <option key={item.id} value={String(item.id)}>
                      {item.filename} (Upload #{item.id})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <Stats items={[
            ['Displayed transactions', transactions.length],
            ['Report worksheets', sheets.length],
            ['All workbook transactions', totalTransactions],
          ]} />

          {sheets.length > 1 && (
            <div className="tally-sheet-tabs">
              <span>Report sheet:</span>
              {sheets.map(sheet => (
                <button
                  type="button"
                  key={sheet.sheet_name}
                  className={activeSheet?.sheet_name === sheet.sheet_name ? 'active' : ''}
                  onClick={() => setSelectedSheet(sheet.sheet_name)}
                >
                  {sheet.sheet_name} ({sheet.transaction_count})
                </button>
              ))}
            </div>
          )}

          <DataTable
            columns={columns}
            rows={transactions}
            csvName="Tally_Cheque_in_Hand"
            emptyText="No Receipt or Tally Receipt transactions found in this worksheet."
            placeholder="Search Tally transactions..."
            minWidth={1000}
          />

          <p className="helper tally-upload-info">
            Source workbook: {selectedUpload?.filename}
          </p>
        </>
      )}
    </div>
  )
}
