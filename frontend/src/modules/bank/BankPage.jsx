import React, { useEffect, useMemo, useState } from 'react'
import ModuleHeader from '../../components/ModuleHeader'
import { BANK_ACCOUNTS } from '../../app/constants'
import { mergeReports, useReport } from '../../app/ReportProvider'
import DataTable from '../../components/DataTable'
import AccountSwitch from '../bankAccounts/AccountSwitch'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'
import { DateRangeButton } from '../../components/GlobalBar'
import { API_BASE, apiFetch } from '../../api/client'
import { buildComparisonBankColumns } from './bankStatementColumns'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'
import { useAuth } from '../../auth/AuthProvider'

export default function BankPage({ compact = false }) {
  const [source, setSource] = useState('bank_statement')
  const bank = BANK_ACCOUNTS.find(account => account.key === source) || BANK_ACCOUNTS[0]
  const { bankDetails, bankColumns, bankRows, restoring, reportDate, setEditing, deleteEntry, deletingEntry } = useReport()
  const { can } = useAuth()
  const [tableDates, setTableDates] = useState(() => [reportDate])
  const [tableReport, setTableReport] = useState(null)
  const [tableLoading, setTableLoading] = useState(false)
  const [tableError, setTableError] = useState('')
  const tableDaysKey = tableDates.join(',')

  useEffect(() => {
    if (!compact) return undefined
    let active = true
    const days = tableDaysKey ? tableDaysKey.split(',') : [reportDate]
    setTableLoading(true)
    setTableError('')
    Promise.all(days.map(async day => {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/state?date=${encodeURIComponent(day)}`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`Could not load ${day} (HTTP ${response.status}).`)
      const data = await response.json()
      return { day, report: data.report || null }
    }))
      .then(states => { if (active) setTableReport(mergeReports(states)) })
      .catch(error => { if (active) { setTableReport(null); setTableError(error?.message || 'Could not load this date.') } })
      .finally(() => { if (active) setTableLoading(false) })
    return () => { active = false }
  }, [compact, tableDaysKey, reportDate])

  const options = [{ key: 'bank_statement', label: 'Bank statement' }, ...BANK_ACCOUNTS]
  const displayedBankDetails = compact ? tableReport?.bank_statement_details : bankDetails
  const displayedRows = compact ? (displayedBankDetails?.rows || []) : bankRows
  const displayedColumns = useMemo(() => compact
    ? buildComparisonBankColumns(displayedBankDetails?.columns || [])
    : bankColumns, [compact, displayedBankDetails?.columns, bankColumns])
  const rowCount = displayedRows.length
  const linkedCount = displayedRows.filter(row => row.match_status === 'Matched').length
  const showingReconciled = source === 'bank_statement'
  // Edit pencil (Chq No) and delete bin on each line, shown when the row is hovered.
  const visibleBankColumns = useMemo(() => (can.edit
    ? [...displayedColumns, editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry, can)]
    : displayedColumns), [displayedColumns, can, setEditing, deleteEntry, deletingEntry])

  return (
    <section className="panel register-panel">
      <ModuleHeader
        title={showingReconciled ? 'Bank statement' : `${bank.label} bank statement`}
        subtitle={showingReconciled
          ? 'Every column of the uploaded bank statement, with the collection number each row was matched to.'
          : `Every entry of the ${bank.label} bank statement for this date, in the columns of the uploaded sheet.`}
        chip={showingReconciled ? `${rowCount.toLocaleString('en-IN')} rows · ${linkedCount.toLocaleString('en-IN')} linked` : undefined}
      />
      <AccountSwitch
        label="Bank statement to show"
        options={options}
        value={source}
        onChange={setSource}
      />
      {showingReconciled ? (
        <DataTable
          columns={visibleBankColumns}
          rows={displayedRows}
          csvName="bank-statement.csv"
          placeholder="Search any bank statement column…"
          emptyText={compact ? (tableLoading ? 'Loading…' : tableError || 'No bank statement entries for this date.') : (restoring ? 'Loading…' : bankDetails?.upload?.file_name ? 'No bank statement entries for this date.' : 'No bank statement for this date.')}
          minWidth={compact ? undefined : 1180}
          toolbarLeading={compact && <DateRangeButton singlePill datesValue={tableDates} onDatesChange={setTableDates} loading={tableLoading} />}
          comparisonToolbar={compact}
          showColumnFilters={!compact}
          tableClassName={compact ? 'comparison-bank-table' : ''}
          countLabel={compact ? (visibleRows => `${visibleRows.length.toLocaleString('en-IN')} lines · ${visibleRows.filter(row => row.match_status === 'Matched').length.toLocaleString('en-IN')} matched`) : undefined}
        />
      ) : (
        <AccountEntriesTable key={bank.key} bank={bank.key} kind="statement" />
      )}
    </section>
  )
}
