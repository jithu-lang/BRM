import React from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import { billCell, billText, outletCell, outletText, salesmanCell, salesmanText } from '../../components/cells'
import { formatAmount, formatPlain, safeNumber } from '../../lib/format'
import { refsCell, refsText } from '../../components/refs'
import { useReport } from '../../app/ReportProvider'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'
import { SaveChangesButton } from '../../components/PendingChanges'
import { useAuth } from '../../auth/AuthProvider'

const PARTIAL_COLUMNS = [
  { key: 'outlet', label: 'Outlet', text: outletText, render: outletCell },
  { key: 'salesman', label: 'Salesman', text: salesmanText, render: salesmanCell },
  { key: 'bill', label: 'Bill', text: billText, render: billCell },
  { key: 'amount', label: 'Bill amount', numeric: true, value: r => safeNumber(r.document_amount), text: r => String(r.document_amount ?? ''), render: r => <span className="amt">{formatAmount(r.document_amount)}</span> },
  {
    key: 'collected', label: 'Collected', numeric: true, value: r => safeNumber(r.collected_amount), text: r => String(r.collected_amount ?? ''),
    render: r => (
      <div className="cell">
        <span className="money">{formatPlain(r.collected_amount)}</span>
        <span className="tiny">{safeNumber(r.percent_collected)}% of bill</span>
      </div>
    ),
  },
  { key: 'balance', label: 'Balance due', numeric: true, value: r => safeNumber(r.balance), text: r => String(r.balance ?? ''), render: r => <span className="balance due">{formatAmount(r.balance)}</span> },
  { key: 'refs', label: 'Collection / cheque', text: refsText, render: refsCell },
]

export default function PartialPage() {
  const { can } = useAuth()
  const {
    partialShown,
    deleteEntry,
    deletingEntry,
    setEditing,
  } = useReport()
  return (
    <>
      <section className="panel register-panel tone-questions">
        <ModuleHeader
          title="Partially paid"
          subtitle="Bills where the collected amount is less than the bill amount."
          chip={`${partialShown.length.toLocaleString('en-IN')} bills`}
        />
        <Stats items={[
          ['Partially paid bills', partialShown.length.toLocaleString('en-IN')],
          ['Collected so far', formatAmount(partialShown.reduce((s, r) => s + safeNumber(r.collected_amount), 0))],
          ['Balance due', formatAmount(partialShown.reduce((s, r) => s + safeNumber(r.balance), 0))],
        ]} />
        <DataTable
          actions={can.admin && <SaveChangesButton />}
          columns={[...PARTIAL_COLUMNS, ...(can.admin ? [editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : [])]} rows={partialShown} csvName="partially_paid.csv"
          placeholder="Search outlet, salesman, bill, BRT…"
          emptyText="No partially paid bills." minWidth={1100}
        />
      </section>
    </>
  )
}
