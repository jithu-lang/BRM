import React from 'react'
import { RefGlow } from '../../components/cells'
import { PendingLine } from '../../components/PendingLine'
import { brtLabel, display, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { StatusBadge, statusLabel } from '../../components/StatusColumn'

// The narrower Bank Statement table shown beside Mismatched.
export function buildComparisonBankColumns(names = []) {
  const find = pattern => names.find(name => pattern.test(String(name).trim()))
  const dateName = find(/^((value|txn|tran|trans|transaction|statement|posting|post|book|booking)[\s_.-]*)?(date|dt)$/i)
  const remarksName = names.find(name => /remark|narration|description|particular/i.test(name))
  const normalize = name => String(name).toLowerCase().replace(/[^a-z0-9#]/g, '')
  const chequeName = names.find(name => /^(chq|cheque|check)(no|number|#)?$/.test(normalize(name)))
    || names.find(name => /instrument.*(no|number)/i.test(name))
    || names.find(name => /(chq|cheque|check)/i.test(name))
    || find(/instrument/i)
  const debitName = find(/^(debit( amount)?|withdrawal(s)?([\s_.-]*(amt|amount))?\.?)$/i)
  const creditName = find(/^(credit( amount)?|deposit(s)?([\s_.-]*(amt|amount))?\.?)$/i)
  const value = (row, name) => name && has(row.values?.[name]) ? String(row.values[name]) : ''
  return [
    { key: 'comparison-date', label: 'Date', text: row => value(row, dateName), render: row => value(row, dateName) || <span className="none">—</span> },
    { key: 'comparison-remarks', label: 'Remarks', text: row => value(row, remarksName), render: row => <span className="wrap">{value(row, remarksName) || '—'}</span> },
    { key: 'comparison-cheque', label: 'Chq No', text: row => value(row, chequeName), render: row => value(row, chequeName) || <span className="none">—</span> },
    { key: 'comparison-debit', label: 'Debit', text: row => value(row, debitName), render: row => value(row, debitName) || <span className="none">—</span> },
    { key: 'comparison-credit', label: 'Credit', text: row => value(row, creditName), render: row => value(row, creditName) || <span className="none">—</span> },
    { key: 'comparison-status', label: 'Status', text: row => statusLabel(row.match_status), render: row => <StatusBadge status={row.match_status} /> },
  ]
}

// Shared bank statement layout for the reconciled, TMB and HDFC views.
export function buildBankStatementColumns(names = []) {
  const findName = pattern => names.find(name => pattern.test(String(name).trim()))
  const remarksName = names.find(name => /remark/i.test(name))
    || names.find(name => /narration|description|particular/i.test(name))
  const valueDateName = findName(/^value[\s_.-]*(date|dt)$/i)
  const statementDateName = findName(/^((txn|tran|trans|transaction|statement|posting|post|book|booking)[\s_.-]*)?(date|dt)$/i)
  const dateName = valueDateName || statementDateName
  const valueDate = row => dateName && has(row.values?.[dateName]) ? String(row.values[dateName]) : ''
  const remark = row => remarksName && has(row.values?.[remarksName]) ? String(row.values[remarksName]) : ''
  const columns = []
  const tone = row => (row.match_status === 'Matched' ? 'ok' : row.match_status === 'Unmatched' ? 'bad' : 'muted')

  if (remarksName) columns.push({
    key: 'bank-remarks', label: 'Remarks',
    text: row => [valueDate(row), remark(row)].filter(Boolean).join(' '),
    render: row => (
      <div className="cell">
        {valueDate(row) && <span className="sub">{valueDate(row)}</span>}
        {remark(row)
          ? <RefGlow tone={tone(row)} label={display(row.match_status)}><span className="wrap">{remark(row)}</span></RefGlow>
          : <span className="none">—</span>}
      </div>
    ),
  })

  for (const [label, pattern] of [
    // HDFC exports commonly call these "Withdrawal Amt" and "Deposit Amt"
    // (sometimes with punctuation), while TMB uses Debit and Credit.
    ['Debit', /^(debit( amount)?|withdrawal(s)?([\s_.-]*(amt|amount))?\.?)$/i],
    ['Credit', /^(credit( amount)?|deposit(s)?([\s_.-]*(amt|amount))?\.?)$/i],
    ['Balance', /^(closing )?balance$/i],
  ]) {
    const name = findName(pattern)
    if (!name) continue
    columns.push({
      key: `bank-${label.toLowerCase()}`, label,
      text: row => has(row.values?.[name]) ? String(row.values[name]) : '',
      render: row => has(row.values?.[name])
        ? <span className="wrap">{String(row.values[name])}</span>
        : <span className="none">—</span>,
    })
  }

  columns.push({
    key: 'collection_number', label: 'Collection No (PY / BRT)',
    text: row => [row.collection_number, row.py_no, brtLabel(row.brt), row.match_status].filter(has).join(' '),
    render: row => (
      <div className="cell">
        <RefGlow tone={tone(row)} label={display(row.match_status)}>
          <b>{display(row.collection_number || row.py_no)}</b>
          {row.brt && <span className="brt">{brtLabel(row.brt)}</span>}
        </RefGlow>
        {row.linked_by === 'py_no' && <span className="tiny">linked by PY no</span>}
        {row.linked_by === 'carry_forward' && <span className="tiny">matched by Rerun all{(row.carry_forward_dates || []).length ? ` · entry of ${row.carry_forward_dates.map(day => formatDay(day, false)).join(', ')}` : ''}</span>}
        <PendingLine change={row._pendingEdit} />
      </div>
    ),
  })
  return columns
}
