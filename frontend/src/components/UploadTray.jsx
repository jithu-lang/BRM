import React, { useEffect, useRef, useState } from 'react'
import { useReport } from '../app/ReportProvider'
import { tipProps } from './HoverTip'

// Floating upload tray (bottom right): every file of the batch with its own progress, updated side
// by side while the files upload in parallel. The page underneath is refreshed once at the end.
// Closes by itself a few seconds after a batch without errors; stays open when something failed.
const ICON = { queued: '', checking: '', asking: '?', uploading: '', ok: '✓', error: '!', skipped: '↷' }
const AUTO_CLOSE_MS = 7000

function size(bytes) {
  const n = Number(bytes) || 0
  return n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

export default function UploadTray() {
  const { uploadQueue, closeUploadQueue } = useReport()
  const { items = [], phase, open, summary, matching } = uploadQueue
  const [collapsed, setCollapsed] = useState(false)
  const hovered = useRef(false)
  const failed = items.filter(item => item.status === 'error').length
  const done = items.filter(item => ['ok', 'error', 'skipped'].includes(item.status)).length

  useEffect(() => { if (phase === 'uploading') setCollapsed(false) }, [phase])
  useEffect(() => {
    if (phase !== 'done' || !open || failed) return undefined
    const timer = window.setInterval(() => { if (!hovered.current) { closeUploadQueue(); window.clearInterval(timer) } }, AUTO_CLOSE_MS)
    return () => window.clearInterval(timer)
  }, [phase, open, failed, closeUploadQueue])

  if (!open || !items.length) return null
  const pct = phase === 'done' ? 100 : Math.round((done / items.length) * (phase === 'matching' ? 100 : 92))
  const title = phase === 'uploading' ? `Uploading ${items.length} ${items.length === 1 ? 'file' : 'files'}`
    : phase === 'matching' ? 'Matching with the bank statement' : failed ? 'Upload finished with errors' : 'Upload complete'
  const sub = phase === 'uploading' ? `${done} of ${items.length} done` : phase === 'matching' ? (matching || '…') : summary

  return (
    <aside className={`upload-tray ${phase} ${collapsed ? 'collapsed' : ''}`} aria-live="polite" aria-label="Uploads"
      onMouseEnter={() => { hovered.current = true }} onMouseLeave={() => { hovered.current = false }}>
      <header>
        <span className={`tray-badge ${phase} ${failed ? 'bad' : ''}`}>{phase === 'done' ? (failed ? '!' : '✓') : <i className="spin" />}</span>
        <div className="tray-title"><strong>{title}</strong><span>{sub}</span></div>
        <button type="button" className="tray-icon-btn" aria-label={collapsed ? 'Show files' : 'Hide files'} onClick={() => setCollapsed(c => !c)}>{collapsed ? '▴' : '▾'}</button>
        {phase === 'done' && <button type="button" className="tray-icon-btn" aria-label="Close" onClick={closeUploadQueue}>×</button>}
      </header>
      <div className="tray-progress" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
      {!collapsed && (
        <ul className="tray-files">
          {items.map(item => (
            <li key={item.id} className={`tray-file ${item.status}`} {...tipProps(item.name, item.detail || item.message, item.status === 'error' ? 'bad' : item.status === 'ok' ? 'ok' : '')}>
              <span className="tf-icon">{ICON[item.status] || ''}{['checking', 'uploading', 'queued'].includes(item.status) && <i className="spin" />}</span>
              <span className="tf-main">
                <b>{item.name}</b>
                <small>{item.kind ? <em>{item.kind}</em> : null}{item.message}{!item.kind && item.status === 'queued' ? ` · ${size(item.size)}` : ''}</small>
                {['checking', 'uploading'].includes(item.status) && <span className="tf-bar"><i /></span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
