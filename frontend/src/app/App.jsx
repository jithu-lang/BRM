import React, { useEffect, useRef, useState } from 'react'
import BankPage from '../modules/bank/BankPage'
import CollectionPage from '../modules/collection/CollectionPage'
import ReceiptPage from '../modules/receipt/ReceiptPage'
import TallyPage from '../modules/tally/TallyPage'
import SameRemarksPage from '../modules/remarks/SameRemarksPage'
import DateFilter from '../components/DateFilter'
import EditEntryDialog from '../components/EditEntryDialog'
import GlobalBar, { openFind } from '../components/GlobalBar'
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
import { formatDay, formatStamp } from '../lib/dates'
import { useAuth } from '../auth/AuthProvider'

// Pages that render without a saved report (their TMB / HDFC tables do not need one).
const PAGES_WITHOUT_REPORT = new Set(['carry', 'bank', 'receipt', 'tally', 'remarks'])

export default function App() {
  return (
    <ReportProvider>
      <Shell />
    </ReportProvider>
  )
}

const ROLE_LABELS = { salesperson: 'Salesperson', manager: 'Manager', admin: 'Administrator' }

// Top navigation: the working modules as pills (short names). Admin pages live in the rail and the
// account menu. Breadcrumb groups follow the same split.
const TOP_LABELS = {
  upload: 'Uploads', collection: 'Collections', receipt: 'Receipts', bank: 'Bank Statement', tally: 'Tally',
  remarks: 'Same Remarks', partial: 'Partially Paid', excess: 'Excess',
}
const SECTION = {
  upload: 'Uploads', collection: 'Reconciliation', receipt: 'Reconciliation', bank: 'Reconciliation', tally: 'Reconciliation',
  remarks: 'Reconciliation', partial: 'Exceptions', excess: 'Exceptions', audit: 'Administration', users: 'Administration', account: 'Account',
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
const SUBTITLES = {
  upload: 'Upload any of the source documents. Each one is shown under its own category.',
  receipt: 'Receipt register entries with their food collection and bank matching details.',
  audit: 'Who did what and when: sign-ins, uploads, reconciliations, corrections and admin changes.',
  users: 'Create accounts, set roles and reset passwords.',
  account: 'Your profile, password and signed-in devices.',
  tally: 'Tally Cheque in Hand receipts matched to the bank statement, with their collection number or BRT.',
  remarks: 'Bank lines that share the same Remarks: review them, map them by hand and give each a unique id.',
}

function Shell() {
  const { user, logout, can } = useAuth()
  const {
    reportDate,
    dates,
    restoring,
    reconciledAt,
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
    changeDate,
    stageEdit,
    counts,
    rangeActive,
    rangeDates,
    rangeLoading,
    selectedLocation,
    effectiveEdits,
    goUpload,
    dateScoped,
    missingRoles,
    ownFileMissing,
  } = useReport()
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
        <button type="button" className="brand" onClick={() => setView('upload')} aria-label="Avensons Bank Reconciliation — Uploads">
          <span className="brand-logo" aria-hidden="true"><i /><i /></span>
          <span className="brand-text"><strong>AVENSONS</strong><span>Bank Reconciliation</span></span>
        </button>
        <nav className="top-nav" aria-label="Modules">
          {NAV.filter(item => TOP_LABELS[item.key]).map(item => (
            <button key={item.key} type="button" className={`top-pill ${view === item.key ? 'active' : ''}`} aria-current={view === item.key ? 'page' : undefined} onClick={() => setView(item.key)}>
              {TOP_LABELS[item.key]}
              {counts[item.key] !== undefined && counts[item.key] !== null && <span className="pill-count">{counts[item.key].toLocaleString('en-IN')}</span>}
            </button>
          ))}
        </nav>
        <div className="top-actions">
          <button type="button" className="round-btn" aria-label="Search this page (Ctrl+F)" title="Search (Ctrl+F)" onClick={openFind}><Icon name="search" /></button>
          <Notifications uploadedCount={uploadedCount} effectiveEdits={effectiveEdits} message={message} error={error} setView={setView} />
          <AccountMenu user={user} can={can} setView={setView} logout={logout} />
        </div>
      </header>

      <div className="frame-body">
        <aside className="rail" aria-label="Modules">
          {NAV.filter(item => !item.hidden && (!item.admin || can.admin)).map(item => (
            <button key={item.key} type="button" className={`rail-btn ${view === item.key ? 'active' : ''}`} onClick={() => setView(item.key)}
              title={item.label} aria-label={item.label} aria-current={view === item.key ? 'page' : undefined}>
              <Icon name={MODULE_ICONS[item.key]} />
              <span className="rail-label">{item.label}</span>
              {item.key === 'carry' && counts.carry > 0 && <i className="rail-dot" />}
            </button>
          ))}
          <span className="rail-spacer" />
          <div className={`rail-files ${allFilesUploaded ? 'complete' : ''}`} title={`${uploadedCount} of 4 files ready for this date`}><span className="rail-files-count">{uploadedCount}/4</span><span className="rail-label">Files ready</span></div>
          <button type="button" className={`rail-btn ${view === 'account' ? 'active' : ''}`} onClick={() => setView('account')} title="My account" aria-label="My account"><Icon name="settings" /><span className="rail-label">My account</span></button>
        </aside>

      <main className="page">
        <nav className="crumbs" aria-label="Breadcrumb">
          <button type="button" onClick={() => setView('upload')} aria-label="Home"><Icon name="home" size={16} /></button>
          <Icon name="chevronRight" size={14} />
          <span>{SECTION[view] || 'Reconciliation'}</span>
          <Icon name="chevronRight" size={14} />
          <span aria-current="page">{NAV.find(n => n.key === view)?.label}</span>
        </nav>
        <header className="header">
          <div className="header-copy">
            <h1>{NAV.find(n => n.key === view)?.label}</h1>
            <p className="subtitle">{SUBTITLES[view] ? SUBTITLES[view] : 'Results of the latest reconciliation run.'}</p>
          </div>
          {!adminView && (
            <div className="header-right">
              <div className={`page-date ${rangeActive ? 'range' : ''}`} aria-live="polite">
                <span className="page-date-day">
                  {rangeActive ? `${formatDay(rangeDates[0], false)} – ${formatDay(rangeDates[rangeDates.length - 1], false)}` : formatDay(reportDate)}
                </span>
                <span className="page-date-meta">
                  {rangeActive
                    ? (rangeLoading ? 'Loading the selected dates…' : `${rangeDates.length} report dates together`)
                    : restoring ? 'Loading saved data…' : result ? `Report saved${reconciledAt ? ` · reconciled ${formatStamp(reconciledAt)}` : ''}` : uploadedCount ? 'Uploads stored · not reconciled yet' : 'No uploads for this date'}
                  {selectedLocation ? ` · ${selectedLocation} only` : ''}
                </span>
              </div>
              <div className={`upload-counter ${allFilesUploaded ? 'complete' : ''}`}>{uploadedCount} / 4 files ready</div>
            </div>
          )}
        </header>

        {!adminView && (
          <GlobalBar showDates={view !== 'upload'}
            dateControl={<DateFilter date={reportDate} onChange={changeDate} dates={dates} />} />
        )}

        {!rangeActive && reportStale && dateScoped && !uploading && !busy && <div className="notice warn">The saved report was built from different files than the ones now stored for this date. Drop the files again to rebuild it.</div>}

        {dateScoped && result && !restoring && ownFileMissing && (
          <div className="notice warn">No {ownFileMissing} has been uploaded for this date, so this module is empty. Upload it on the Upload Files page.</div>
        )}
        {dateScoped && result && !restoring && !ownFileMissing && missingRoles.length > 0 && (
          <div className="notice warn">Showing the files uploaded so far. Waiting for: {(result.pending?.missing_labels || []).join(', ')}. Entries that need {(result.pending?.missing_labels || []).length === 1 ? 'it' : 'them'} show as Pending until {(result.pending?.missing_labels || []).length === 1 ? 'it is' : 'they are'} uploaded.</div>
        )}

        {message && <div className="notice success">{message}</div>}
        {error && <div className="notice error">{error}</div>}
        {view === 'upload' && <UploadPage />}

        {/* Bank Statement and Receipt Details also show the TMB / HDFC documents, which need no report. */}
        {dateScoped && !PAGES_WITHOUT_REPORT.has(view) && !result && (restoring || rangeLoading ? <section className="panel empty-state"><p className="helper">Loading saved report…</p></section> : <NoResult onGo={goUpload} />)}

        {view === 'collection' && result && <CollectionPage />}

        {view === 'receipt' && <ReceiptPage />}
        {view === 'tally' && <TallyPage />}
        {view === 'remarks' && <SameRemarksPage />}

        {view === 'bank' && <BankPage />}

        {view === 'partial' && result && <PartialPage />}

        {view === 'excess' && result && <ExcessPage />}

        {view === 'audit' && can.admin && <AuditPage />}

        {view === 'users' && can.admin && <UsersPage />}

        {view === 'account' && <AccountPage />}

        {editing && <EditEntryDialog row={editing} error={editError} onApply={stageEdit} onClose={() => { setEditing(null); setEditError('') }} />}
        <PendingChangesPopup />

        <footer>Avensons Bank Reconciliation · Four-source reconciliation</footer>
      </main>
      </div>
    </div>
    </DateCtx.Provider>
  )
}
