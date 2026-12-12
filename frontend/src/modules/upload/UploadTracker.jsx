import React, { useEffect, useRef, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { API_BASE, apiFetch } from '../../api/client'
import { FILE_ROLES } from '../../app/constants'
import { formatDay } from '../../lib/dates'

/* ---------------------------------------------------------------------------
   Upload tracker (Upload Files page): ONE row for the whole month, one ring per day.
   Each ring is split into four 90° segments, one per document (Bank, Collection, Challan, Cigarette).
   A segment is coloured when that document is uploaded and light grey when it is missing (red when a past working day has no files);
   the centre shows how many of the four are in. Sundays are shaded out and not counted.
   Reloads by itself whenever stored data changes (after an upload batch, a delete or a reconcile).

   It is also the upload area: drop files anywhere on it, or use the small Upload button at the top
   right. The result of each file, the Reconcile button and what is still missing show below it.
--------------------------------------------------------------------------- */

async function apiGet(path, signal) {
  // apiFetch adds the sign-in token and refreshes an expired session.
  const response = await apiFetch(`${API_BASE}${path}`, { cache: 'no-store', signal })
  if (!response.ok) { const e = new Error(`HTTP ${response.status}`); e.status = response.status; throw e }
  return response.json()
}

const TRACKER_CSS = String.raw`
/* Upload tracker: one row, one ring per day. Each ring = four segments (one per document). */
.dash-track { background: #fff; border: 1px solid #e0e8e6; border-top: 3px solid #1f9d6b; border-radius: 14px; padding: 18px 24px 16px; margin: 16px 0; box-shadow: 0 6px 22px rgba(23, 61, 49, .06); }

/* Header: title + month controls */
.track-top { display: flex; align-items: center; justify-content: space-between; gap: 10px 18px; flex-wrap: wrap; margin-bottom: 6px; }
.track-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.track-title h2 { margin: 0 12px 0 0; font-size: 17px; color: #12263a; }
.track-btn { min-width: 0; padding: 4px 11px; border: 1px solid #d5dbe5; border-radius: 8px; background: #fff; color: #51657b; font: inherit; font-size: 13px; line-height: 1.4; cursor: pointer; }
.track-btn:hover { background: #f3f6fb; }
.track-select { border: 1px solid #d5dbe5; border-radius: 8px; padding: 5px 10px; font: inherit; font-size: 13px; background: #fff; color: #334; }
.track-note { margin: 0 0 14px; padding: 8px 12px; border-radius: 8px; background: #fff7e0; color: #7a5a00; font-size: 12px; }

/* Day row */
.track-scroll { overflow-x: auto; padding: 16px 0 2px; transition: opacity .15s; }
.track-scroll.is-loading { opacity: .5; }
.track-row { display: grid; grid-template-columns: repeat(var(--n, 30), minmax(30px, 1fr)); gap: 3px; min-width: max-content; width: 100%; }
.track-cell { position: relative; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 8px 0 10px; border: 0; border-radius: 10px; background: none; font: inherit; cursor: pointer; }
.track-cell:hover { background: #f3f6fb; }
.track-cell:focus-visible { outline: 0; box-shadow: 0 0 0 3px rgba(67, 138, 121, .3); }
.track-cell.selected { background: #e6f4ee; }
.track-cell.today { background: #f8ead8; }

/* Date: day number over weekday name, TODAY badge on the current day */
.track-num { font-size: 15px; line-height: 1.2; font-weight: 700; color: #1f3147; font-variant-numeric: tabular-nums; }
.track-wd { font-size: 11px; line-height: 1.2; color: #7a8798; margin-bottom: 8px; }
.track-cell.sun .track-num, .track-cell.sun .track-wd { color: #a3adba; font-weight: 600; }
.track-cell.selected .track-num { color: #126c61; }
.track-cell.today .track-num { color: #8a3f08; }
.track-cell.today .track-wd { color: #a0602a; }
.today-badge { position: absolute; top: -10px; left: 50%; transform: translateX(-50%); padding: 2px 7px; border-radius: 5px; background: #b45309; color: #fff; font-size: 9.5px; font-weight: 800; letter-spacing: .5px; line-height: 1.3; white-space: nowrap; }

/* Rings and Sunday squares (30px tall, so every day lines up) */
.ring { display: block; }
.ring-seg { fill: none; stroke-width: 5.5; stroke-linecap: butt; }
.ring-num { fill: #1f3147; font-size: 11px; font-weight: 800; font-variant-numeric: tabular-nums; }
.ring-missed-fill { fill: #fde7e7; }
.bank-bars { display: flex; gap: 3px; width: 28px; margin-top: 5px; }
.bank-bars i { flex: 1; height: 5px; border-radius: 2px; background: #e3e8ee; }
.bank-spacer { display: block; height: 5px; margin-top: 5px; }
.leg-note { color: #8a95a5; }
.leg-rect { display: inline-block; width: 14px; height: 7px; border-radius: 2px; }
.sun-box { display: inline-block; width: 22px; height: 22px; margin: 4px 0; border-radius: 4px; border: 1px solid #d3d8e0; box-sizing: border-box;
  background: repeating-linear-gradient(45deg, #eef0f3, #eef0f3 3px, #dde1e8 3px, #dde1e8 6px); }

/* Legend */
.track-legend { display: flex; flex-wrap: wrap; gap: 8px 24px; margin-top: 16px; padding-top: 14px; border-top: 1px solid #eef1f4; font-size: 12px; color: #667; }
.track-legend span { display: inline-flex; align-items: center; gap: 8px; }
.leg-dot { display: inline-block; width: 11px; height: 11px; border-radius: 50%; }
.leg-bar { display: inline-block; width: 15px; height: 5px; border-radius: 3px; }
.track-legend .sun-box { width: 12px; height: 12px; margin: 0; border-radius: 3px; }
@media print { .track-title button, .track-title select, .track-upload { display: none; } }

/* Upload: small button at the top right, the whole tracker is a drop target */
.dash-track { position: relative; }
.track-upload { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-left: auto; }
.track-upload-btn { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border: 1px solid #1f9d6b; border-radius: 8px; background: #fff; color: #17795a; font: inherit; font-size: 13px; font-weight: 700; cursor: pointer; }
.track-upload-btn:hover:not(:disabled) { background: #eaf7f1; }
.track-upload-btn:disabled { opacity: .55; cursor: default; }
.track-upload-btn input { display: none; }
.track-drop-hint { font-size: 12px; color: #8a95a5; }
.track-count { font-size: 12.5px; font-weight: 700; color: #51657b; white-space: nowrap; }
.track-count.complete { color: #1d8a5f; }
.track-drop-overlay { position: absolute; inset: 0; z-index: 5; display: flex; align-items: center; justify-content: center; border: 2px dashed #1f9d6b; border-radius: 14px; background: rgba(234, 247, 241, .92); color: #17795a; font-size: 16px; font-weight: 800; pointer-events: none; }
.track-drop-overlay.busy { border-color: #b7c2cf; background: rgba(243, 246, 250, .92); color: #6c7d92; }
.track-status { margin-top: 12px; display: flex; flex-direction: column; gap: 8px; }
.track-status .upload-log { margin: 0; }
.track-status-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 12.5px; color: #51657b; }
.track-status-row .primary { padding: 6px 14px; font-size: 13px; }

`

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad2 = n => String(n).padStart(2, '0')
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` }
const isSunday = iso => new Date(`${iso}T00:00:00`).getDay() === 0
const SEG_COLORS = { bank_statement: '#2f6fd0', collection_sheet: '#26a08b', challan_statement: '#e0a030', cig_receipt_sheet: '#8b6fc9' }
const RING_KEYS = ['bank_statement', 'collection_sheet', 'challan_statement', 'cig_receipt_sheet']
const BANKS = [{ key: 'tmb', label: 'TMB', color: '#e0592b' }, { key: 'hdfc', label: 'HDFC', color: '#5f9a1f' }]
const SOA_COLORS = { tmb: '#8b5cf6', hdfc: '#db2777' }
const BANK_STMT_FALLBACK = '#2f6fd0' // a Bank Statement that isn't tagged TMB or HDFC
const FALLBACK_COLORS = ['#2f6fd0', '#26a08b', '#e0a030', '#8b6fc9']
const segColor = (role, i) => SEG_COLORS[role.key] || FALLBACK_COLORS[i % FALLBACK_COLORS.length]
const ROLE_NAMES = { bank_statement: 'Bank Statement', collection_sheet: 'Food Collection File', challan_statement: 'Challan File', cig_receipt_sheet: 'Receipt File' }
const shortName = (label, key) => ROLE_NAMES[key] || label

// One 90° arc of a ring (segment i starts at 12 o'clock and runs clockwise), with a small gap between segments.
function arcPath(i, count, cx, cy, r, f0 = 0, f1 = 1) {
  const span = 360 / count, gap = 5
  const rad = deg => ((deg - 90) * Math.PI) / 180
  const lo = i * span + gap / 2, hi = (i + 1) * span - gap / 2
  const a0 = lo + (hi - lo) * f0, a1 = lo + (hi - lo) * f1
  const p = a => `${(cx + r * Math.cos(rad(a))).toFixed(2)} ${(cy + r * Math.sin(rad(a))).toFixed(2)}`
  return `M${p(a0)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${p(a1)}`
}

// fills[i] = list of colours for segment i (empty = not uploaded). Two colours split the segment in half (Bank Statement from both TMB and HDFC).
function Ring({ fills, count, missed }) {
  const n = fills.length
  return (
    <svg className={`ring${missed ? ' missed' : ''}`} width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
      {missed && <circle cx="15" cy="15" r="14" className="ring-missed-fill" />}
      {fills.map((colors, i) => colors.length === 0
        ? <path key={i} d={arcPath(i, n, 15, 15, 11.5)} className="ring-seg" stroke={missed ? '#f19a9a' : '#e3e8ee'} />
        : colors.map((c, k) => <path key={`${i}-${k}`} d={arcPath(i, n, 15, 15, 11.5, k / colors.length, (k + 1) / colors.length)} className="ring-seg" stroke={c} />))}
      {count > 0 && <text className="ring-num" x="15" y="19" textAnchor="middle">{count}</text>}
    </svg>
  )
}

const dayLabel = iso => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })

const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files')

export default function UploadTracker({ onDateSelect }) {
  const { can } = useAuth()
  const {
    reportDate,
    changeDate,
    uploading,
    dataVersion,
    selectedLocation: location,
    setSelectedLocation: setLocation,
    uploadLog, uploadedFiles, uploadedCount, allFilesUploaded, reconciling, result, reportStale, busy,
    processFiles, runReconcile,
  } = useReport()
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const [tallyUploading, setTallyUploading] = useState(false)
  const [tallyUploadMessage, setTallyUploadMessage] = useState('')
  const [tallyUploadError, setTallyUploadError] = useState('')
  const uploadDisabled = !can.edit || uploading || busy || tallyUploading
  const takeFiles = list => { const files = Array.from(list || []); if (files.length && !uploadDisabled) processFiles(files) }
  const dropHandlers = can.edit ? {
    onDragEnter: e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current += 1; setDragging(true) },
    onDragOver: e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = uploadDisabled ? 'none' : 'copy' },
    onDragLeave: e => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) },
    onDrop: e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDragging(false); takeFiles(e.dataTransfer.files) },
  } : {}
  async function handleTallyUpload(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    if (!/\.xlsx?$/i.test(file.name)) {
      setTallyUploadError('Choose a Tally Excel workbook (.xlsx or .xls).')
      setTallyUploadMessage('')
      return
    }

    setTallyUploading(true)
    setTallyUploadError('')
    setTallyUploadMessage('')
    try {
      const form = new FormData()
      form.append('file', file)
      const response = await apiFetch(`${API_BASE}/api/tally/uploads`, {
        method: 'POST', body: form, cache: 'no-store',
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.detail || 'Tally workbook upload failed.')
      const sheets = Array.isArray(data.sheets) ? data.sheets : []
      const transactionCount = sheets.reduce((total, sheet) => total + Number(sheet.transaction_count || 0), 0)
      setTallyUploadMessage(`${file.name}: extracted ${transactionCount.toLocaleString('en-IN')} transactions from ${sheets.length} sheet${sheets.length === 1 ? '' : 's'}.`)
    } catch (error) {
      setTallyUploadError(error.message || 'Tally workbook upload failed.')
    } finally {
      setTallyUploading(false)
    }
  }
  const waitingFor = FILE_ROLES.filter(role => role.key !== 'bank_statement' && !uploadedFiles[role.key]).map(role => role.label)
  if (!uploadedFiles.bank_statement) waitingFor.unshift('TMB or HDFC Bank Statement')

  const [pickedMonth, setPickedMonth] = useState(null) // 'YYYY-MM'; null = follow the selected report date
  const [focusTick, setFocusTick] = useState(0)
  const [locations, setLocations] = useState([])
  const [track, setTrack] = useState({ roles: [], days: [], loading: true, failed: false })

  const month = pickedMonth || (reportDate || todayIso()).slice(0, 7)
  const [year, mon] = month.split('-').map(Number)

  useEffect(() => { setPickedMonth(null) }, [reportDate])

  const lastFetch = useRef(0)
  // Coming back to the tab refreshes at most once every 30 s (the read rate limit is shared with the whole page).
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetch.current > 30000) setFocusTick(t => t + 1)
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => { document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh) }
  }, [])

  useEffect(() => {
    if (uploading) return undefined // one refresh when the whole batch has finished, not one per file
    const controller = new window.AbortController()
    const first = `${month}-01`
    const last = `${month}-${pad2(new Date(year, mon, 0).getDate())}`
    setTrack(t => ({ ...t, loading: true, failed: false }))
    lastFetch.current = Date.now()
    apiGet(`/api/bank-reconciliation/upload-status?start=${first}&end=${last}${location ? `&location=${encodeURIComponent(location)}` : ''}`, controller.signal)
      .then(data => {
        setTrack({ roles: data.roles || [], days: data.days || [], loading: false, failed: false })
        const list = data.locations || []
        setLocations(list)
        if (location && !list.includes(location)) setLocation('')
      })
      .catch(error => { if (error?.name !== 'AbortError') setTrack(t => ({ ...t, loading: false, failed: error?.status || true })) })
    return () => controller.abort()
  }, [month, year, mon, location, dataVersion, uploading, focusTick])

  const { days } = track
  const roles = RING_KEYS.map(key => ({ key, label: ROLE_NAMES[key] }))
  const nowIso = todayIso()
  const thisYear = new Date().getFullYear()
  const years = []
  for (let y = Math.min(thisYear - 5, year); y <= Math.max(thisYear + 1, year); y += 1) years.push(y)
  const go = (y, m) => { const d = new Date(y, m - 1, 1); setPickedMonth(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`) }

  return (
    <section className="dash-track" aria-label="Upload tracker" {...dropHandlers}>
      <style>{TRACKER_CSS}</style>
      {dragging && <div className={`track-drop-overlay${uploadDisabled ? ' busy' : ''}`}>{uploadDisabled ? 'Please wait — an upload or reconcile is running' : 'Drop the files to upload'}</div>}
      <div className="track-top">
        <div className="track-title">
          <h2>Upload tracker</h2>
          <button type="button" className="track-btn" onClick={() => go(year, mon - 1)} aria-label="Previous month">‹</button>
          <select className="track-select" value={mon} onChange={e => go(year, Number(e.target.value))} aria-label="Month">
            {MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
          </select>
          <select className="track-select" value={year} onChange={e => go(Number(e.target.value), mon)} aria-label="Year">
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          <select className="track-select" value={location} onChange={e => setLocation(e.target.value)} aria-label="Location">
            <option value="">All locations</option>
            {locations.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
          <button type="button" className="track-btn" onClick={() => go(year, mon + 1)} aria-label="Next month">›</button>
        </div>
        <div className="track-upload">
          {can.edit && <>
            <label className="track-upload-btn" title="Bank statement, food collection, challan, receipt and TMB / HDFC files · CSV, XLSX or XLS · any order">
              <input type="file" multiple accept=".csv,.xlsx,.xls" disabled={uploadDisabled}
                onChange={e => { const picked = e.target.files; takeFiles(picked); e.target.value = '' }} />
              <span aria-hidden="true">⬆</span>{uploading ? 'Uploading…' : reconciling ? 'Reconciling…' : 'Upload'}
            </label>
            <label className="track-upload-btn" title="Upload and extract a Tally Cheque in Hand workbook">
              <input type="file" accept=".xlsx,.xls" disabled={uploadDisabled} onChange={handleTallyUpload} />
              <span aria-hidden="true">⬆</span>{tallyUploading ? 'Extracting Tally…' : 'Upload Tally'}
            </label>
            <span className="track-drop-hint">or drop files here</span>
          </>}
          <span className={`track-count${allFilesUploaded ? ' complete' : ''}`} title={`Files uploaded for ${formatDay(reportDate, false)}`}>
            {uploadedCount} of {FILE_ROLES.length} files · {formatDay(reportDate, false)}
          </span>
        </div>
      </div>

      {track.failed && <p className="track-note">Could not load upload status{typeof track.failed === 'number' ? ` (error ${track.failed})` : ''}. {track.failed === 401 || track.failed === 403 ? 'Please sign in again.' : track.failed === 429 ? 'Too many requests, try again in a moment.' : 'Check that the backend is running.'}</p>}

      <div className={`track-scroll${track.loading ? ' is-loading' : ''}`}>
        <div className="track-row" style={{ '--n': days.length || 30 }}>
          {days.map(day => {
            const sunday = isSunday(day.date)
            const docs = day.documents || {}
            // Bank Statement segment: red = TMB bank statement, green = HDFC bank statement (both -> half and half).
            const bankFill = BANKS.filter(bk => docs[bk.key]?.statement_uploaded).map(bk => bk.color)
            if (!bankFill.length && docs.bank_statement?.uploaded) bankFill.push(BANK_STMT_FALLBACK)
            const fills = roles.map(r => (r.key === 'bank_statement' ? bankFill : (docs[r.key]?.uploaded ? [segColor(r, 0)] : [])))
            const n = fills.filter(f => f.length).length
            const soa = BANKS.map(bk => ({ ...bk, done: Boolean(docs[bk.key]?.receipt_uploaded) }))
            const total = n + soa.filter(x => x.done).length
            const state = total === 0 ? 'none' : (roles.length && n === roles.length ? 'full' : 'half')
            const missingNames = roles.filter((r, i) => !fills[i].length).map(r => shortName(r.label, r.key))
            const soaCount = soa.filter(x => x.done).length
            const missed = !sunday && total === 0 && day.date < nowIso
            const label = sunday
              ? total === 0 ? `${dayLabel(day.date)}: Sunday, no files uploaded`
                : `${dayLabel(day.date)}: Sunday upload; ${n} of ${roles.length} tracker files and ${soaCount} Statement of Account files uploaded`
              : state === 'full' ? `${dayLabel(day.date)}: all ${roles.length} files uploaded`
              : state === 'none' ? `${dayLabel(day.date)}: no files uploaded`
              : `${dayLabel(day.date)}: ${n} of ${roles.length} files uploaded. Missing ${missingNames.join(', ')}`
            return (
              <button key={day.date} type="button"
                className={`track-cell${sunday ? ' sun' : ''}${day.date === reportDate ? ' selected' : ''}${day.date === nowIso ? ' today' : ''}`}
                aria-label={label} title={label} aria-pressed={day.date === reportDate}
                onClick={() => {
                  if (onDateSelect) {
                    onDateSelect(day.date)
                  } else {
                    changeDate(day.date)
                  }
                }}>
                {day.date === nowIso && <span className="today-badge">TODAY</span>}
                <span className="track-num">{Number(day.date.slice(8))}</span>
                <span className="track-wd">{new Date(`${day.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short' })}</span>
                {sunday && total === 0 ? <span className="sun-box" /> : <Ring fills={fills} count={n} missed={missed} />}
                {sunday && total === 0 ? <span className="bank-spacer" /> : (
                  <span className="bank-bars" aria-hidden="true">
                    {soa.map(x => <i key={x.key} title={`${x.label} Statement of Account: ${x.done ? 'uploaded' : 'pending'}`} style={x.done ? { background: SOA_COLORS[x.key] } : undefined} />)}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      <div className="track-legend">
        <span><i className="leg-dot" style={{ background: BANK_STMT_FALLBACK }} /> Bank Statement</span>
        <span><i className="leg-dot" style={{ background: BANKS[0].color }} /> TMB Bank Statement</span>
        <span><i className="leg-dot" style={{ background: BANKS[1].color }} /> HDFC Bank Statement</span>
        {roles.filter(r => r.key !== 'bank_statement').map((role, i) => <span key={role.key}><i className="leg-dot" style={{ background: segColor(role, i) }} /> {shortName(role.label, role.key)}</span>)}
        <span><i className="leg-bar" style={{ background: SOA_COLORS.tmb }} /> TMB Statement of Account</span>
        <span><i className="leg-bar" style={{ background: SOA_COLORS.hdfc }} /> HDFC Statement of Account</span>
        <span className="leg-note">Bars mark Statement of Account files</span>
        <span><i className="sun-box" /> Sunday</span>
      </div>

      {(uploadLog.length > 0 || reconciling || (uploadedCount > 0 && !uploading) || tallyUploadMessage || tallyUploadError) && (
        <div className="track-status">
          {tallyUploadMessage && <div className="notice success" role="status">{tallyUploadMessage}</div>}
          {tallyUploadError && <div className="notice error" role="alert">{tallyUploadError}</div>}
          {uploadLog.length > 0 && (
            <ul className="upload-log" aria-live="polite">
              {uploadLog.map(item => (
                <li key={item.id} className={`log-${item.status}`}>
                  <span className="log-icon">{item.status === 'ok' ? '✓' : item.status === 'error' ? '✕' : '…'}</span>
                  <span className="log-name">{item.name}</span>
                  <span className="log-message">{item.message}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="track-status-row">
            {reconciling && <span>Reconciling the uploaded files…</span>}
            {can.reconcile && uploadedCount > 0 && (!result || reportStale) && !busy && !uploading && (
              <button type="button" className="primary" onClick={() => runReconcile('reconcile-four-files', false)}>Reconcile this date</button>
            )}
            {!allFilesUploaded && uploadedCount > 0 && !uploading && (
              <span>Not uploaded yet for {formatDay(reportDate, false)} (matches that need them show as Pending): {waitingFor.join(', ')}.</span>
            )}
          </div>
        </div>
      )}
      {!can.edit && <p className="track-note" style={{ marginTop: 12 }}>Your role can view reports but not upload files.</p>}
    </section>
  )
}
