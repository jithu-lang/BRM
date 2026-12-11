import React from 'react'
import { StatusDot } from '../../components/cells'
import { brtLabel, display, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'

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

  if (remarksName) columns.push({
    key: 'bank-remarks', label: 'Remarks',
    text: row => [valueDate(row), remark(row)].filter(Boolean).join(' '),
    render: row => (
      <div className="cell">
        {valueDate(row) && <span className="sub">{valueDate(row)}</span>}
        {remark(row) ? <span className="wrap">{remark(row)}</span> : <span className="none">—</span>}
      </div>
    ),
  })

  for (const [label, pattern] of [
    ['Debit', /^(debit( amount)?|withdrawal(s)?)$/i],
    ['Credit', /^(credit( amount)?|deposit(s)?)$/i],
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
      <div className="with-dot">
        <StatusDot tone={row.match_status === 'Matched' ? 'ok' : row.match_status === 'Unmatched' ? 'bad' : 'muted'} label={display(row.match_status)} />
        <div className="cell">
          <b>{display(row.collection_number || row.py_no)}</b>
          {row.brt && <span className="brt">{brtLabel(row.brt)}</span>}
          {row.linked_by === 'py_no' && <span className="tiny">linked by PY no</span>}
          {row.linked_by === 'carry_forward' && <span className="tiny">matched by Rerun all{(row.carry_forward_dates || []).length ? ` · entry of ${row.carry_forward_dates.map(day => formatDay(day, false)).join(', ')}` : ''}</span>}
        </div>
      </div>
    ),
  })
  return columns
}
