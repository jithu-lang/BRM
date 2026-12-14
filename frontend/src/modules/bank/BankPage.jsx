import React, { useState } from 'react'
import ModuleHeader from '../../components/ModuleHeader'
import { BANK_ACCOUNTS } from '../../app/constants'
import { useReport } from '../../app/ReportProvider'
import DataTable from '../../components/DataTable'
import AccountSwitch from '../bankAccounts/AccountSwitch'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'

export default function BankPage() {
  const [source, setSource] = useState('bank_statement')
  const bank = BANK_ACCOUNTS.find(account => account.key === source) || BANK_ACCOUNTS[0]
  const { bankDetails, bankColumns, bankRows, restoring } = useReport()
  const options = [{ key: 'bank_statement', label: 'Bank statement' }, ...BANK_ACCOUNTS]
  const rowCount = bankRows.length
  const linkedCount = bankRows.filter(row => row.match_status === 'Matched').length
  const showingReconciled = source === 'bank_statement'

  return (
    <section className="panel register-panel">
      <ModuleHeader
        title={showingReconciled ? 'Bank statement' : `${bank.label} bank statement`}
        subtitle={showingReconciled
          ? 'Every column of the uploaded bank statement, with the collection number each row was matched to.'
          : `Every entry of the ${bank.label} bank statement for this date, in the columns of the uploaded sheet.`}
        chip={showingReconciled ? `${rowCount.toLocaleString('en-IN')} rows · ${linkedCount.toLocaleString('en-IN')} linked to a collection` : undefined}
      />
      <AccountSwitch
        label="Bank statement to show"
        options={options}
        value={source}
        onChange={setSource}
        hint={showingReconciled ? 'Showing the reconciled bank statement' : `Showing the ${bank.label} bank statement`}
      />
      {showingReconciled ? (
        <DataTable
          columns={bankColumns}
          rows={bankRows}
          csvName="bank-statement.csv"
          placeholder="Search any bank statement column…"
          emptyText={restoring ? 'Loading…' : bankDetails?.upload?.file_name ? 'No bank statement entries for this date.' : 'No reconciled bank statement uploaded for this date.'}
          minWidth={1180}
        />
      ) : (
        <AccountEntriesTable key={bank.key} bank={bank.key} kind="statement" />
      )}
    </section>
  )
}
