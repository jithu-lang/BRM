import React, { useState } from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import { BANK_ACCOUNTS } from '../../app/constants'
import { useReport } from '../../app/ReportProvider'
import AccountSwitch from '../bankAccounts/AccountSwitch'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'

const SOURCES = [{ key: 'bank', label: 'Bank statement' }, ...BANK_ACCOUNTS]

export default function BankPage() {
  const [source, setSource] = useState('bank') // 'bank' | 'tmb' | 'hdfc'
  const {
    result,
    restoring,
    goUpload,
    bankDetails,
    bankRows,
    bankColumns,
  } = useReport()
  const bank = BANK_ACCOUNTS.find(b => b.key === source)

  return (
    <>
      <section className="panel register-panel">
        <ModuleHeader
          title={bank ? `${bank.label} bank statement` : 'Bank statement'}
          subtitle={bank
            ? `Every entry of the ${bank.label} bank statement for this date, in the columns of the uploaded sheet.`
            : 'Every column of the uploaded bank statement, with the collection number each row was matched to.'}
          chip={bank ? '' : `${bankRows.length.toLocaleString('en-IN')} rows · ${(bankDetails?.matched ?? 0).toLocaleString('en-IN')} linked to a collection`}
        />
        <AccountSwitch label="Bank statement to show" options={SOURCES} value={source} onChange={setSource}
          hint={bank ? `Showing the ${bank.label} bank statement` : 'Showing the reconciled bank statement'} />

        {bank && <AccountEntriesTable key={bank.key} bank={bank.key} kind="statement" />}

        {!bank && !result && (
          <div className="empty-state inline-empty">
            <p className="helper">{restoring ? 'Loading saved report…' : 'No reconciled bank statement for this date yet. The TMB and HDFC buttons show those statements on their own.'}</p>
            {!restoring && <button type="button" className="primary" onClick={goUpload}>Go to Upload & Reconcile</button>}
          </div>
        )}
        {!bank && result && (
          <DataTable
            key={`bank-${bankColumns.length}`}
            columns={bankColumns} rows={bankRows} csvName="bank_statement.csv"
            placeholder="Search any bank statement column…" emptyText="No bank statement rows."
            minWidth={Math.max(1180, bankColumns.length * 160)}
          />
        )}
      </section>
    </>
  )
}