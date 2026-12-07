import React from 'react'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import { useReport } from '../../app/ReportProvider'

export default function BankPage() {
  const {
    bankDetails,
    bankRows,
    bankColumns,
  } = useReport()
  return (
    <>
      <section className="panel register-panel">
        <ModuleHeader
          title="Bank statement"
          subtitle="Every column of the uploaded bank statement, with the collection number each row was matched to."
          chip={`${bankRows.length.toLocaleString('en-IN')} rows · ${(bankDetails?.matched ?? 0).toLocaleString('en-IN')} linked to a collection`}
        />
        <DataTable
          key={`bank-${bankColumns.length}`}
          columns={bankColumns} rows={bankRows} csvName="bank_statement.csv"
          placeholder="Search any bank statement column…" emptyText="No bank statement rows."
          minWidth={Math.max(1180, bankColumns.length * 160)}
        />
      </section>
    </>
  )
}
