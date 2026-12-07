import React, { useEffect } from 'react'
import BankPage from '../modules/bank/BankPage'
import CarryForwardPage from '../modules/carryForward/CarryForwardPage'
import CollectionPage from '../modules/collection/CollectionPage'
import DateFilter from '../components/DateFilter'
import EditEntryDialog from '../components/EditEntryDialog'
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
import { safeNumber } from '../lib/format'
import { useAuth } from '../auth/AuthProvider'

export default function App() {
  return (
    <ReportProvider>
      <Shell />
    </ReportProvider>
  )
}

const ROLE_LABELS = { viewer: 'Viewer', accountant: 'Accountant', admin: 'Administrator' }
const SUBTITLES = {
  upload: 'Upload any of the source documents. Each one is shown under its own category.',
  audit: 'Who did what and when: sign-ins, uploads, reconciliations, corrections and admin changes.',
  users: 'Create accounts, set roles and reset passwords.',
  account: 'Your profile, password and signed-in devices.',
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
    debugInfo,
    result,
    editing,
    setEditing,
    editSaving,
    editError,
    setEditError,
    allCarry,
    allCarryLoading,
    carryAllScope,
    uploadedCount,
    allFilesUploaded,
    busy,
    reportStale,
    changeDate,
    saveEdit,
    allTotal,
    counts,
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
    <div className="shell">
      <aside className="sidebar" aria-label="Modules">
        <div className="side-brand">
          <div className="brand-mark">A</div>
          <div><strong>Avensons</strong><span>Bank Reconciliation</span></div>
        </div>
        <nav className="side-nav">
          {NAV.filter(item => !item.hidden && (!item.admin || can.admin)).map(item => (
            <button key={item.key} className={`side-item ${view === item.key ? 'active' : ''}`} onClick={() => setView(item.key)}>
              <span className="side-icon">{item.icon}</span>
              <span className="side-label">{item.label}</span>
              {counts[item.key] !== undefined && counts[item.key] !== null && (
                <span className={`side-count ${item.key === 'carry' && counts.carry > 0 ? 'alert' : ''}`}>{counts[item.key].toLocaleString('en-IN')}</span>
              )}
            </button>
          ))}
        </nav>
        <div className={`side-foot ${allFilesUploaded ? 'complete' : ''}`}>{uploadedCount} / 4 files ready</div>
        <div className="side-user">
          <button type="button" className={`side-user-name ${view === 'account' ? 'active' : ''}`} onClick={() => setView('account')} title="My account">
            <strong>{user?.full_name || user?.username}</strong>
            <span>{ROLE_LABELS[user?.role] || user?.role}</span>
          </button>
          <button type="button" className="side-signout" onClick={logout}>Sign out</button>
        </div>
      </aside>

      <main className="page">
        <header className="header">
          <div className="header-copy">
            <p className="eyebrow">AVENSONS · FINANCE MODULE</p>
            <h1>{NAV.find(n => n.key === view)?.label}</h1>
            <p className="subtitle">{SUBTITLES[view] ? SUBTITLES[view] : carryAllScope ? 'Unmatched entries of every report date, checked against every uploaded bank statement and challan.' : 'Results of the latest reconciliation run.'}</p>
          </div>
          {!adminView && (
            <div className="header-right">
              <DateFilter date={reportDate} onChange={changeDate} dates={dates} />
              <div className={`upload-counter ${allFilesUploaded ? 'complete' : ''}`}>{uploadedCount} / 4 files ready</div>
            </div>
          )}
        </header>

        {!adminView && <div className="page-date" aria-live="polite">
          <span className="page-date-day">{carryAllScope ? 'All report dates' : formatDay(reportDate)}</span>
          <span className="page-date-meta">
            {carryAllScope
              ? (allCarry ? `${allTotal.toLocaleString('en-IN')} carry forward ${allTotal === 1 ? 'entry' : 'entries'} across ${safeNumber(allCarry.summary?.dates)} ${safeNumber(allCarry.summary?.dates) === 1 ? 'date' : 'dates'}${allCarry.summary?.last_rerun_all_at ? ` · last Rerun all ${formatStamp(allCarry.summary.last_rerun_all_at)}` : ''}` : allCarryLoading ? 'Loading carry forward entries…' : '')
              : restoring ? 'Loading saved data…' : result ? `Report saved${reconciledAt ? ` · reconciled ${formatStamp(reconciledAt)}` : ''}` : uploadedCount ? 'Uploads stored · not reconciled yet' : 'No uploads for this date'}
          </span>
        </div>}
        {reportStale && dateScoped && !uploading && !busy && <div className="notice warn">The saved report was built from different files than the ones now stored for this date. Drop the files again to rebuild it.</div>}

        {dateScoped && result && !restoring && ownFileMissing && (
          <div className="notice warn">No {ownFileMissing} has been uploaded for this date, so this module is empty. Upload it on the Upload Files page.</div>
        )}
        {dateScoped && result && !restoring && !ownFileMissing && missingRoles.length > 0 && (
          <div className="notice warn">Showing the files uploaded so far. Waiting for: {(result.pending?.missing_labels || []).join(', ')}. Entries that need {(result.pending?.missing_labels || []).length === 1 ? 'it' : 'them'} show as Pending until {(result.pending?.missing_labels || []).length === 1 ? 'it is' : 'they are'} uploaded.</div>
        )}

        {message && <div className="notice success">{message}</div>}
        {error && <div className="notice error">{error}</div>}
        {debugInfo && (
          <details className="debug-panel" open>
            <summary>API Debug Details</summary>
            <pre>{JSON.stringify(debugInfo, null, 2)}</pre>
          </details>
        )}

        {view === 'upload' && <UploadPage />}

        {dateScoped && view !== 'carry' && !result && (restoring ? <section className="panel empty-state"><p className="helper">Loading saved report…</p></section> : <NoResult onGo={goUpload} />)}

        {view === 'collection' && result && <CollectionPage />}

        {view === 'bank' && result && <BankPage />}

        {view === 'carry' && <CarryForwardPage />}

        {view === 'partial' && result && <PartialPage />}

        {view === 'excess' && result && <ExcessPage />}

        {view === 'audit' && can.admin && <AuditPage />}

        {view === 'users' && can.admin && <UsersPage />}

        {view === 'account' && <AccountPage />}

        {editing && <EditEntryDialog row={editing} saving={editSaving} error={editError} onSave={saveEdit} onClose={() => { setEditing(null); setEditError('') }} />}

        <footer>Avensons Bank Reconciliation · Four-source reconciliation</footer>
      </main>
    </div>
    </DateCtx.Provider>
  )
}
