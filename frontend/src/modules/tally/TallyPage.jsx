import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, parseResponse, describeError } from '../../api/client'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import DataTable from '../../components/DataTable'
import { RefGlow } from '../../components/cells'
import { display, formatAmount, formatPlain } from '../../lib/format'
import { statusColumn } from '../../components/StatusColumn'
import { formatDay } from '../../lib/dates'

const TONE = {
  Matched: 'ok',
  'Amount matched': 'warn',
  'Not matched': 'bad',
}

function extractChequeNumber(narration) {
  const text = String(narration || '')
  const match = text.match(
    /\b(?:cheque|chq)\s*(?:no\.?|number)?\s*[:.#-]?\s*([A-Z0-9/-]+)/i
  )
  return match ? match[1].trim() : ''
}

function getChequeNumber(row) {
  if (row.cheque_number !== undefined && row.cheque_number !== null) {
    return String(row.cheque_number)
  }
  return row.instrument || extractChequeNumber(row.narration)
}

const CSV = [
  ['Date', row => row.date],
  ['Particulars', row => row.particulars],
  ['Vch Type', row => row.vch_type],
  ['Vch No', row => row.vch_no],
  ['Debit', row => row.debit],
  ['Credit', row => row.credit],
  ['Amount', row => row.amount],
  ['Instrument', row => row.instrument],
  ['Status', row => row.match?.status],
  ['Bank Statement ID', row => row.match?.bank?.bank_statement_id],
  ['Collection number', row => row.match?.collection_number],
  ['BRT', row => row.match?.brt?.vr_no],
  ['Bank', row => row.match?.bank?.bank],
  ['Bank date', row => row.match?.bank?.date],
  ['Bank remarks', row => row.match?.bank?.remarks],
  ['Bank cheque number', row => row.match?.bank?.chq_no],
  ['Reason', row => row.match?.reason],
  ['Narration', row => row.narration],
]

export default function TallyPage() {
  const { dataVersion } = useReport()
  const { can } = useAuth()

  const [uploads, setUploads] = useState([])
  const [selectedUploadId, setSelectedUploadId] = useState('')
  const [selectedSheet, setSelectedSheet] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [matches, setMatches] = useState({
    rows: [],
    summary: null,
    loading: false,
    error: '',
  })
  const [matchesVersion, setMatchesVersion] = useState(0)

  const [editingRow, setEditingRow] = useState(null)
  const [chequeDraft, setChequeDraft] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [deletingRow, setDeletingRow] = useState(null)
  const [savingDelete, setSavingDelete] = useState(false)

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

      setSelectedUploadId(current =>
        items.some(item => String(item.id) === current)
          ? current
          : items[0] ? String(items[0].id) : ''
      )
    } catch (err) {
      setError(err.message || 'Could not load the Tally workbooks.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadUploads()
  }, [loadUploads, dataVersion])

  const selectedUpload = uploads.find(
    item => String(item.id) === String(selectedUploadId)
  )

  const sheets = selectedUpload?.sheets || []

  const activeSheet = sheets.find(
    sheet => sheet.sheet_name === selectedSheet
  ) || sheets[0]

  const activeSheetIndex = activeSheet ? sheets.indexOf(activeSheet) : -1

  const totalTransactions = sheets.reduce(
    (total, sheet) => total + (sheet.transaction_count || 0),
    0
  )

  // Fetch the latest matching results for the selected workbook sheet.
  useEffect(() => {
    if (!selectedUpload || !activeSheet) {
      setMatches({
        rows: [],
        summary: null,
        loading: false,
        error: '',
      })
      return undefined
    }

    let alive = true

    setMatches(previous => ({
      ...previous,
      loading: true,
      error: '',
    }))

    const query = new URLSearchParams({
      sheet: activeSheet.sheet_name,
    })

    apiFetch(
      `${API_BASE}/api/tally/uploads/${selectedUpload.id}/matches?${query}`,
      { cache: 'no-store' }
    )
      .then(async response => {
        const { rawText, data } = await parseResponse(response)

        if (!response.ok) {
          throw new Error(describeError(data, rawText, response.status))
        }

        if (alive) {
          setMatches({
            rows: data.rows || [],
            summary: data.summary || null,
            loading: false,
            error: '',
          })
        }
      })
      .catch(err => {
        if (alive) {
          setMatches({
            rows: [],
            summary: null,
            loading: false,
            error: err?.message || 'Could not match the Tally vouchers.',
          })
        }
      })

    return () => {
      alive = false
    }
  }, [selectedUpload, activeSheet, dataVersion, matchesVersion])

  function handleEdit(row) {
    setError('')
    setChequeDraft(getChequeNumber(row))
    setEditingRow(row)
  }

  async function saveEdit() {
    const row = editingRow
    if (!row || savingEdit) return

    try {
      setSavingEdit(true)
      setError('')

      const response = await apiFetch(
        `${API_BASE}/api/tally/uploads/${selectedUploadId}/sheets/${activeSheetIndex}/transactions/${row.index}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            cheque_number: chequeDraft.trim(),
          }),
        }
      )

      const { rawText, data } = await parseResponse(response)

      if (!response.ok) {
        throw new Error(describeError(data, rawText, response.status))
      }

      setEditingRow(null)
      setMatchesVersion(version => version + 1)
      await loadUploads()
    } catch (err) {
      setError(err.message || 'Could not update the cheque number.')
    } finally {
      setSavingEdit(false)
    }
  }

  function handleDelete(row) {
    setError('')
    setDeletingRow(row)
  }

  async function confirmDelete() {
    const row = deletingRow
    if (!row || savingDelete) return

    try {
      setSavingDelete(true)
      setError('')

      const response = await apiFetch(
        `${API_BASE}/api/tally/uploads/${selectedUploadId}/sheets/${activeSheetIndex}/transactions/${row.index}`,
        {
          method: 'DELETE',
        }
      )

      const { rawText, data } = await parseResponse(response)

      if (!response.ok) {
        throw new Error(describeError(data, rawText, response.status))
      }

      setDeletingRow(null)
      setMatchesVersion(version => version + 1)
      await loadUploads()
    } catch (err) {
      setError(err.message || 'Could not delete the Tally transaction.')
    } finally {
      setSavingDelete(false)
    }
  }

  const columns = useMemo(() => {
    const dataColumns = [
      {
        key: 'transaction_details',
        label: 'Date / Particulars / Vch Type',
        text: row =>
          `${row.date || ''} ${row.particulars || ''} ${row.vch_type || ''}`,
        render: row => (
          <div className="tally-particulars">
            <small>
              {row.voucher_date
                ? formatDay(row.voucher_date, false)
                : row.date || '—'}
            </small>
            <b>{display(row.particulars)}</b>
            <small>Receipt</small>
          </div>
        ),
      },
      {
        key: 'vch_no',
        label: 'Vch No.',
        text: row => String(row.vch_no || ''),
        render: row => row.vch_no || '—',
      },
      {
        key: 'debit',
        label: 'Debit',
        numeric: true,
        value: row => Number(row.debit) || 0,
        text: row => String(row.debit || ''),
        render: row => (
          <span className="amt">
            {row.debit ? formatAmount(row.debit) : '—'}
          </span>
        ),
      },
      {
        key: 'credit',
        label: 'Credit',
        numeric: true,
        value: row => Number(row.credit) || 0,
        text: row => String(row.credit || ''),
        render: row => (
          <span className="amt">
            {row.credit ? formatAmount(row.credit) : '—'}
          </span>
        ),
      },
      {
        key: 'instrument',
        label: 'Instrument / Cheque',
        text: row => [
          getChequeNumber(row),
          row.match?.bank?.bank_statement_id,
          row.match?.status,
          row.match?.bank?.remarks,
        ].filter(Boolean).join(' '),
        render: row => {
          const match = row.match || {}
          const bank = match.bank
          const chequeNumber = getChequeNumber(row)

          return (
            <div className="cell tally-instrument">
              <RefGlow
                tone={TONE[match.status] || 'muted'}
                label={match.status || 'Not checked'}
                reason={match.reason}
              >
                <div className="tally-instrument">
                  <span className={`tally-status-dot ${match.status === 'Matched' ? 'matched' : match.status === 'Amount matched' ? 'partial' : 'pending'}`} />
                  <span>{chequeNumber || 'No instrument number'}</span>
                </div>
              </RefGlow>

              {bank && (
                <>
                  <span className="tiny">
                    Bank Statement ID: {bank.bank_statement_id}
                  </span>
                  <span className="tiny">
                    {bank.bank} · {formatDay(bank.date, false)} · {formatPlain(bank.credit)}
                  </span>
                  {(bank.remarks || bank.chq_no) && (
                    <span className="tiny">
                      {bank.remarks}
                      {bank.chq_no ? ` · Chq ${bank.chq_no}` : ''}
                    </span>
                  )}
                </>
              )}

              {match.status !== 'Matched' && match.reason && (
                <span className="tiny muted-reason">{match.reason}</span>
              )}
            </div>
          )
        },
      },
    ]

    // Status beside edit / delete: Matched / Amount matched / Unmatched.
    dataColumns.push(statusColumn(row => row.match?.status, row => row.match?.reason))

    if (can?.admin) {
      dataColumns.push(
        {
          key: 'edit',
          label: '',
          text: () => 'Edit',
          noFilter: true,
          hideHeader: true,
          center: true,
          render: row => (
            <button
              type="button"
              className="icon-btn"
              aria-label="Edit this transaction"
              title="Edit transaction"
              onClick={() => handleEdit(row)}
            >
              ✎
            </button>
          ),
        },
        {
          key: 'delete',
          label: '',
          text: () => 'Delete',
          noFilter: true,
          hideHeader: true,
          center: true,
          render: row => (
            <button
              type="button"
              className="icon-btn danger"
              aria-label="Delete this transaction"
              title="Delete transaction"
              onClick={() => handleDelete(row)}
            >
              ×
            </button>
          ),
        }
      )
    }

    return dataColumns
  }, [can?.admin])

  function handleWorkbookChange(event) {
    const id = event.target.value
    setSelectedUploadId(id)

    const upload = uploads.find(item => String(item.id) === id)
    setSelectedSheet(upload?.sheets?.[0]?.sheet_name || '')
  }

  const summary = matches.summary

  return (
    <section className="panel register-panel">
      <ModuleHeader
        title="Tally"
        subtitle="Cheque in Hand Book receipts, matched to the bank statement by amount and instrument number, with the collection number / BRT of that bank line."
        tag=""
        chip={summary ? `${summary.receipts} receipts · ${summary.Matched} matched` : ''}
      />

      {error && <div className="notice error">{error}</div>}

      {loading ? (
        <p className="helper">Loading Tally workbooks…</p>
      ) : uploads.length === 0 ? (
        <div className="empty-state inline-empty">
          <p className="helper">
            No Tally workbook uploaded yet. Upload a Tally Cheque in Hand Book
            workbook from the Upload Files section.
          </p>
        </div>
      ) : (
        <>
          <div className="tally-selection">
            <label>
              Workbook
              <select
                value={selectedUploadId}
                onChange={handleWorkbookChange}
              >
                {uploads.map(item => (
                  <option key={item.id} value={String(item.id)}>
                    {item.filename} (#{item.id})
                  </option>
                ))}
              </select>
            </label>

            {sheets.length > 1 && (
              <div
                className="tally-sheet-tabs"
                role="group"
                aria-label="Report sheet"
              >
                {sheets.map((sheet, index) => (
                  <button
                    type="button"
                    key={`${sheet.sheet_name}-${index}`}
                    className={
                      activeSheet?.sheet_name === sheet.sheet_name
                        ? 'active'
                        : ''
                    }
                    onClick={() => setSelectedSheet(sheet.sheet_name)}
                  >
                    {sheet.sheet_name} ({sheet.transaction_count})
                  </button>
                ))}
              </div>
            )}
          </div>

          <Stats items={[
            ['Receipts', summary?.receipts ?? '—'],
            ['Matched', summary?.Matched ?? '—'],
            ['Amount matched', summary?.['Amount matched'] ?? '—'],
            ['Not matched', summary?.['Not matched'] ?? '—'],
          ]} />

          <Stats items={[
            ['Report worksheets', sheets.length],
            ['All workbook transactions', totalTransactions],
          ]} />

          {matches.error && (
            <div className="notice error">{matches.error}</div>
          )}

          <DataTable
            key={`${selectedUploadId}-${activeSheet?.sheet_name}`}
            columns={columns}
            rows={matches.rows}
            csvName="Tally_Cheque_in_Hand.csv"
            csvColumns={CSV}
            csvDate={String(selectedUpload?.uploaded_at || '').slice(0, 10) || undefined}
            emptyText={
              matches.loading
                ? 'Matching the receipts with the bank statement…'
                : 'No Receipt vouchers in this sheet.'
            }
            placeholder="Search date, particulars, voucher, instrument, bank ID…"
            minWidth={1150}
            tableClassName={
              can?.admin
                ? 'tally-table tally-table-admin'
                : 'tally-table tally-table-viewer'
            }
          />

          {editingRow && (
            <div
              className="modal-backdrop"
              onMouseDown={event => {
                if (
                  event.target === event.currentTarget &&
                  !savingEdit
                ) {
                  setEditingRow(null)
                }
              }}
            >
              <form
                className="modal tally-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="tally-edit-title"
                onSubmit={event => {
                  event.preventDefault()
                  saveEdit()
                }}
              >
                <h3 id="tally-edit-title">Correct entry</h3>
                <p className="helper">
                  {editingRow.particulars || 'Tally transaction'} ·{' '}
                  {editingRow.vch_no || 'No voucher number'} · Tally workbook
                </p>

                <label>
                  Cheque / reference no
                  <input
                    autoFocus
                    value={chequeDraft}
                    onChange={event => setChequeDraft(event.target.value)}
                  />
                </label>

                {error && <div className="notice error">{error}</div>}

                <p className="helper">
                  Only the cheque / reference number can be changed.
                </p>

                <div className="modal-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setEditingRow(null)}
                    disabled={savingEdit}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    disabled={
                      !chequeDraft.trim() ||
                      chequeDraft.trim() === getChequeNumber(editingRow) ||
                      savingEdit
                    }
                  >
                    {savingEdit ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {deletingRow && (
            <div
              className="modal-backdrop delete-confirm-backdrop"
              onMouseDown={event => {
                if (
                  event.target === event.currentTarget &&
                  !savingDelete
                ) {
                  setDeletingRow(null)
                }
              }}
            >
              <section
                className="modal delete-confirm-modal tally-delete-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="tally-delete-title"
                aria-describedby="tally-delete-message"
              >
                <h3 id="tally-delete-title">Delete this entry?</h3>
                <p id="tally-delete-message">
                  Are you sure you want to delete this Tally transaction?
                  This action cannot be undone.
                </p>

                {error && <div className="notice error">{error}</div>}

                <div className="modal-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setDeletingRow(null)}
                    disabled={savingDelete}
                  >
                    No
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={confirmDelete}
                    disabled={savingDelete}
                  >
                    {savingDelete ? 'Deleting…' : 'Yes, delete'}
                  </button>
                </div>
              </section>
            </div>
          )}

          <p className="helper tally-upload-info">
            Source workbook: {selectedUpload?.filename}
          </p>
        </>
      )}
    </section>
  )
}