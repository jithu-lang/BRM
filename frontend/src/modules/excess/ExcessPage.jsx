import React from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import { billCell, billText, outletCell, outletText, salesmanCell, salesmanText } from '../../components/cells'
import { display, formatAmount, formatPlain, has, safeNumber } from '../../lib/format'
import { refsCell, refsText } from '../../components/refs'
import { useReport } from '../../app/ReportProvider'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'
import { SaveChangesButton } from '../../components/PendingChanges'
import { useAuth } from '../../auth/AuthProvider'

const EXCESS_COLUMNS = [
  { key: 'kind', label: 'Type', text: r => r.kind, render: r => <span className="badge warn">{display(r.kind)}</span> },
  { key: 'outlet', label: 'Outlet', text: outletText, render: outletCell },
  { key: 'salesman', label: 'Salesman', text: salesmanText, render: salesmanCell },
  { key: 'bill', label: 'Bill', text: billText, render: r => (has(r.document_number) ? billCell(r) : <span className="none">—</span>) },
  { key: 'base', label: 'Expected', numeric: true, value: r => safeNumber(r.base_amount), text: r => String(r.base_amount ?? ''), render: r => <span className="amt">{formatAmount(r.base_amount)}</span> },
  { key: 'received', label: 'Received', numeric: true, value: r => safeNumber(r.received_amount), text: r => String(r.received_amount ?? ''), render: r => <span className="money">{formatPlain(r.received_amount)}</span> },
  { key: 'excess', label: 'Excess', numeric: true, value: r => safeNumber(r.excess_amount), text: r => String(r.excess_amount ?? ''), render: r => <span className="balance due">{formatAmount(r.excess_amount)}</span> },
  { key: 'refs', label: 'Collection / cheque', text: refsText, render: refsCell },
]

export default function ExcessPage() {
  const { can } = useAuth()
  const {
    excessRows,
    deleteEntry,
    deletingEntry,
    setEditing,
  } = useReport()
  return (
    <>
      <section className="panel register-panel tone-questions">
        <ModuleHeader
          title="Excess amount"
          subtitle="Bills collected above the bill amount, and challan / bank credits larger than the collected amount."
          chip={`${excessRows.length.toLocaleString('en-IN')} entries`}
        />
        <Stats items={[
          ['Entries', excessRows.length.toLocaleString('en-IN')],
          ['Total excess', formatAmount(excessRows.reduce((s, r) => s + safeNumber(r.excess_amount), 0))],
        ]} />
        <DataTable
          actions={can.admin && <SaveChangesButton />}
          columns={[...EXCESS_COLUMNS, ...(can.admin ? [editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : [])]} rows={excessRows} csvName="excess_amount.csv"
          placeholder="Search outlet, salesman, bill…" emptyText="No excess amounts found." minWidth={1180}
        />
      </section>
    </>
  )
}
