import avensonsLogo from '../assets/avensons_logo.png'
import React, { useEffect, useRef, useState } from 'react'
import BankPage from '../modules/bank/BankPage'
import BooksPage from '../modules/books/BooksPage'
import SameRemarksPage from '../modules/remarks/SameRemarksPage'
import MismatchPage from '../modules/mismatch/MismatchPage'
import { MatchProvider, useMatch } from '../modules/matching/MatchContext'
import FlipPill from '../modules/matching/FlipPill'
import MatchDesk from '../modules/matching/MatchDesk'
import CarryPage from '../modules/carry/CarryPage'
import { NewlyMatchedPage, ReviewedPage } from '../modules/matched/ManualMatchPages'
import HoverTip from '../components/HoverTip'
import UploadTray from '../components/UploadTray'
import EditEntryDialog from '../components/EditEntryDialog'
import GlobalBar, { DateRangeButton, openFind } from '../components/GlobalBar'
import Icon, { MODULE_ICONS } from '../components/Icons'
import PendingChangesPopup from '../components/PendingChanges'
import ExcessPage from '../modules/excess/ExcessPage'
import NoResult from '../components/NoResult'
import PartialPage from '../modules/partial/PartialPage'
import UploadPage from '../modules/upload/UploadPage'
import AccountPage from '../modules/account/AccountPage'
import AuditPage from '../modules/audit/AuditPage'
import UsersPage from '../modules/users/UsersPage'
import { DateCtx } from './DateContext'
import { DATELESS_VIEWS, NAV } from './constants'
import { ReportProvider, useReport } from './ReportProvider'
import { useAuth } from '../auth/AuthProvider'
import { useSessionState } from '../lib/useSessionState'

// Pages that render without a saved report (their TMB / HDFC tables do not need one).
const PAGES_WITHOUT_REPORT = new Set(['carry', 'bank', 'books', 'collection', 'receipt', 'tally', 'remarks', 'mismatch', 'newmatch', 'reviewed'])
const BOOK_VIEWS = new Set(['books', 'collection', 'receipt', 'tally'])

export default function App() {
  return (
    <ReportProvider>
      <MatchProvider>
        <Shell />
      </MatchProvider>
    </ReportProvider>
  )
}

const ROLE_LABELS = { salesperson: 'Salesperson', manager: 'Manager', admin: 'Administrator' }

// One module's page (used full width, and as the left box of the compare view).
function ModuleView({ moduleKey, compare = false }) {
  const { can } = useAuth()
  const { result, restoring, rangeLoading, dateScoped, goUpload } = useReport()
  const needsReport = !PAGES_WITHOUT_REPORT.has(moduleKey) && !['upload', 'audit', 'users', 'account'].includes(moduleKey)
  if (needsReport && dateScoped !== false && !result) {
    return restoring || rangeLoading
      ? <section className="panel empty-state"><p className="helper">Loading…</p></section>
      : <NoResult onGo={goUpload} />
  }
  switch (moduleKey) {
    case 'upload': return <UploadPage />
    case 'carry': return <CarryPage />
    case 'books': case 'collection': case 'receipt': case 'tally': return <BooksPage openTab={moduleKey} />
    case 'remarks': return <SameRemarksPage />
    case 'newmatch': return <NewlyMatchedPage />
    case 'reviewed': return <ReviewedPage />
    case 'bank': return <BankPage compact={compare} />
    case 'partial': return <PartialPage />
    case 'excess': return <ExcessPage />
    case 'audit': return can.admin ? <AuditPage /> : null
    case 'users': return can.admin ? <UsersPage /> : null
    case 'account': return <AccountPage />
    default: return <MismatchPage />
  }
}

// Top bar: "Mismatched entries" plus the modules dragged here from the left rail. Picking a
// module shows it beside the mismatched entries; × takes it out of the bar.
function CompareTray() {
  const { view, compareKey, pinned, pinModule, unpinModule, openCompare, setView } = useReport()
  const [over, setOver] = useState(false)
  const accepts = e => Array.from(e.dataTransfer?.types || []).includes('text/brm-module')
  return (
    <nav className={`compare-tray ${over ? 'drop-over' : ''}`} aria-label="Compare"
      onDragOver={e => { if (accepts(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { if (!accepts(e)) return; e.preventDefault(); setOver(false); pinModule(e.dataTransfer.getData('text/brm-module')) }}>
      <FlipPill active={view === 'mismatch' && !compareKey} onOpen={() => setView('mismatch')} />
      {pinned.map(key => {
        const item = NAV.find(n => n.key === key)
        if (!item) return null
        return (
          <span key={key} className={`tray-chip ${compareKey === key ? 'active' : ''}`}>
            <button type="button" className="tray-open" onClick={() => openCompare(key)} title={`Compare ${item.label} with the mismatched entries`}>
              <Icon name={MODULE_ICONS[key]} size={16} /> {item.label} <span className="tray-vs">⇄</span>
            </button>
            <button type="button" className="tray-remove" aria-label={`Remove ${item.label} from the top bar`} onClick={() => unpinModule(key)}>×</button>
          </span>
        )
      })}
      <span className="tray-hint">{pinned.length ? 'Drop more modules here' : 'Drag a module here (e.g. Bank Statement) to compare'}</span>
    </nav>
  )
}

// Upload from anywhere: the files are compared with the bank statement, then the mismatches show.
function TopUpload() {
  const { processFiles, uploading, busy } = useReport()
  const input = useRef(null)
  return (
    <>
      <input ref={input} type="file" multiple accept=".csv,.xlsx,.xls" hidden onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; if (files.length) processFiles(files) }} />
      <button type="button" className="lime-btn top-upload" disabled={uploading || busy} onClick={() => input.current?.click()} title="Upload account book / ERP files and bank statements">
        <Icon name="upload" size={18} /> {uploading ? 'Uploading…' : 'Upload'}
      </button>
    </>
  )
}

// Avatar menu: who is signed in, account / admin pages, sign out.
function AccountMenu({ user, can, setView, logout }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const close = e => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    const esc = e => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', close); window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc) }
  }, [open])
  const name = user?.full_name || user?.username || ''
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || 'A'
  const go = key => { setView(key); setOpen(false) }
  return (
    <div className="menu-wrap" ref={box}>
      <button type="button" className="avatar" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)} title={name}>{initials}</button>
      {open && (
        <div className="menu-pop" role="menu">
          <div className="menu-who"><strong>{name}</strong><span>{ROLE_LABELS[user?.role] || user?.role}</span></div>
          <button type="button" role="menuitem" onClick={() => go('account')}><Icon name="settings" size={18} /> My account</button>
          {can.admin && <button type="button" role="menuitem" onClick={() => go('users')}><Icon name="users" size={18} /> Users</button>}
          {can.admin && <button type="button" role="menuitem" onClick={() => go('audit')}><Icon name="clipboard" size={18} /> Audit logs</button>}
          <button type="button" role="menuitem" className="menu-signout" onClick={logout}><Icon name="logout" size={18} /> Sign out</button>
        </div>
      )}
    </div>
  )
}

// Bell: what needs attention (files still missing for the date, unsaved changes, the last notice).
function Notifications({ uploadedCount, effectiveEdits, message, error, setView }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const close = e => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  const items = [
    uploadedCount < 4 && { key: 'files', text: `${uploadedCount} of 4 files uploaded for this date`, go: 'upload' },
    effectiveEdits.size > 0 && { key: 'edits', text: `${effectiveEdits.size} unsaved ${effectiveEdits.size === 1 ? 'change' : 'changes'} — press Save changes (Ctrl+S)` },
    error && { key: 'error', text: error, tone: 'bad' },
    message && { key: 'message', text: message },
  ].filter(Boolean)
  return (
    <div className="menu-wrap" ref={box}>
      <button type="button" className="round-btn" aria-label={`Notifications (${items.length})`} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="bell" />{items.length > 0 && <i className="bell-dot" />}
      </button>
      {open && (
        <div className="menu-pop notif-pop" role="dialog" aria-label="Notifications">
          <div className="menu-who"><strong>Notifications</strong></div>
          {!items.length && <p className="helper">Nothing needs attention.</p>}
          {items.map(item => (
            <button key={item.key} type="button" className={`notif-item ${item.tone || ''}`} onClick={() => { if (item.go) setView(item.go); setOpen(false) }}>{item.text}</button>
          ))}
        </div>
      )}
    </div>
  )
}

function Shell() {
  const { mode: matchMode, unseenCount } = useMatch()
  const matchFace = matchMode === 'matched' ? 'Matched' : 'Mismatched'
  const { user, logout, can } = useAuth()
  // Which table is on the left, per compared module: kept when leaving the page and coming back.
  const [swappedBy, setSwappedBy] = useSessionState('brm-compare-swapped', {})
  const [draggingPanel, setDraggingPanel] = useState('')
  const {
    reportDate,
    restoring,
    view,
    setView,
    uploading,
    message,
    error,
    result,
    editing,
    setEditing,
    editError,
    setEditError,
    uploadedCount,
    allFilesUploaded,
    busy,
    reportStale,
    stageEdit,
    counts,
    rangeActive,
    selectedLocation,
    effectiveEdits,
    compareKey,
    locations,
    setSelectedLocation,
    dateScoped,
    missingRoles,
    ownFileMissing,
    allTotal,
  } = useReport()
  const compareSwapped = Boolean(swappedBy[compareKey])
  const setCompareSwapped = update => setSwappedBy(prev => ({ ...prev, [compareKey]: typeof update === 'function' ? update(Boolean(prev[compareKey])) : update }))

  function startPanelDrag(panel, event) {
    event.dataTransfer.setData('text/brm-panel', panel)
    event.dataTransfer.effectAllowed = 'move'
    setDraggingPanel(panel)
  }
  function acceptPanelDrop(event) {
    if (Array.from(event.dataTransfer?.types || []).includes('text/brm-panel')) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
    }
  }
  function dropPanel(target, event) {
    const source = event.dataTransfer.getData('text/brm-panel')
    if (!source) return
    event.preventDefault()
    if (source !== target) setCompareSwapped(value => !value)
    setDraggingPanel('')
  }
  const modulePanel = (
    <section key="module" className={`compare-box ${draggingPanel === 'module' ? 'is-dragging' : ''} ${draggingPanel && draggingPanel !== 'module' ? 'can-drop' : ''}`} aria-label={NAV.find(n => n.key === compareKey)?.label}
      onDragOver={acceptPanelDrop} onDrop={event => dropPanel('module', event)}>
      <div className="compare-box-head">
        <span><Icon name={MODULE_ICONS[compareKey]} size={18} /> {NAV.find(n => n.key === compareKey)?.label}</span>
        <div className="compare-head-actions">
          <button type="button" className="link-btn" onClick={() => setView(compareKey)}>Open full page</button>
          <span className="compare-drag-handle" draggable onDragStart={event => startPanelDrag('module', event)} onDragEnd={() => setDraggingPanel('')}
            title="Drag this table left or right" aria-label="Drag module table">⠿</span>
        </div>
      </div>
      <div className="compare-scroll"><ModuleView moduleKey={compareKey} compare /></div>
    </section>
  )
  const mismatchPanel = (
    <section key="mismatch" className={`compare-box questions face-${matchMode === 'matched' ? 'matched' : 'mismatched'} ${draggingPanel === 'mismatch' ? 'is-dragging' : ''} ${draggingPanel && draggingPanel !== 'mismatch' ? 'can-drop' : ''}`} aria-label="Mismatched entries"
      onDragOver={acceptPanelDrop} onDrop={event => dropPanel('mismatch', event)}>
      <div className="compare-box-head">
        <span><Icon name="layers" size={18} /> Mismatched</span>
        <span className="compare-drag-handle" draggable onDragStart={event => startPanelDrag('mismatch', event)} onDragEnd={() => setDraggingPanel('')}
          title="Drag this table left or right" aria-label="Drag mismatched table">⠿</span>
      </div>
      <div className="compare-scroll"><MismatchPage compact /></div>
    </section>
  )
  // Admin / account pages are not about one report date: no date filter or report notices there.
  const adminView = DATELESS_VIEWS.has(view) && view !== 'upload'
  // An admin-only page opened from a bookmark by a non-admin goes back to Upload.
  useEffect(() => {
    if (NAV.find(n => n.key === view)?.admin && !can.admin) setView('upload')
  }, [view, can.admin, setView])
  return (
    <DateCtx.Provider value={reportDate}>
    <div className="ui app-frame">
      <header className="topbar">
        <button type="button" className="brand" onClick={() => setView('mismatch')} aria-label="Avensons Bank Reconciliation — mismatched entries">
          <img className="brand-logo" src={avensonsLogo} alt="" />
          <span className="brand-text">
            <strong>Avensons</strong>
            <span>Bank Reconciliation</span>
          </span>
        </button>
        <CompareTray />
        <div className="top-actions">
          {can.edit && <TopUpload />}
          <button type="button" className="round-btn" aria-label="Search this page (Ctrl+F)" title="Search (Ctrl+F)" onClick={openFind}><Icon name="search" /></button>
          <Notifications uploadedCount={uploadedCount} effectiveEdits={effectiveEdits} message={message} error={error} setView={setView} />
          <AccountMenu user={user} can={can} setView={setView} logout={logout} />
        </div>
      </header>

      <div className="frame-body">
        <aside className="rail" aria-label="Modules — drag one to the top bar to compare it with the mismatched entries">
          {NAV.filter(item => !item.hidden && !item.home && (!item.admin || can.admin)).map(item => (
            <button key={item.key} type="button" draggable
              className={`rail-btn ${(view === item.key || (item.key === 'books' && BOOK_VIEWS.has(view))) && !compareKey ? 'active' : ''} ${compareKey === item.key ? 'comparing' : ''}`}
              onClick={() => setView(item.key)}
              onDragStart={e => { e.dataTransfer.setData('text/brm-module', item.key); e.dataTransfer.effectAllowed = 'copy' }}
              title={`${item.label} — click to open, drag to the top bar to compare`} aria-label={item.label}
              aria-current={view === item.key && !compareKey ? 'page' : undefined}>
              <Icon name={MODULE_ICONS[item.key]} />
              <span className="rail-label">{item.label}</span>
              {item.key === 'newmatch' && unseenCount > 0 && view !== 'newmatch' && <i className="rail-dot" aria-label={`${unseenCount} new`} />}
              {(() => { const n = item.key === 'carry' ? allTotal : item.key === 'books' ? (counts.collection || 0) + (counts.receipt || 0) : counts[item.key]; return n ? <i className={`rail-count ${item.key === 'carry' ? 'alert' : ''}`}>{n > 99 ? '99+' : n}</i> : null })()}
            </button>
          ))}
          <span className="rail-spacer" />
          <div className={`rail-files ${allFilesUploaded ? 'complete' : ''}`} title={`${uploadedCount} of 4 files ready for this date`}><span className="rail-files-count">{uploadedCount}/4</span><span className="rail-label">Files ready</span></div>
          <button type="button" className={`rail-btn ${view === 'account' ? 'active' : ''}`} onClick={() => setView('account')} title="My account" aria-label="My account"><Icon name="settings" /><span className="rail-label">My account</span></button>
        </aside>

      <main className="page">
        <header className="header simple-header">
          <div className="header-copy">
            <h1>{compareKey ? `${NAV.find(n => n.key === compareKey)?.label} ⇄ ${matchFace}` : view === 'mismatch' ? `${matchFace} Entries` : BOOK_VIEWS.has(view) ? 'Books' : NAV.find(n => n.key === view)?.label}</h1>
          </div>
          {!adminView && (
            <div className="header-right">
              {compareKey ? <DateRangeButton singlePill calendarStrip /> : <DateRangeButton singlePill />}
              {locations.length > 0 && (
                <label className={`pill-select location-pill ${selectedLocation ? 'active' : ''}`}>
                  <Icon name="pin" size={17} />
                  <select value={selectedLocation} onChange={e => setSelectedLocation(e.target.value)} aria-label="Location">
                    <option value="">All locations</option>
                    {locations.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                  <Icon name="chevron" size={16} className="pill-caret" />
                </label>
              )}
            </div>
          )}
        </header>
        <GlobalBar minimal />

        {!rangeActive && reportStale && dateScoped && !uploading && !busy && view !== 'mismatch' && !compareKey && <div className="notice warn slim">The files changed since this report was built — it rebuilds automatically.</div>}
        {message && <div key={message} className="toast success" role="status">{message}</div>}
        {error && <div className="notice error">{error}</div>}

        {compareKey ? (
          compareKey === 'bank' ? <MatchDesk /> : <div className="compare-grid">
            {compareSwapped ? [modulePanel, mismatchPanel] : [mismatchPanel, modulePanel]}
          </div>
        ) : view === 'mismatch' ? <MismatchPage /> : (
          <>
            {dateScoped && view !== 'carry' && result && !restoring && ownFileMissing && (
              <div className="notice warn slim">No {ownFileMissing} for this date yet.</div>
            )}
            {dateScoped && view !== 'carry' && result && !restoring && !ownFileMissing && missingRoles.length > 0 && (
              <div className="notice slim muted-notice">Waiting for: {(result.pending?.missing_labels || []).join(', ')}.</div>
            )}
            <ModuleView moduleKey={view} />
          </>
        )}

        {editing && <EditEntryDialog row={editing} error={editError} onApply={stageEdit} onClose={() => { setEditing(null); setEditError('') }} />}
        <PendingChangesPopup />

        <footer>Avensons Bank Reconciliation</footer>
      </main>
      </div>
      <HoverTip />
      <UploadTray />
    </div>
    </DateCtx.Provider>
  )
}
