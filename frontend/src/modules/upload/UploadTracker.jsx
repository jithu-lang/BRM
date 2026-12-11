import React, { useEffect, useRef, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { API_BASE, apiFetch } from '../../api/client'

/* ---------------------------------------------------------------------------
   Upload tracker (Upload Files page): ONE row for the whole month, one ring per day.
   Each ring is split into four 90° segments, one per document (Bank, Collection, Challan, Cigarette).
   A segment is coloured when that document is uploaded and light grey when it is missing (red when a past working day has no files);
   the centre shows how many of the four are in. Sundays are shaded out and not counted.
   Reloads by itself whenever the stored dates change (after an upload or delete).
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
.track-legend .sun-box { width: 12px; height: 12px; margin: 0; border-radius: 3px; }
@media print { .track-title button, .track-title select { display: none; } }

`

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad2 = n => String(n).padStart(2, '0')
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` }
const isSunday = iso => new Date(`${iso}T00:00:00`).getDay() === 0
const SEG_COLORS = { bank_statement: '#2f6fd0', collection_sheet: '#26a08b', challan_statement: '#e0a030', cig_receipt_sheet: '#8b6fc9' }
const RING_KEYS = ['bank_statement', 'collection_sheet', 'challan_statement', 'cig_receipt_sheet']
const BANKS = [{ key: 'tmb', label: 'TMB', color: '#e0592b' }, { key: 'hdfc', label: 'HDFC', color: '#5f9a1f' }]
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

export default function UploadTracker({ onDateSelect }) {
  const {
    reportDate,
    changeDate,
    dates,
    reconciledAt,
    uploading,
    selectedLocation: location,
    setSelectedLocation: setLocation
  } = useReport()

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
    const controller = new AbortController()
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
  }, [month, year, mon, location, dates, reconciledAt, uploading, focusTick])

  const { days } = track
  const roles = RING_KEYS.map(key => ({ key, label: ROLE_NAMES[key] }))
  const nowIso = todayIso()
  const thisYear = new Date().getFullYear()
  const years = []
  for (let y = Math.min(thisYear - 5, year); y <= Math.max(thisYear + 1, year); y += 1) years.push(y)
  const go = (y, m) => { const d = new Date(y, m - 1, 1); setPickedMonth(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`) }

  return (
    <section className="dash-track" aria-label="Upload tracker">
      <style>{TRACKER_CSS}</style>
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
            const label = sunday ? `${dayLabel(day.date)}: Sunday, not counted`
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
                {sunday ? <span className="sun-box" /> : <Ring fills={fills} count={n} missed={total === 0 && day.date < nowIso} />}
                {sunday ? <span className="bank-spacer" /> : (
                  <span className="bank-bars" aria-hidden="true">
                    {soa.map(x => <i key={x.key} title={`${x.label} Statement of Account: ${x.done ? 'uploaded' : 'pending'}`} style={x.done ? { background: x.color } : undefined} />)}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      <div className="track-legend">
        {roles.filter(r => r.key !== 'bank_statement').map((role, i) => <span key={role.key}><i className="leg-dot" style={{ background: segColor(role, i) }} /> {shortName(role.label, role.key)}</span>)}
        <span><i className="leg-dot" style={{ background: BANKS[0].color }} /> TMB</span>
        <span><i className="leg-dot" style={{ background: BANKS[1].color }} /> HDFC</span>
        <span className="leg-note">Two bars indicate Statement of Account</span>
        <span><i className="sun-box" /> Sunday</span>
      </div>
    </section>
  )
}
