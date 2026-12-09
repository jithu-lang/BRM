import React, { useMemo, useState } from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import { CIG_COLUMNS, CSV_COLUMNS } from '../../components/collectionColumns'
import { display, formatAmount, formatPlain, safeNumber } from '../../lib/format'
import { buildCigRows } from '../../lib/rows'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'
import { BANK_ACCOUNTS } from '../../app/constants'
import AccountSwitch from '../bankAccounts/AccountSwitch'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'

const SOURCES = [{ key: 'register', label: 'Receipt register' }, ...BANK_ACCOUNTS]

export default function ReceiptPage() {
  const [source, setSource] = useState('register') // 'register' | 'tmb' | 'hdfc'
  const bank = BANK_ACCOUNTS.find(b => b.key === source)
  if (bank) {
    return <section className="panel register-panel">
      <ModuleHeader title={`${bank.label} receipt details`} subtitle={`Receipts in the ${bank.label} Statement of Account for this date.`} />
      <AccountSwitch label="Receipt entries to show" options={SOURCES} value={source} onChange={setSource}
        hint={`Showing the ${bank.label} Statement of Account`} />
      <AccountEntriesTable key={bank.key} bank={bank.key} kind="receipt" />
    </section>
  }
  return <RegisterReceipts source={source} onSource={setSource} />
}

// The receipt register (reconciled with the bank statement), unchanged.
function RegisterReceipts({ source, onSource }) {
  const [showCarry, setShowCarry] = useState(false)
  const { can } = useAuth()
  const {
    cigEntries = [], rowById, rerunMatched, busy, uploading, allFilesUploaded, rerunning, rerunningAll,
    allTotal, runReconcile, rerunAll, lastEdit, redoEdit, editSaving, undoEdit, redoEditAction,
    deletingEntry, deleteEntry, setEditing, result, restoring, goUpload,
  } = useReport()
  const visibleEntries = useMemo(
    () => showCarry ? cigEntries.filter(entry => !entry.bank_matched && !entry.pending) : cigEntries,
    [showCarry, cigEntries])
  const tableRows = useMemo(() => buildCigRows(visibleEntries, rowById), [visibleEntries, rowById])
  const columns = showCarry && can.edit ? [...CIG_COLUMNS, editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : CIG_COLUMNS
  const totalAmount = visibleEntries.reduce((sum, entry) => sum + safeNumber(entry.amount), 0)
  const matched = visibleEntries.filter(entry => entry.bank_matched).length
  const mismatched = visibleEntries.filter(entry => !entry.bank_matched && !entry.pending).length

  return <section className="panel register-panel">
    <ModuleHeader title="Receipt details" subtitle="Receipt register entries linked to their food collection and bank records." chip={`${tableRows.length.toLocaleString('en-IN')} rows`} />
    <AccountSwitch label="Receipt entries to show" options={SOURCES} value={source} onChange={onSource} hint="Showing the receipt register" />
    {!result && (
      <div className="empty-state inline-empty">
        <p className="helper">{restoring ? 'Loading saved report…' : 'No reconciled receipt register for this date yet. The TMB and HDFC buttons show those Statements of Account on their own.'}</p>
        {!restoring && <button type="button" className="primary" onClick={goUpload}>Go to Upload & Reconcile</button>}
      </div>
    )}
    {result && <>
    <div className="carry-bar carry-scope-bar">
      <div className="mode-buttons" role="group" aria-label="Receipt entries to show">
        <button type="button" className={`mode-btn scope-btn ${!showCarry ? 'active' : ''}`} aria-pressed={!showCarry} onClick={() => setShowCarry(false)}>All entries</button>
        <button type="button" className={`mode-btn scope-btn ${showCarry ? 'active' : ''}`} aria-pressed={showCarry} onClick={() => setShowCarry(true)}>Carry forward · {cigEntries.filter(entry => !entry.bank_matched && !entry.pending).length.toLocaleString('en-IN')}</button>
      </div>
      <span className="switch-hint">{showCarry ? 'Showing unmatched receipt entries' : 'Showing all receipt entries'}</span>
    </div>
    {showCarry && lastEdit?.target === 'cigarette' && (
      <div className="notice undo-bar">
        <span>Corrected <strong>{display(lastEdit.label)}</strong>: {display(lastEdit.before?.cheque_no)} · {formatPlain(lastEdit.before?.amount)} → {display(lastEdit.after?.cheque_no)} · {formatPlain(lastEdit.after?.amount)}</span>
        <button type="button" className="secondary" onClick={undoEdit} disabled={editSaving} title="Ctrl+Z">↶ Undo <kbd>Ctrl+Z</kbd></button>
      </div>
    )}
    {showCarry && !lastEdit && redoEdit?.target === 'cigarette' && (
      <div className="notice undo-bar">
        <span>Undid the correction of <strong>{display(redoEdit.label)}</strong>.</span>
        <button type="button" className="secondary" onClick={redoEditAction} disabled={editSaving} title="Ctrl+Y">↷ Redo <kbd>Ctrl+Y</kbd></button>
      </div>
    )}
    <Stats items={showCarry ? [
      ['Unmatched receipt entries', mismatched.toLocaleString('en-IN')],
      ['Debit amount', formatAmount(totalAmount)],
      ['Matched on last rerun', safeNumber(rerunMatched?.cigarette).toLocaleString('en-IN')],
    ] : [
      ['Register entries', cigEntries.length.toLocaleString('en-IN')],
      ['Matched to bank', matched.toLocaleString('en-IN')],
      ['Mismatched', mismatched.toLocaleString('en-IN')],
      ['Total amount', formatAmount(totalAmount)],
    ]} />
    <DataTable key={showCarry ? 'receipt-carry' : 'receipt-all'} columns={columns} rows={tableRows}
      csvName={showCarry ? 'receipt_carry_forward.csv' : 'receipt_details.csv'} csvColumns={CSV_COLUMNS}
      placeholder="Search outlet, bill, receipt, instrument…"
      emptyText={showCarry ? 'No unmatched receipt entries.' : 'No receipt entries for this date.'} minWidth={1100}
      actions={showCarry && <div className="carry-actions">
        {can.edit && <button type="button" className="rerun" disabled={busy || uploading || !allFilesUploaded || deletingEntry} onClick={() => runReconcile('rerun-carry-forward', true)}>{rerunning ? 'Rerunning…' : '↻ Rerun Current Date'}</button>}
        {can.admin && <button type="button" className="rerun secondary-rerun" disabled={busy || uploading || !allTotal || deletingEntry} onClick={rerunAll}>{rerunningAll ? 'Rerunning all…' : '↻ Rerun All Dates'}</button>}
      </div>} />
    </>}
  </section>
}