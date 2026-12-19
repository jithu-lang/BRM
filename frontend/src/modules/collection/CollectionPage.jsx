import React from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import { COLLECTION_COLUMNS_WITH_SALESMAN, CSV_COLUMNS_WITH_SALESMAN } from '../../components/collectionColumns'
import { formatAmount } from '../../lib/format'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { useMatch } from '../matching/MatchContext'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'
import { SaveChangesButton } from '../../components/PendingChanges'

// Food collection: every row of the file with its match. The totals of what did not match are on
// the Mismatched page; open entries of every date are in Carry Forward.
export default function CollectionPage() {
  const { can } = useAuth()
  const { details, rows, collectedTotal, documentTotal, deletingEntry, deleteEntry, setEditing } = useReport()
  const { byBook } = useMatch() // matched by hand on the Compare page: not a mismatch any more
  const unmatched = rows.filter(r => r.bank_particulars?.matched === false && !byBook.has(`collection:${r.id}`)).length
  return (
    <section className="panel register-panel">
      <ModuleHeader
        title="Food collection"
        subtitle={`Worksheet ${details?.sheet_name || '—'} · header row ${details?.header_row ?? '—'}. Each row shows the bank / challan reference it matched; hover a reference for the reason.`}
        chip={`${(details?.row_count ?? rows.length).toLocaleString('en-IN')} rows · ${unmatched.toLocaleString('en-IN')} mismatches`}
      />
      {details?.missing_columns?.length > 0 && (
        <div className="notice error">Columns not found in the food collection file: {details.missing_columns.join(', ')}</div>
      )}
      <DataTable
        columns={[...COLLECTION_COLUMNS_WITH_SALESMAN, ...(can.edit ? [editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : [])]}
        rows={rows}
        csvName="food_collection_details.csv" csvColumns={CSV_COLUMNS_WITH_SALESMAN}
        placeholder="Search outlet, salesman, bill, collection…"
        emptyText="No food collection rows match the current filters." minWidth={1100}
        actions={can.edit && <SaveChangesButton />}
      />
      <div className="footer-totals">
        <span>Documents <strong>{formatAmount(documentTotal)}</strong></span>
        <span>Collected <strong>{formatAmount(collectedTotal)}</strong></span>
      </div>
    </section>
  )
}
