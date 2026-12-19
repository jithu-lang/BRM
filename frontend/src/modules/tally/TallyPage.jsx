import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, parseResponse, describeError } from '../../api/client'
import { useReport } from '../../app/ReportProvider'
import { EntryDeleteButton, EntryEditButton } from '../../components/EditEntryDialog'
import { useSessionState } from '../../lib/useSessionState'
import { useAuth } from '../../auth/AuthProvider'
import ModuleHeader from '../../components/ModuleHeader'
import DataTable from '../../components/DataTable'
import { RefGlow } from '../../components/cells'
import { display, formatAmount, formatPlain } from '../../lib/format'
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
  ['Status', row => (row.match?.status === 'Not matched' ? 'Mismatch' : row.match?.status)],
  ['Matched by', row => row.match?.matched_by],
  ['Receipts with this instrument', row => row.match?.group_size],
  ['Instrument total', row => row.match?.group_total],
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
  const { dataVersion, reportDate, rangeActive, rangeDates } = useReport()
  // Rows of the page's date(s) from the global calendar (voucher date), or the whole workbook.
  const [wholeWorkbook, setWholeWorkbook] = useSessionState('brm-tally-whole', false)
  const pageDays = rangeActive ? rangeDates : [reportDate]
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
  const dayKey = pageDays.join(',')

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
  // _bookKey: the row's key in the Compare page's manual matches (latest workbook, sheet, position)
  const keyedRows = useMemo(() => matches.rows.map((row, position) => ({ ...row, _bookKey: `tally:${selectedUploadId}:${activeSheetIndex}:${row.index ?? position}` })), [matches.rows, selectedUploadId, activeSheetIndex])
  const shownRows = useMemo(() => (wholeWorkbook ? keyedRows
    : keyedRows.filter(row => dayKey.split(',').includes(String(row.voucher_date || '').slice(0, 10)))), [keyedRows, wholeWorkbook, dayKey])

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

  // Same columns and look as the Food Collection table:
  // Party | Voucher | Amount | Received | Collection number | Instrument/cheque (match pill) | edit | delete
  const columns = useMemo(() => {
    const dataColumns = [
      {
        key: 'party', label: 'Party',
        text: row => [row.particulars, row.vch_type, row._sheet].filter(Boolean).join(' '),
        render: row => (
          <div className="cell">
            <b>{display(row.particulars)}</b>
            <span className="sub">{display(row.vch_type)}{row.dr_cr ? ` · ${row.dr_cr}` : ''}</span>
          </div>
        ),
      },
      {
        key: 'voucher', label: 'Voucher',
        text: row => [row.date, row.vch_type, row.vch_no].filter(Boolean).join(' '),
        value: row => Date.parse(row.voucher_date || '') || 0,
        render: row => (
          <div className="cell">
            <span className="sub">{row.voucher_date ? formatDay(row.voucher_date, false) : display(row.date)}</span>
            <span className="sub">{display(row.vch_type)}</span>
            <b>{display(row.vch_no)}</b>
          </div>
        ),
      },
      {
        key: 'amount', label: 'Amount', numeric: true, value: row => Number(row.amount) || 0,
        text: row => String(row.amount ?? ''),
        render: row => (row.amount ? <span className="amt">{formatAmount(row.amount)}</span> : <span className="none">—</span>),
      },
      {
        key: 'received', label: 'Received', numeric: true, value: row => Number(row.match?.bank?.credit) || 0,
        text: row => [row.match?.bank?.bank, row.match?.bank?.date, row.match?.bank?.credit].filter(Boolean).join(' '),
        render: row => {
          const bank = row.match?.bank
          if (!bank) return <span className="none">—</span>
          return (
            <div className="cell">
              <span className="sub">{bank.bank === 'Bank' ? 'Bank statement' : `${bank.bank} bank`}</span>
              <span className="sub">{formatDay(bank.date, false)}</span>
              <span className="money">{formatPlain(bank.credit)}</span>
            </div>
          )
        },
      },
      {
        key: 'collection_number', label: 'Collection number',
        text: row => [row.match?.collection_number, row.match?.brt?.vr_no].filter(Boolean).join(' '),
        render: row => (
          <div className="cell">
            <b>{display(row.match?.collection_number)}</b>
            {row.match?.brt?.vr_no && <span className="brt">{row.match.brt.vr_no}</span>}
          </div>
        ),
      },
      {
        key: 'instrument', label: 'Instrument/cheque',
        text: row => [getChequeNumber(row), row.match?.status, row.match?.reason, row.match?.bank?.remarks].filter(Boolean).join(' '),
        render: row => {
          const match = row.match || {}
          const bank = match.bank
          const chequeNumber = getChequeNumber(row)
          // As in Food Collection: the pill shows the status; the reason and the bank line are in the hover tip.
          const tip = [
            match.reason,
            match.matched_by && match.status === 'Matched' && `Matched by ${match.matched_by}`,
            match.group_size > 1 && `${match.group_size} receipts share this instrument · total ${formatPlain(match.group_total)}`,
            bank && [bank.remarks, bank.chq_no && `Chq ${bank.chq_no}`].filter(Boolean).join(' · '),
            bank?.bank_statement_id != null && `Bank Statement ID ${bank.bank_statement_id}`,
          ].filter(Boolean).join('\n')
          return (
            <div className="cell">
              <RefGlow tone={TONE[match.status] || 'muted'} label={match.status === 'Not matched' ? 'Mismatch' : match.status || 'Not checked'} reason={tip}>
                {chequeNumber ? <b>{chequeNumber}</b> : <span className="none">No instrument</span>}
              </RefGlow>
            </div>
          )
        },
      },
    ]

    if (can?.admin) {
      dataColumns.push(
        {
          key: 'edit', label: 'Edit', ariaLabel: 'Edit', text: () => '', noFilter: true, hideHeader: true, center: true,
          render: row => (
            <EntryEditButton label="Correct the cheque number" title="Correct the cheque number" onClick={() => handleEdit(row)} />
          ),
        },
        {
          key: 'delete', label: 'Delete', ariaLabel: 'Delete', text: () => '', noFilter: true, hideHeader: true, center: true,
          render: row => (
            <EntryDeleteButton label="Delete this transaction" onClick={() => handleDelete(row)} />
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
        subtitle="Cheque in Hand Book receipts matched to the bank statement by amount and instrument number. Hover a cheque for the bank line it matched."
        tag=""
        chip={summary ? `${(summary.receipts || 0).toLocaleString('en-IN')} receipts · ${((summary.receipts || 0) - (summary.Matched || 0)).toLocaleString('en-IN')} mismatches` : ''}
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

          {matches.error && (
            <div className="notice error">{matches.error}</div>
          )}

          <label className="remarks-toggle tally-whole">
            <input type="checkbox" checked={wholeWorkbook} onChange={e => setWholeWorkbook(e.target.checked)} />
            Whole workbook (all dates) — otherwise the dates chosen in the calendar above
          </label>
          <DataTable
            key={`${selectedUploadId}-${activeSheet?.sheet_name}`}
            columns={columns}
            rows={shownRows}
            csvName="Tally_Cheque_in_Hand.csv"
            csvColumns={CSV}
            csvDate={String(selectedUpload?.uploaded_at || '').slice(0, 10) || undefined}
            emptyText={
              matches.loading
                ? 'Matching the receipts with the bank statement…'
                : wholeWorkbook || !matches.rows.length ? 'No Receipt vouchers in this sheet.'
                  : `No Receipt vouchers dated ${pageDays.length > 1 ? 'in the chosen dates' : formatDay(pageDays[0], false)} (${matches.rows.length.toLocaleString('en-IN')} in the whole workbook).`
            }
            placeholder="Search party, voucher, instrument, bank line…"
            minWidth={1100}
          />
          <div className="footer-totals">
            <span>Receipts <strong>{formatAmount(shownRows.reduce((t, r) => t + (Number(r.amount) || 0), 0))}</strong></span>
            <span>Matched <strong>{formatAmount(shownRows.filter(r => r.match?.status === 'Matched').reduce((t, r) => t + (Number(r.amount) || 0), 0))}</strong></span>
          </div>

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