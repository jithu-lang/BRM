import React, { useEffect, useMemo, useRef, useState } from 'react'
import ModuleHeader from '../../components/ModuleHeader'
import { BANK_ACCOUNTS } from '../../app/constants'
import { useReport } from '../../app/ReportProvider'
import DataTable from '../../components/DataTable'
import AccountSwitch from '../bankAccounts/AccountSwitch'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'
import { useCompare } from '../compare/CompareContext'

// A bank row's identity across renders (rows may be copied to show an unsaved change).
const bankRowId = row => `bank-${row.id ?? row.row_number ?? row.row_index ?? JSON.stringify(row.values || {})}`

export default function BankPage() {
  const [source, setSource] = useState('bank_statement')
  const bank = BANK_ACCOUNTS.find(account => account.key === source) || BANK_ACCOUNTS[0]
  const { bankDetails, bankColumns, bankRows, restoring } = useReport()
  const compare = useCompare() // set only in the Bank Statement ⇄ Mismatched view
  const [show, setShow] = useState('all') // compare view: all | open | linked
  const box = useRef(null)
  const options = [{ key: 'bank_statement', label: 'Bank statement' }, ...BANK_ACCOUNTS]
  const rowCount = bankRows.length
  const linkedCount = bankRows.filter(row => row.match_status === 'Matched').length
  const showingReconciled = source === 'bank_statement'
  const interactive = Boolean(compare) && showingReconciled
  const trace = compare?.trace

  // Compare view: narrow the statement to what the user is looking at on the other side.
  const shownRows = useMemo(() => {
    if (!interactive) return bankRows
    const { bankAmount, books, pairsOnly } = compare
    return bankRows.filter(row => {
      const linked = row.match_status === 'Matched'
      if (show === 'open' && linked) return false
      if (show === 'linked' && !linked) return false
      if (trace?.from === 'books') return bankAmount(row) === trace.amount
      if (pairsOnly) return !linked && books.has(bankAmount(row))
      return true
    })
  }, [interactive, bankRows, compare, show, trace])

  const rowClassName = interactive ? row => {
    if (trace?.from === 'bank' && trace.id === bankRowId(row)) return 'row-traced'
    if (trace?.from === 'books') return row.match_status === 'Matched' ? 'row-candidate linked' : 'row-candidate'
    if (row.match_status !== 'Matched' && compare.books.has(compare.bankAmount(row))) return 'row-pair'
    return undefined
  } : undefined

  // Clicking a bank row traces its amount: the mismatched list narrows to entries of that amount.
  const onRowClick = interactive ? row => {
    const amount = compare.bankAmount(row)
    if (amount == null) return
    const remark = bankColumns.find(c => c.key === 'bank-remarks')?.text(row) || ''
    compare.toggleTrace({ amount, from: 'bank', id: bankRowId(row), label: remark.split(/\s+/).slice(1).join(' ').slice(0, 40) })
  } : undefined

  // A traced bank row stays in view.
  useEffect(() => {
    if (!interactive || trace?.from !== 'bank') return
    box.current?.querySelector('tr.row-traced')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [interactive, trace])

  return (
    <section className="panel register-panel bank-panel" ref={box}>
      {/* heading and switch: one row in the compare view, unchanged on the full page */}
      <div className="bank-panel-top">
        <ModuleHeader
          title={showingReconciled ? 'Bank statement' : `${bank.label} bank statement`}
          subtitle={showingReconciled
            ? 'Every column of the uploaded bank statement, with the collection number each row was matched to.'
            : `Every entry of the ${bank.label} bank statement for this date, in the columns of the uploaded sheet.`}
          chip={showingReconciled && !interactive ? `${rowCount.toLocaleString('en-IN')} rows · ${linkedCount.toLocaleString('en-IN')} linked` : undefined}
        />
        <AccountSwitch
          label="Bank statement to show"
          options={options}
          value={source}
          onChange={setSource}
        />
      </div>
      {interactive && (
        <div className="bank-quick" role="group" aria-label="Bank rows to show">
          {[['all', 'All', rowCount], ['open', 'Not linked', rowCount - linkedCount], ['linked', 'Linked', linkedCount]].map(([key, label, count]) => (
            <button key={key} type="button" className={`bq-btn bq-${key} ${show === key ? 'active' : ''}`} aria-pressed={show === key} onClick={() => setShow(key)}>
              <i aria-hidden="true" />{label}<span>{count.toLocaleString('en-IN')}</span>
            </button>
          ))}
          <span className="bq-hint">
            {trace?.from === 'books'
              ? `${shownRows.length} bank ${shownRows.length === 1 ? 'row has' : 'rows have'} this amount`
              : 'Click a row to find it in the books'}
          </span>
        </div>
      )}
      {showingReconciled ? (
        <DataTable
          columns={bankColumns}
          rows={shownRows}
          csvName="bank-statement.csv"
          placeholder="Search any bank statement column…"
          emptyText={restoring ? 'Loading…'
            : trace?.from === 'books' ? 'No bank row has this amount — it may not have reached the bank yet.'
              : bankDetails?.upload?.file_name ? 'No bank statement entries for this date.' : 'No bank statement for this date.'}
          minWidth={1180}
          rowClassName={rowClassName}
          onRowClick={onRowClick}
        />
      ) : (
        <AccountEntriesTable key={bank.key} bank={bank.key} kind="statement" />
      )}
    </section>
  )
}
