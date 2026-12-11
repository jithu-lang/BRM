import React, { useState } from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import { COLLECTION_COLUMNS_WITH_SALESMAN, CSV_COLUMNS, CSV_COLUMNS_WITH_SALESMAN } from '../../components/collectionColumns'
import { display, formatAmount } from '../../lib/format'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'

export default function CollectionPage() {
  const [showCarry, setShowCarry] = useState(false)
  const { can } = useAuth()
  const {
    details,
    rows,
    carryRows,
    dash,
    dashCarryCount,
    documentTotal,
    collectedTotal,
    collectionBalance,
    matchedBank,
    recon,
    reconciledBillCount,
    reconciledPct,
    carryTableColumns,
    busy,
    uploading,
    allFilesUploaded,
    rerunFilesUploaded,
    rerunning,
    rerunningAll,
    allTotal,
    runReconcile,
    rerunAll,
    lastEdit,
    redoEdit,
    editSaving,
    undoEdit,
    redoEditAction,
    deletingEntry,
    deleteEntry,
    setEditing,
  } = useReport()
  return (
    <>
      <section className="results-overview" aria-label="Reconciliation summary">
        <div className="overview-topline">
          <div>
            <span className="overview-kicker"><span className="live-dot" /> RECONCILIATION COMPLETE</span>
            <h2>Collection at a glance</h2>
            <p>A short summary of food collection bills and collected amounts.</p>
          </div>
          <div className="coverage-ring" style={{ '--coverage': `${reconciledPct}%` }} aria-label={`${reconciledPct.toFixed(1)} percent of documents reconciled`}>
            <div><strong>{reconciledPct.toFixed(0)}%</strong><span>reconciled</span></div>
          </div>
        </div>
        <div className="overview-metrics">
          <article className="metric-card metric-bills">
            <span className="metric-icon">▤</span>
            <span className="metric-label">Reconciled documents</span>
            <strong>{dash.documents.toLocaleString('en-IN')}</strong>
            <small>Documents in the table below</small>
          </article>
          <article className="metric-card metric-collected">
            <span className="metric-icon">✓</span>
            <span className="metric-label">Matched</span>
            <strong>{dash.matched.toLocaleString('en-IN')}</strong>
            <small>Matched to the bank statement or challan</small>
          </article>
          <article className="metric-card metric-mismatch">
            <span className="metric-icon">✕</span>
            <span className="metric-label">Mismatched</span>
            <strong>{dash.mismatched.toLocaleString('en-IN')}</strong>
            <small>Not matched to the bank statement or challan</small>
          </article>
          <article className="metric-card metric-outstanding">
            <span className="metric-icon">↷</span>
            <span className="metric-label">Carry forward</span>
            <strong>{dashCarryCount.toLocaleString('en-IN')}</strong>
            <small>Entries waiting to be matched</small>
          </article>
          <article className="metric-card metric-documents">
            <span className="metric-icon">↗</span>
            <span className="metric-label">Document value</span>
            <strong>{formatAmount(documentTotal)}</strong>
            <small>Across {rows.length.toLocaleString('en-IN')} collection rows</small>
          </article>
        </div>
        <div className="overview-bottomline">
          <div className="coverage-track" aria-hidden="true"><span style={{ width: `${reconciledPct}%` }} /></div>
          <div className="status-breakdown" aria-label="Reconciliation status">
            <span><i className="status-dot settled" />{dash.matched.toLocaleString('en-IN')} matched</span>
            <span><i className="status-dot open" />{dash.mismatched.toLocaleString('en-IN')} mismatched</span>
          </div>
        </div>
      </section>

      <section className="panel register-panel">
        <ModuleHeader
          title="Food collection details"
          subtitle={`Worksheet: ${display(details?.sheet_name)} · Header row: ${display(details?.header_row)} · Instrument number matched: ${matchedBank.toLocaleString('en-IN')} · Carry forward: ${carryRows.length.toLocaleString('en-IN')}`}
          chip={`${(details?.row_count ?? rows.length).toLocaleString('en-IN')} records · ${formatAmount(collectedTotal)} collected`}
        />
        
        {details?.missing_columns?.length > 0 && (
          <div className="notice error">Columns not found in the food collection file: {details.missing_columns.join(', ')}</div>
        )}
        <div className="carry-bar carry-scope-bar">
          <div className="mode-buttons" role="group" aria-label="Food collection rows to show">
            <button type="button" className={`mode-btn scope-btn ${!showCarry ? 'active' : ''}`} aria-pressed={!showCarry} onClick={() => setShowCarry(false)}>All entries</button>

            <button type="button" className={`mode-btn scope-btn ${showCarry ? 'active' : ''}`} aria-pressed={showCarry} onClick={() => setShowCarry(true)}>Carry forward · {carryRows.length.toLocaleString('en-IN')}</button>

            {showCarry && can.edit && (
              <button
                type="button"
                className="rerun rerun-danger"
                disabled={busy || uploading || !rerunFilesUploaded || deletingEntry}
                onClick={() => runReconcile('rerun-carry-forward', true)}
              >
                {rerunning ? 'Rerunning…' : '↻ Rerun Current Date'}
              </button>
            )}

            {showCarry && can.admin && (
              <button
                type="button"
                className="rerun rerun-danger"
                disabled={busy || uploading || !allTotal || deletingEntry}
                onClick={rerunAll}
              >
                {rerunningAll ? 'Rerunning all…' : '↻ Rerun All Dates'}
              </button>
            )}
          </div>
          <span className="switch-hint">{showCarry ? 'Showing unmatched food collection entries' : 'Showing all food collection entries'}</span>
        </div>
        {showCarry && lastEdit?.target === 'collection' && (
          <div className="notice undo-bar">
            <span>Corrected <strong>{display(lastEdit.label)}</strong>: {display(lastEdit.before?.cheque_no)} → {display(lastEdit.after?.cheque_no)}</span>
            <button type="button" className="secondary" onClick={undoEdit} disabled={editSaving} title="Ctrl+Z">↶ Undo <kbd>Ctrl+Z</kbd></button>
          </div>
        )}
        {showCarry && !lastEdit && redoEdit?.target === 'collection' && (
          <div className="notice undo-bar">
            <span>Undid the correction of <strong>{display(redoEdit.label)}</strong>.</span>
            <button type="button" className="secondary" onClick={redoEditAction} disabled={editSaving} title="Ctrl+Y">↷ Redo <kbd>Ctrl+Y</kbd></button>
          </div>
        )}
        <DataTable
          key={showCarry ? 'collection-carry' : 'collection-all'}
          columns={showCarry ? carryTableColumns : [...COLLECTION_COLUMNS_WITH_SALESMAN, ...(can.edit ? [editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : [])]} rows={showCarry ? carryRows : rows}
          csvName={showCarry ? 'food_collection_carry_forward.csv' : 'food_collection_details.csv'} csvColumns={showCarry ? CSV_COLUMNS : CSV_COLUMNS_WITH_SALESMAN}
          placeholder="Search outlet, salesman, bill, collection…"
          emptyText={showCarry ? 'No unmatched food collection entries.' : 'No food collection rows match the current filters.'} minWidth={1100}
          actions={showCarry && <div className="carry-actions">
            {can.edit && <button type="button" className="rerun" disabled={busy || uploading || !allFilesUploaded || deletingEntry} onClick={() => runReconcile('rerun-carry-forward', true)}>{rerunning ? 'Rerunning…' : '↻ Rerun Current Date'}</button>}
            {can.admin && <button type="button" className="rerun secondary-rerun" disabled={busy || uploading || !allTotal || deletingEntry} onClick={rerunAll}>{rerunningAll ? 'Rerunning all…' : '↻ Rerun All Dates'}</button>}
          </div>}
        />
        <div className="footer-totals">
            <span>Document total <strong>{formatAmount(documentTotal)}</strong></span>
            <span>Collected total <strong>{formatAmount(collectedTotal)}</strong></span>
            {recon && <span>Bills reconciled <strong>{reconciledBillCount.toLocaleString('en-IN')}</strong></span>}
            {recon && <span>Balance <strong>{formatAmount(collectionBalance)}</strong></span>}
        </div>
      </section>
    </>
  )
}
