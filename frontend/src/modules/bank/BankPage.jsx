import React, { useState } from 'react'
import ModuleHeader from '../../components/ModuleHeader'
import { BANK_ACCOUNTS } from '../../app/constants'
import AccountSwitch from '../bankAccounts/AccountSwitch'
import AccountEntriesTable from '../bankAccounts/AccountEntriesTable'

export default function BankPage() {
  const [source, setSource] = useState('tmb')
  const bank = BANK_ACCOUNTS.find(account => account.key === source) || BANK_ACCOUNTS[0]

  return (
    <section className="panel register-panel">
      <ModuleHeader
        title={`${bank.label} bank statement`}
        subtitle={`Every entry of the ${bank.label} bank statement for this date, in the columns of the uploaded sheet.`}
      />
      <AccountSwitch
        label="Bank statement to show"
        options={BANK_ACCOUNTS}
        value={bank.key}
        onChange={setSource}
        hint={`Showing the ${bank.label} bank statement`}
      />
      <AccountEntriesTable key={bank.key} bank={bank.key} kind="statement" />
    </section>
  )
}
