import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { API_BASE, apiFetch, parseResponse, describeError } from '../../api/client'
import { useReport } from '../../app/ReportProvider'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import DataTable from '../../components/DataTable'
import { RefGlow } from '../../components/cells'
import { brtLabel, display, formatAmount, formatPlain, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'

// Tally Cheque in Hand Book: the Receipt vouchers of the chosen workbook / sheet in the Food
// Collection table layout. The server reads each voucher's instrument number from its narration,
// finds the bank statement credit with that amount and number, and returns the collection number
// / BRT that bank line was matched to (tally/matching.py).
const TONE = { Matched: 'ok', 'Amount matched': 'warn', 'Not matched': 'bad' }

const COLUMNS = [
  {
    key: 'outlet', label: 'Outlet', text: r => `${r.particulars || ''} ${r.date || ''}`,
    render: r => <div className="cell"><b>{display(r.particulars)}</b><span className="sub">{r.voucher_date ? formatDay(r.voucher_date, false) : r.date}</span></div>,
  },
  {
    key: 'bill', label: 'Bill', text: r => `${r.vch_type || ''} ${r.vch_no || ''}`,
    render: r => <div className="cell"><span className="sub">{display(r.vch_type)}</span><b>Vch {display(r.vch_no)}</b></div>,
  },
  {
    key: 'amount', label: 'Bill amount', numeric: true, value: r => Number(r.amount) || 0, text: r => String(r.amount ?? ''),
    render: r => <span className="amt">{formatAmount(r.amount)}</span>,
  },
  {
    key: 'collection', label: 'Collection number',
    text: r => [r.match?.collection_number, r.match?.brt?.vr_no].filter(Boolean).join(' '),
    render: r => {
      const m = r.match || {}
      if (!m.collection_number && !m.brt) return <span className="none">{m.bank ? 'Bank line not linked yet' : '—'}</span>
      return <div className="cell">{m.collection_number && <b>{m.collection_number}</b>}{m.brt && <span className="brt">{brtLabel(m.brt)}</span>}</div>
    },
  },
  {
    key: 'instrument', label: 'Instrument/cheque',
    text: r => [r.instrument, r.match?.bank?.remarks, r.match?.bank?.chq_no, r.match?.status].filter(Boolean).join(' '),
    render: r => {
      const m = r.match || {}
      const b = m.bank
      return (
        <div className="cell">
          <RefGlow tone={TONE[m.status] || 'muted'} label={m.status || 'Not checked'} reason={m.reason}>
            {r.instrument ? <span className="ref-num">{r.instrument}</span> : <span className="ref-num">no instrument no</span>}
            {b && <b>{b.remarks || b.chq_no}</b>}
          </RefGlow>
          {b && <span className="tiny">{b.bank} · {formatDay(b.date, false)} · {formatPlain(b.credit)}{b.chq_no && b.remarks ? ` · chq ${b.chq_no}` : ''}</span>}
          {m.status !== 'Matched' && m.reason && <span className="tiny muted-reason">{m.reason}</span>}
        </div>
      )
    },
  },
  {
    key: 'narration', label: 'Narration', text: r => r.narration || '',
    render: r => (has(r.narration) ? <span className="wrap tiny">{r.narration}</span> : <span className="none">—</span>),
  },
]

const CSV = [
  ['Date', r => r.date], ['Particulars', r => r.particulars], ['Vch Type', r => r.vch_type], ['Vch No', r => r.vch_no],
  ['Amount', r => r.amount], ['Instrument', r => r.instrument], ['Status', r => r.match?.status],
  ['Collection number', r => r.match?.collection_number], ['BRT', r => r.match?.brt?.vr_no],
  ['Bank', r => r.match?.bank?.bank], ['Bank date', r => r.match?.bank?.date], ['Bank remarks', r => r.match?.bank?.remarks],
  ['Bank chq no', r => r.match?.bank?.chq_no], ['Reason', r => r.match?.reason], ['Narration', r => r.narration],
]

export default function TallyPage() {
  const { dataVersion } = useReport()
  const [uploads, setUploads] = useState([])
  const [selectedUploadId, setSelectedUploadId] = useState('')
  const [selectedSheet, setSelectedSheet] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [matches, setMatches] = useState({ rows: [], summary: null, loading: false, error: '' })

  const loadUploads = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await apiFetch(`${API_BASE}/api/tally/uploads`, { cache: 'no-store' })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      const items = Array.isArray(data) ? data : []
      setUploads(items)
      setSelectedUploadId(current => (items.some(item => String(item.id) === current) ? current : items[0] ? String(items[0].id) : ''))
    } catch (err) {
      setError(err.message || 'Could not load the Tally workbooks.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { loadUploads() }, [loadUploads, dataVersion])

  const selectedUpload = uploads.find(item => String(item.id) === String(selectedUploadId))
  const sheets = useMemo(() => selectedUpload?.sheets || [], [selectedUpload])
  const activeSheet = sheets.find(sheet => sheet.sheet_name === selectedSheet) || sheets[0]

  // Receipt vouchers with their bank match (one request per workbook sheet).
  useEffect(() => {
    if (!selectedUpload || !activeSheet) { setMatches({ rows: [], summary: null, loading: false, error: '' }); return undefined }
    let alive = true
    setMatches(prev => ({ ...prev, loading: true, error: '' }))
    const query = new URLSearchParams({ sheet: activeSheet.sheet_name })
    apiFetch(`${API_BASE}/api/tally/uploads/${selectedUpload.id}/matches?${query}`, { cache: 'no-store' })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        if (alive) setMatches({ rows: data.rows || [], summary: data.summary || null, loading: false, error: '' })
      })
      .catch(err => { if (alive) setMatches({ rows: [], summary: null, loading: false, error: err?.message || 'Could not match the Tally vouchers.' }) })
    return () => { alive = false }
  }, [selectedUpload, activeSheet, dataVersion])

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
      {loading ? <p className="helper">Loading Tally workbooks…</p> : uploads.length === 0 ? (
        <div className="empty-state inline-empty">
          <p className="helper">No Tally workbook uploaded yet. Drop it on the upload tracker with the other files; it is recognized automatically.</p>
        </div>
      ) : (
        <>
          <div className="tally-selection">
            <label>Workbook
              <select value={selectedUploadId} onChange={e => { setSelectedUploadId(e.target.value); setSelectedSheet('') }}>
                {uploads.map(item => <option key={item.id} value={String(item.id)}>{item.filename} (#{item.id})</option>)}
              </select>
            </label>
            {sheets.length > 1 && (
              <div className="tally-sheet-tabs" role="group" aria-label="Report sheet">
                {sheets.map((sheet, index) => (
                  <button type="button" key={`${sheet.sheet_name}-${index}`} className={activeSheet?.sheet_name === sheet.sheet_name ? 'active' : ''}
                    onClick={() => setSelectedSheet(sheet.sheet_name)}>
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
          {matches.error && <div className="notice error">{matches.error}</div>}
          <DataTable
            key={`${selectedUploadId}-${activeSheet?.sheet_name}`}
            columns={COLUMNS}
            rows={matches.rows}
            csvName="Tally_Cheque_in_Hand.csv"
            csvColumns={CSV}
            csvDate={String(selectedUpload?.uploaded_at || '').slice(0, 10) || undefined}
            emptyText={matches.loading ? 'Matching the receipts with the bank statement…' : 'No Receipt vouchers in this sheet.'}
            placeholder="Search outlet, voucher, instrument, collection number…"
            minWidth={1150}
          />
        </>
      )}
    </section>
  )
}
