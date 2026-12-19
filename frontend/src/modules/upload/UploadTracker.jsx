import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { API_BASE, apiFetch } from '../../api/client'
import { FILE_ROLES } from '../../app/constants'
import { formatDay } from '../../lib/dates'

const NO_UPLOAD_COLOR = '#E5E9E7'

/* ---------------------------------------------------------------------------
   Upload tracker (Upload Files page): ONE row for the whole month, one ring per day.
   The two bars under a ring are the bank statements (TMB, HDFC). The ring's segments are the other
   files: Food collection, Challan, Receipt, TMB Statement of Account, HDFC Statement of Account.
   A segment / bar uses the file's colour when uploaded and light grey when missing (red when a past
   working day has no files); the centre shows how many ring files are in. Sundays are shaded out.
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
.track-title h2 { margin: 0 12px 0 0; font-size: 17px; color: var(--brand); }
.track-btn { min-width: 0; padding: 4px 11px; border: 1px solid #d5dbe5; border-radius: 8px; background: #fff; color: #51657b; font: inherit; font-size: 13px; line-height: 1.4; cursor: pointer; }
.track-btn:hover { background: #f3f6fb; }
.track-location { display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px; background: #e9f7f0; color: #17795a; font-size: 12.5px; font-weight: 700; }
.track-select { border: 1px solid #d5dbe5; border-radius: 8px; padding: 5px 10px; font: inherit; font-size: 13px; background: #fff; color: #334; }
.track-note { margin: 0 0 14px; padding: 8px 12px; border-radius: 8px; background: #fff7e0; color: #7a5a00; font-size: 12px; }

/* Day row */
.track-scroll { overflow-x: auto; padding: 16px 0 2px; transition: opacity .15s; }
.track-scroll.is-loading { opacity: .5; }
.track-row { display: grid; grid-template-columns: repeat(var(--n, 30), minmax(30px, 1fr)); gap: 3px; min-width: max-content; width: 100%; }
.track-cell { position: relative; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 8px 0 10px; border: 0; border-radius: 10px; background: none; font: inherit; cursor: pointer; }
.track-cell:hover { background: #f3f6fb; }
.track-cell:focus-visible { outline: 0; box-shadow: 0 0 0 3px rgba(67, 138, 121, .3); }
.track-cell.in-range { background: #f0f9f3; }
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
.bank-bars i { flex: 1; height: 5px; border-radius: 2px; background: ${NO_UPLOAD_COLOR}; }
.bank-spacer { display: block; height: 5px; margin-top: 5px; }
.leg-note { color: #8a95a5; }
.leg-rect { display: inline-block; width: 14px; height: 7px; border-radius: 2px; }
.sun-box { display: inline-block; width: 22px; height: 22px; margin: 4px 0; border-radius: 4px; border: 1px solid #d3d8e0; box-sizing: border-box;
  background: ${NO_UPLOAD_COLOR}; }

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

const pad2 = n => String(n).padStart(2, '0')
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` }
const addDaysIso = (iso, n) => { const d = new Date(`${iso}T00:00:00`); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` }
const minIso = (a, b) => (a < b ? a : b)
const isSunday = iso => new Date(`${iso}T00:00:00`).getDay() === 0
const SEG_COLORS = { bank_statement: '#8BAED9', collection_sheet: '#79BFAE', challan_statement: '#E8C77B', cig_receipt_sheet: '#B3A1D6', tmb_soa: '#9589CC', hdfc_soa: '#D99AB5' }
// Ring segments: every file except the bank statements (those are the bars).
const RING_KEYS = ['collection_sheet', 'challan_statement', 'cig_receipt_sheet', 'tmb_soa', 'hdfc_soa']
const BANKS = [{ key: 'tmb', label: 'TMB', color: '#E8A58D' }, { key: 'hdfc', label: 'HDFC', color: '#A9C58E' }]
const BANK_STMT_FALLBACK = SEG_COLORS.bank_statement // a Bank Statement that isn't tagged TMB or HDFC
const FALLBACK_COLORS = ['#8BAED9', '#79BFAE', '#E8C77B', '#B3A1D6']
const segColor = (role, i) => SEG_COLORS[role.key] || FALLBACK_COLORS[i % FALLBACK_COLORS.length]
const ROLE_NAMES = { bank_statement: 'Bank Statement', collection_sheet: 'Food Collection File', challan_statement: 'Challan File', cig_receipt_sheet: 'Receipt File', tmb_soa: 'TMB Statement of Account', hdfc_soa: 'HDFC Statement of Account' }
const shortName = (label, key) => ROLE_NAMES[key] || label

// One arc of a ring (segment i starts at 12 o'clock and runs clockwise), with a small gap between segments.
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
        ? <path key={i} d={arcPath(i, n, 15, 15, 11.5)} className="ring-seg" stroke={missed ? '#f19a9a' : NO_UPLOAD_COLOR} />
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
    rangeDates,
    rangeSpan,
    changeDate,
    uploading,
    dataVersion,
    selectedLocation: location, // set in the global location bar
    uploadedFiles, uploadedCount, allFilesUploaded, reconciling, result, reportStale, busy,
    processFiles, runReconcile,
  } = useReport()
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const uploadDisabled = !can.edit || uploading || busy
  const takeFiles = list => { const files = Array.from(list || []); if (files.length && !uploadDisabled) processFiles(files) }
  const dropHandlers = can.edit ? {
    onDragEnter: e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current += 1; setDragging(true) },
    onDragOver: e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = uploadDisabled ? 'none' : 'copy' },
    onDragLeave: e => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) },
    onDrop: e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDragging(false); takeFiles(e.dataTransfer.files) },
  } : {}
  const waitingFor = FILE_ROLES.filter(role => role.key !== 'bank_statement' && !uploadedFiles[role.key]).map(role => role.label)
  if (!uploadedFiles.bank_statement) waitingFor.unshift('TMB or HDFC Bank Statement')

  const [focusTick, setFocusTick] = useState(0)
  const [track, setTrack] = useState({ roles: [], days: [], loading: true, failed: false })

  const month = (reportDate || todayIso()).slice(0, 7) // the month of the global date
  const [year, mon] = month.split('-').map(Number)
  // The tracker follows the global date: a date range chosen at the top shows exactly those days
  // (across months too); one date shows its whole month.
  const sortedRange = useMemo(() => (rangeDates && rangeDates.length > 1 ? [...rangeDates].sort() : []), [rangeDates])
  // Every day from the first to the last day picked (not only the days that already have reports).
  const rangeFirst = sortedRange.length ? (rangeSpan?.start || sortedRange[0]) : ''
  const rangeLast = sortedRange.length ? (rangeSpan?.end || sortedRange[sortedRange.length - 1]) : ''
  const rangeSet = useMemo(() => {
    const all = new Set()
    for (let d = rangeFirst; d && d <= rangeLast && all.size < 400; d = addDaysIso(d, 1)) all.add(d)
    return all
  }, [rangeFirst, rangeLast])
  const span = rangeFirst
    ? { first: rangeFirst, last: rangeLast }
    : { first: `${month}-01`, last: `${month}-${pad2(new Date(year, mon, 0).getDate())}` }
  const spanLabel = rangeFirst
    ? `${formatDay(rangeFirst, false)} – ${formatDay(rangeLast, false)} · ${rangeSet.size} days`
    : new Date(year, mon - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })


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
    setTrack(t => ({ ...t, loading: true, failed: false }))
    lastFetch.current = Date.now()
    // The status endpoint takes at most 31 days: a longer range is read in 31-day pieces.
    const pieces = []
    for (let from = span.first; from <= span.last;) {
      const to = minIso(addDaysIso(from, 30), span.last)
      pieces.push([from, to])
      from = addDaysIso(to, 1)
    }
    const where = location ? `&location=${encodeURIComponent(location)}` : ''
    Promise.all(pieces.map(([a, b]) => apiGet(`/api/bank-reconciliation/upload-status?start=${a}&end=${b}${where}`, controller.signal)))
      .then(parts => {
        setTrack({ roles: parts[0]?.roles || [], days: parts.flatMap(part => part.days || []), loading: false, failed: false })
      })
      .catch(error => { if (error?.name !== 'AbortError') setTrack(t => ({ ...t, loading: false, failed: error?.status || true })) })
    return () => controller.abort()
  }, [span.first, span.last, location, dataVersion, uploading, focusTick])

  const { days } = track
  const roles = RING_KEYS.map(key => ({ key, label: ROLE_NAMES[key] }))
  const nowIso = todayIso()

  return (
    <section className="dash-track" aria-label="Upload tracker" {...dropHandlers}>
      <style>{TRACKER_CSS}</style>
      {dragging && <div className={`track-drop-overlay${uploadDisabled ? ' busy' : ''}`}>{uploadDisabled ? 'Please wait — an upload or reconcile is running' : 'Drop the files to upload'}</div>}
      <div className="track-top">
        <div className="track-title">
          <h2>Upload tracker</h2>
          {/* the month of the date chosen at the top: change the date there */}
          <span className={`track-month${rangeFirst ? ' is-range' : ''}`}>{spanLabel}</span>
          {location && <span className="track-location" title="Change it in the location bar at the top">📍 {location}</span>}
        </div>
        <div className="track-upload">
          {can.edit && <>
            <label className="track-upload-btn" title="Every file goes here: bank statements, food collection, challan, receipts, TMB / HDFC Statements of Account and Tally workbooks · CSV, XLSX or XLS · any order">
              <input type="file" multiple accept=".csv,.xlsx,.xls" disabled={uploadDisabled}
                onChange={e => { const picked = e.target.files; takeFiles(picked); e.target.value = '' }} />
              <span aria-hidden="true">⬆</span>{uploading ? 'Uploading…' : reconciling ? 'Reconciling…' : 'Upload'}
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
            // Ring: the other files (food collection, challan, receipt, TMB / HDFC Statement of Account).
            const uploadedRole = key => (key === 'tmb_soa' ? docs.tmb?.receipt_uploaded : key === 'hdfc_soa' ? docs.hdfc?.receipt_uploaded : docs[key]?.uploaded)
            const fills = roles.map((r, i) => (uploadedRole(r.key) ? [segColor(r, i)] : []))
            const n = fills.filter(f => f.length).length
            // Bars: the bank statements. A statement not tagged TMB or HDFC lights both bars in the plain bank colour.
            const untagged = docs.bank_statement?.uploaded && !BANKS.some(bk => docs[bk.key]?.statement_uploaded)
            const bars = BANKS.map(bk => ({ ...bk, done: Boolean(docs[bk.key]?.statement_uploaded), color: docs[bk.key]?.statement_uploaded ? bk.color : untagged ? BANK_STMT_FALLBACK : null }))
            const barCount = bars.filter(x => x.color).length
            const total = n + barCount
            const state = total === 0 ? 'none' : (n === roles.length && barCount === bars.length ? 'full' : 'half')
            const missingNames = [...bars.filter(x => !x.color).map(x => `${x.label} Bank Statement`), ...roles.filter((r, i) => !fills[i].length).map(r => shortName(r.label, r.key))]
            const missed = !sunday && total === 0 && day.date < nowIso
            const label = sunday
              ? total === 0 ? `${dayLabel(day.date)}: Sunday, no files uploaded`
                : `${dayLabel(day.date)}: Sunday upload; ${barCount} bank statement and ${n} of ${roles.length} other files uploaded`
              : state === 'full' ? `${dayLabel(day.date)}: both bank statements and all ${roles.length} other files uploaded`
              : state === 'none' ? `${dayLabel(day.date)}: no files uploaded`
              : `${dayLabel(day.date)}: ${barCount} of ${bars.length} bank statements and ${n} of ${roles.length} other files uploaded. Missing ${missingNames.join(', ')}`
            return (
              <button key={day.date} type="button"
                className={`track-cell${sunday ? ' sun' : ''}${rangeSet.has(day.date) ? ' in-range' : ''}${day.date === reportDate ? ' selected' : ''}${day.date === nowIso ? ' today' : ''}`}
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
                    {bars.map(x => <i key={x.key} title={`${x.label} Bank Statement: ${x.done ? 'uploaded' : x.color ? 'a bank statement (bank not marked) is uploaded' : 'pending'}`} style={x.color ? { background: x.color } : undefined} />)}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      <div className="track-legend">
        <span><i className="leg-bar" style={{ background: BANKS[0].color }} /> TMB Bank Statement</span>
        <span><i className="leg-bar" style={{ background: BANKS[1].color }} /> HDFC Bank Statement</span>
        <span><i className="leg-bar" style={{ background: BANK_STMT_FALLBACK }} /> Bank Statement (bank not marked)</span>
        <span className="leg-note">Bars mark the bank statements · the ring, the other files:</span>
        {roles.map((role, i) => <span key={role.key}><i className="leg-dot" style={{ background: segColor(role, i) }} /> {shortName(role.label, role.key)}</span>)}
        <span><i className="sun-box" /> Sunday / No upload</span>
      </div>

      {/* Per-file upload progress is in the floating upload tray (bottom right). */}
      {(reconciling || (uploadedCount > 0 && !uploading)) && (
        <div className="track-status">
          <div className="track-status-row">
            {reconciling && <span>Matching with the bank statement…</span>}
            {can.reconcile && uploadedCount > 0 && (!result || reportStale) && !busy && !uploading && (
              <button type="button" className="primary" onClick={() => runReconcile('reconcile-four-files', false)}>Reconcile this date</button>
            )}
            {!allFilesUploaded && uploadedCount > 0 && !uploading && (
              <span>Still to upload for {formatDay(reportDate, false)}: {waitingFor.join(', ')}.</span>
            )}
          </div>
        </div>
      )}
      {!can.edit && <p className="track-note" style={{ marginTop: 12 }}>Your role can view reports but not upload files.</p>}
    </section>
  )
}
