import React, { useMemo } from 'react'
import DataTable from '../../components/DataTable'
import { ACCOUNT_FILE_ROLES } from '../../app/constants'
import { display, formatAmount, formatPlain, has } from '../../lib/format'
import { AMOUNT_HEADER, RECEIPT_TABLE_COLUMNS, STATEMENT_TABLE_COLUMNS } from './columns'
import { useBankEntries } from './useBankEntries'
import { buildBankStatementColumns } from '../bank/bankStatementColumns'
import { useAuth } from '../../auth/AuthProvider'
import { useReport } from '../../app/ReportProvider'
import { deleteColumn, editColumn } from '../../components/EditEntryDialog'
import { RefGlow } from '../../components/cells'
import { PendingLine } from '../../components/PendingLine'
import { SaveChangesButton } from '../../components/PendingChanges'
import { statusColumn } from '../../components/StatusColumn'

// Every entry of one bank's Statement of Account (kind 'receipt') or bank statement (kind 'statement')
// for the selected date. Columns come from columns.js (the receipt layout) or the sheet itself.
// Statement of Account match details share the Instrument / cheque cell, like the other tables.
export default function AccountEntriesTable({ bank, kind }) {
  const { data, loading, error } = useBankEntries(bank, kind)
  const report = useReport()
  const { can } = useAuth()
  const { deleteEntry, deletingEntry, setEditing } = report
  const canEditHere = can.admin || (can.edit && kind === 'receipt')
  const role = `${bank}_${kind === 'receipt' ? 'receipt' : 'bank_statement'}`
  const label = ACCOUNT_FILE_ROLES.find(r => r.key === role)?.label || role
  const layout = kind === 'receipt' ? RECEIPT_TABLE_COLUMNS : STATEMENT_TABLE_COLUMNS
  const rawRows = data?.rows || []
  const sameReportUpload = kind === 'statement'
    && report.uploadedFiles?.bank_statement?.upload_id
    && report.uploadedFiles.bank_statement.upload_id === data?.upload?.upload_id
  const reportLinks = sameReportUpload ? (report.bankDetails?.rows || []) : []
  const linksByRowId = new Map(reportLinks.map(row => [row.bank_row_id, row]))
  const rows = (kind === 'statement' ? rawRows.map(row => {
    const link = linksByRowId.get(row.id)
    if (link) return { ...row, ...link, id: row.id, row_id: row.id, source_role: role, values: row.values }
    const pyName = (data?.columns || []).find(name => /^py[\s_.-]*(no|number)$/i.test(name.trim()))
    const creditName = (data?.columns || []).find(name => /^credit( amount)?$/i.test(name.trim()))
    const credit = Number(String(row.values?.[creditName] || '').replace(/,/g, '')) || 0
    return {
      ...row,
      row_id: row.id,
      source_role: role,
      py_no: pyName ? row.values?.[pyName] : null,
      match_status: credit > 0 ? 'Unmatched' : '—',
    }
  }) : rawRows.map(row => ({ ...row, row_id: row.id, source_role: role })))

  const { columns, csvColumns } = useMemo(() => {
    const keys = data?.columns || []
    if (kind === 'statement') {
      const built = buildBankStatementColumns(keys)
      return { columns: built, csvColumns: built.map(column => [column.label, column.text]) }
    }
    const picked = layout || keys.map(header => ({ header, label: header, amount: AMOUNT_HEADER.test(String(header).trim()) }))
    const sheetColumns = picked.map((col, index) => buildColumn(col, index, keys))
    // Statement of Account: the same table layout as Food Collection (the sheet columns feed the CSV).
    const built = kind === 'receipt' ? soaColumns(keys, bank) : sheetColumns
    // CSV: one column per sheet field (not the stacked cells), so it opens cleanly in Excel.
    const csv = sheetColumns.flatMap(col => [
      ...col.lines.map(line => [line.header, r => text(line.get(r))]),
      ...(col.creditKey ? [[col.creditKey, r => text(r.values?.[col.creditKey])]] : []),
    ])
    if (kind === 'receipt') {
      csv.push(['Match status', r => r.match?.status || ''], ['Rule', r => r.match?.rule || ''],
        ['Bank date', r => r.match?.bank?.date || ''], ['Bank Chq No', r => r.match?.bank?.chq_no || ''],
        ['Bank remarks', r => r.match?.bank?.remarks || ''], ['Match note', r => r.match?.reason || ''])
    }
    return { columns: built, csvColumns: csv }
  }, [layout, data, kind, bank])

  // Status column beside edit / delete: the SOA rule result, or the bank line's reconciliation status.
  const statusOf = useMemo(() => (kind === 'receipt'
    ? statusColumn(r => r.match?.status, r => r.match?.reason)
    : statusColumn(r => r.match_status)), [kind])

  const fileName = data?.upload?.file_name
  const summary = data?.match_summary
  return (
    <>
      {summary && rows.length > 0 && summary.bank_rows_searched === 0 && (
        <div className="notice warn">No {bank.toUpperCase()} bank statement for these dates yet — entries show as mismatches until it is uploaded.</div>
      )}
      {error && <div className="notice error">{error}</div>}
      <DataTable
        key={`${role}-${columns.length}`}
        columns={[...columns, ...(kind === 'receipt' ? [] : [statusOf]), ...(canEditHere ? [editColumn(setEditing), deleteColumn(deleteEntry, deletingEntry)] : [])]}
        actions={canEditHere && <SaveChangesButton />}
        rows={rows} csvName={`${role}.csv`} csvColumns={csvColumns}
        placeholder={`Search ${label} entries…`}
        emptyText={loading ? 'Loading…' : fileName ? `No ${label} entries for this date.` : `No ${label} uploaded for this date. Upload it on the Upload Files page.`}
        minWidth={kind === 'receipt' ? 1100 : layout ? 1180 : Math.max(1100, columns.length * 130)}
      />
    </>
  )
}

const matchTone = status => status === 'Matched' ? 'ok' : status === 'Amount matched' ? 'warn' : status === 'Not matched' ? 'bad' : 'muted'
const bankLine = (prefix, bank, amount) => bank && `${prefix} ${bank.date || ''}${amount ? ` · ${formatPlain(amount)}` : ''}`

function matchDetails(match) {
  if (!match) return []
  const bank = match.bank
  const comparedAmount = bank ? Number(match.compared_with === 'bank debit' ? bank.debit : bank.credit) : 0
  const deposit = match.deposit // DR cheque bounce: the original deposit, besides the reject row
  return [
    bankLine(deposit ? 'Reject' : 'Bank', bank, comparedAmount),
    bank && (bank.chq_no || bank.remarks) && [bank.chq_no && `Chq ${bank.chq_no}`, bank.remarks].filter(Boolean).join(' · '),
    deposit && bankLine('Deposit', deposit, Number(deposit.credit) || Number(deposit.debit)),
    deposit && (deposit.chq_no || deposit.remarks) && [deposit.chq_no && `Chq ${deposit.chq_no}`, deposit.remarks].filter(Boolean).join(' · '),
    match.reason,
    match.reference && `Instrument ${match.reference}`,
  ].filter(Boolean)
}

const norm = h => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '')
const text = v => (has(v) ? String(v) : '')

// dd/mm/yyyy (or yyyy-mm-dd) → sortable number; null when the value is not a date.
function dateKey(v) {
  const s = text(v).trim()
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/)
  if (m) return Number(m[3].length === 2 ? `20${m[3]}` : m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1])
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : null
}

// One table column from a layout entry: a stack of sheet fields, searchable and sortable.
function buildColumn(col, index, keys) {
  const byNorm = new Map(keys.map(k => [norm(k), k]))
  const specs = col.lines || [col.header]
  const lines = specs.map(spec => {
    const want = typeof spec === 'string' ? spec : spec.header
    const key = byNorm.get(norm(want)) || want
    return { header: want, strong: Boolean(spec?.strong), get: r => r.values?.[key] }
  })
  const first = lines[0]
  const creditKey = col.creditLine ? (byNorm.get(norm(col.creditLine)) || col.creditLine) : null
  const value = col.amount
    ? r => Number(first.get(r)) || (creditKey ? Number(r.values?.[creditKey]) || 0 : 0)
    : /date|dt$/i.test(norm(first.header)) ? r => dateKey(first.get(r)) ?? 0 : undefined
  return {
    key: `c${index}:${col.label}`,
    label: col.label,
    lines,
    creditKey,
    center: Boolean(col.amount),
    value,
    text: r => [
      ...lines.map(l => text(l.get(r))), creditKey ? text(r.values?.[creditKey]) : '',
      ...(col.label === 'Instrument / cheque' ? [r.match?.status, ...matchDetails(r.match)] : []),
    ].filter(Boolean).join(' '),
    render: r => {
      if (col.amount) {
        const v = first.get(r)
        const cr = creditKey ? r.values?.[creditKey] : null
        if (!has(v) && !Number(cr)) return <span className="none">—</span>
        return <div className="stacked-cell">
          {(has(v) && (Number(v) || !Number(cr))) && <span className="amt account-amount">{typeof v === 'number' ? formatPlain(v) : String(v)}</span>}
          {Number(cr) ? <span className="amt account-amount credit-line">Cr {formatPlain(cr)}</span> : null}
        </div>
      }
      const shown = lines.filter(l => has(l.get(r)))
      const match = col.label === 'Instrument / cheque' ? r.match : null
      if (!shown.length && !match) return <span className="none">—</span>
      const sheetLines = shown.map(l => <span key={l.header} className={l.strong ? 'stack-line strong' : 'stack-line'}>{String(l.get(r))}</span>)
      // The rule, the bank row(s) it matched and the reason show in the hover tooltip.
      if (match) return <div className="cell">
        <RefGlow tone={matchTone(match.status)} label={`${match.status} · ${match.rule} rule`} reason={matchDetails(match).join('\n')} className="stacked">{sheetLines}</RefGlow>
        <PendingLine change={r._pendingEdit} />
      </div>
      return <div className="stacked-cell">{sheetLines}{col.label === 'Instrument / cheque' && <PendingLine change={r._pendingEdit} />}</div>
    },
  }
}

// Statement of Account rows in the Food Collection layout:
// Party | Voucher (date, type, number) | Amount | Received (the bank line it matched) | Instrument/cheque (status pill)
function soaColumns(keys, bank) {
  const byNorm = new Map(keys.map(k => [norm(k), k]))
  const field = (...names) => r => {
    for (const name of names) {
      const key = byNorm.get(norm(name))
      if (key && has(r.values?.[key])) return r.values[key]
    }
    return null
  }
  const party = field('Particulars', 'Party', 'Ledger')
  const remarks = field('Remarks', 'Narration')
  const vDate = field('Voucher Date', 'Date')
  const vType = field('Type', 'Voucher Type')
  const vNo = field('Voucher Number', 'Voucher No')
  const debit = field('Debit')
  const credit = field('Credit')
  const instrument = field('InstrumentNumber', 'Instrument Number', 'Instrument No')
  const instrumentDate = field('InstrumentDate', 'Instrument Date')
  const label = bank.toUpperCase()
  const bankAmount = r => {
    const b = r.match?.bank
    return b ? Number(r.match.compared_with === 'bank debit' ? b.debit : b.credit) || Number(b.credit) || Number(b.debit) || 0 : 0
  }
  return [
    {
      key: 'party', label: 'Party', text: r => [party(r), remarks(r)].filter(has).join(' '),
      render: r => <div className="cell"><b>{display(party(r))}</b>{has(remarks(r)) && <span className="sub">{String(remarks(r))}</span>}</div>,
    },
    {
      key: 'voucher', label: 'Voucher', value: r => dateKey(vDate(r)) ?? 0, text: r => [vDate(r), vType(r), vNo(r)].filter(has).join(' '),
      render: r => <div className="cell"><span className="sub">{display(vDate(r))}</span><span className="sub">{display(vType(r))}</span><b>{display(vNo(r))}</b></div>,
    },
    {
      key: 'amount', label: 'Amount', numeric: true, value: r => Number(debit(r)) || Number(credit(r)) || 0, text: r => [debit(r), credit(r)].filter(has).join(' '),
      render: r => (Number(debit(r)) ? <span className="amt">{formatAmount(debit(r))}</span>
        : Number(credit(r)) ? <span className="amt">Cr {formatAmount(credit(r))}</span> : <span className="none">—</span>),
    },
    {
      key: 'received', label: 'Received', numeric: true, value: bankAmount,
      text: r => [r.match?.bank?.date, bankAmount(r) || ''].filter(has).join(' '),
      render: r => {
        const b = r.match?.bank
        if (!b) return <span className="none">—</span>
        return <div className="cell"><span className="sub">{r.match.deposit ? `${label} reject row` : `${label} bank`}</span><span className="sub">{display(b.date)}</span><span className="money">{formatPlain(bankAmount(r))}</span></div>
      },
    },
    {
      key: 'instrument', label: 'Instrument/cheque',
      text: r => [instrument(r), instrumentDate(r), r.match?.status, ...matchDetails(r.match)].filter(has).join(' '),
      render: r => {
        const m = r.match
        const lines = <>{has(instrument(r)) ? <b>{String(instrument(r))}</b> : <span className="none">No instrument</span>}{has(instrumentDate(r)) && <span className="sub">{String(instrumentDate(r))}</span>}</>
        if (!m) return <div className="cell">{lines}<PendingLine change={r._pendingEdit} /></div>
        const status = m.status === 'Not matched' ? 'Mismatch' : m.status
        return <div className="cell">
          <RefGlow tone={matchTone(m.status)} label={[status, m.rule && `${m.rule} rule`].filter(Boolean).join(' · ')} reason={matchDetails(m).join('\n')} className="stacked">{lines}</RefGlow>
          <PendingLine change={r._pendingEdit} />
        </div>
      },
    },
  ]
}
