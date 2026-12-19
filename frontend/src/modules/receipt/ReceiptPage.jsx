import React, { useEffect, useMemo, useState } from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import { CIG_COLUMNS, CSV_COLUMNS } from '../../components/collectionColumns'
import { buildCigRows } from '../../lib/rows'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { useMatch } from '../matching/MatchContext'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'
import { SaveChangesButton } from '../../components/PendingChanges'
import { BANK_ACCOUNTS } from '../../app/constants'
import { useRecordNavigation } from '../matching/RecordNavigation'
import AccountSwitch from '../bankAccounts/AccountSwitch'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'

const SOURCES = [{ key: 'register', label: 'Receipt register' }, ...BANK_ACCOUNTS]

export default function ReceiptPage() {
  const [source, setSource] = useState('register') // 'register' | 'tmb' | 'hdfc'
  const requested = useRecordNavigation()?.target
  useEffect(() => {
    const targetSource = requested?.key.split(':')[0]
    if (targetSource === 'receipt') setSource('register')
    if (targetSource === 'tmb' || targetSource === 'hdfc') setSource(targetSource)
  }, [requested])
  const bank = BANK_ACCOUNTS.find(b => b.key === source)
  if (bank) {
    return <section className="panel register-panel">
      <ModuleHeader title={`${bank.label} Statement of Account`} subtitle={`Receipts booked to the ${bank.label} account, checked against the ${bank.label} bank statement by the voucher rules (CO, JV, BP, BRT, DR …).`} />
      <AccountSwitch label="Receipt entries to show" options={SOURCES} value={source} onChange={setSource} />
      <AccountEntriesTable key={bank.key} bank={bank.key} kind="receipt" />
    </section>
  }
  return <RegisterReceipts source={source} onSource={setSource} />
}

// The receipt register (reconciled with the bank statement). In Books (no onSource) the TMB / HDFC
// Statement of Account have their own tabs, so the switch is not shown.
export function RegisterReceipts({ source = 'register', onSource }) {
  const { can } = useAuth()
  const { cigEntries = [], rowById, deletingEntry, deleteEntry, setEditing, result, restoring, goUpload } = useReport()
  const tableRows = useMemo(() => buildCigRows(cigEntries, rowById), [cigEntries, rowById])
  const columns = can.edit ? [...CIG_COLUMNS, editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : CIG_COLUMNS
  const { byBook } = useMatch() // matched by hand on the Compare page: not a mismatch any more
  const unmatched = cigEntries.filter(entry => !entry.bank_matched && !entry.pending && !byBook.has(`receipt:${entry.row_id}`)).length

  return <section className="panel register-panel">
    <ModuleHeader title="Receipt register" subtitle="Receipt register entries linked to their food collection and bank records. Hover a reference for how it matched."
      chip={result ? `${tableRows.length.toLocaleString('en-IN')} rows · ${unmatched.toLocaleString('en-IN')} mismatches` : ''} />
    {onSource && <AccountSwitch label="Receipt entries to show" options={SOURCES} value={source} onChange={onSource} />}
    {!result && (
      <div className="empty-state inline-empty">
        <p className="helper">{restoring ? 'Loading…' : 'No receipt register for this date yet.'}</p>
        {!restoring && <button type="button" className="primary" onClick={goUpload}>Upload files</button>}
      </div>
    )}
    {result && <DataTable columns={columns} rows={tableRows}
      csvName="receipt_details.csv" csvColumns={CSV_COLUMNS}
      placeholder="Search outlet, bill, receipt, instrument…"
      emptyText="No receipt entries for this date." minWidth={1100}
      actions={can.edit && <SaveChangesButton />} />}
  </section>
}
