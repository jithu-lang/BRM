import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { useAuth } from '../../auth/AuthProvider'
import { DateRangeButton } from '../../components/GlobalBar'
import { EntryEditButton, editTargetOf, pendingKeyOf } from '../../components/EditEntryDialog'
import Icon from '../../components/Icons'
import { formatAmount, formatPlain, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { SOURCES, sourceOf } from '../mismatch/entries'
import DeskTable, { exportCsv, printTable, sortRows } from './DeskTable'
import { isoOf, useBankLines, useBookSplit } from './deskData'
import { useMatch } from './MatchContext'
import { ReverseIcon } from './FlipPill'
import { closest, compare } from './scoring'
import { useSessionState, useTableDays } from '../../lib/useSessionState'

// Bank Statement ⇄ Mismatched / Matched review desk.
//  Mismatched face: only the bank lines and book entries that are NOT matched. Click an entry on
//  either side: its closest relatives on the other side light up (best first, with a score) and the
//  dock compares the pair — amount, reference, date, party. Match (Enter) records the pair by hand.
//  Matched face: only matched pairs; row n on the left is paired with row n on the right, both
//  tables scroll together. Click a pair to see why it matched; manual pairs can be unmatched.

const BANK_SOURCES = [{ key: 'bank_statement', label: 'Bank statement' }, { key: 'tmb', label: 'TMB' }, { key: 'hdfc', label: 'HDFC' }, { key: 'same_remarks', label: 'Same remarks' }]
const niceDate = value => { const iso = isoOf(value); return iso ? formatDay(iso, false) : (value || '—') }
const daysLabel = days => (days.length > 1 ? `${days[0]}_to_${days[days.length - 1]}` : days[0] || 'all')
const SPLIT_KEY = 'brm-desk-split'
const readSplit = () => { try { return Math.min(70, Math.max(30, Number(window.localStorage.getItem(SPLIT_KEY)) || 50)) } catch { return 50 } }

function useSearchSort(rows, columns, query) {
  const [sort, setSort] = useState({ key: null, dir: 'asc' })
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const hits = q ? rows.filter(r => columns.some(c => c.text && String(c.text(r)).toLowerCase().includes(q))) : rows
    return sortRows(hits, columns, sort)
  }, [rows, columns, query, sort])
  const onSort = key => setSort(prev => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  return { shown, sort, onSort }
}

// ---- Columns: only what is needed to match / correct -------------------------------------------
function bankColumns(matchedMode, actions) {
  return [
    { key: 'date', label: 'Date', pct: matchedMode ? 19 : 15, min: matchedMode ? 124 : 92, text: r => niceDate(r.date), sort: r => r.isoDate },
    { key: 'remarks', label: 'Remarks', min: 150, text: r => [r._pendingBank?.remarks ?? r.remarks, r.sameRemarks && 'same remarks'].filter(Boolean).join(' '),
      render: r => (r.sameRemarks
        ? <span className="dt-party"><span className="dt-clamp">{(r._pendingBank?.remarks ?? r.remarks) || '—'}</span><small><span className="src-tag src-same">{r.sameRemarks.index} of {r.sameRemarks.count}</span>same remarks · {String(r.source === 'bank_statement' ? 'Bank' : r.source).toUpperCase()}</small></span>
        : <span className="dt-clamp">{(r._pendingBank?.remarks ?? r.remarks) || '—'}</span>) },
    { key: 'chq', label: 'Chq No', pct: 13, min: 74, text: r => r._pendingBank?.chq_no ?? r.chq, render: r => (r._pendingBank?.chq_no ?? r.chq) || <span className="none">—</span> },
    ...(matchedMode
      ? [{ key: 'amount', label: 'Amount', pct: 16, min: 96, num: true, text: r => formatPlain(r.amount), sort: r => r.amount,
          render: r => <span className={`amt-cell ${r.side}`}><b>{formatPlain(r.amount)}</b><small>{r.side === 'credit' ? 'Cr' : 'Dr'}</small></span> }]
      : [
          { key: 'debit', label: 'Debit', pct: 14, min: 84, num: true, text: r => (r.debit ? formatPlain(r.debit) : ''), sort: r => r.debit, render: r => (r.debit ? formatPlain(r.debit) : <span className="none">—</span>) },
          { key: 'credit', label: 'Credit', pct: 14, min: 84, num: true, text: r => (r.credit ? formatPlain(r.credit) : ''), sort: r => r.credit, render: r => (r.credit ? <b>{formatPlain(r.credit)}</b> : <span className="none">—</span>) },
    ]),
    ...(actions ? [{ key: 'act', label: '', srLabel: 'Edit bank entry', pct: 8, min: 48, render: actions }] : []),
  ]
}

function bookColumns(matchedMode, actions) {
  return [
    { key: 'date', label: 'Date', pct: matchedMode ? 19 : 15, min: matchedMode ? 124 : 92, text: r => niceDate(r.date), sort: r => isoOf(r.date) || r.reportDate },
    { key: 'party', label: 'Party', min: 150, text: r => [r.party, sourceOf(r.source).short, r.document].filter(Boolean).join(' · '),
      render: r => <span className="dt-party"><b>{r.party || '—'}</b><small><span className={`src-tag src-${r.source}`}>{sourceOf(r.source).short}</span>{[r.code, r.document].filter(has).join(' · ')}</small></span> },
    { key: 'ref', label: 'Reference', pct: 16, min: 84, text: r => r.reference || '', render: r => <span className="dt-ref">{r.reference || <span className="none">—</span>}</span> },
    { key: 'amount', label: 'Amount', pct: 16, min: 96, num: true, text: r => formatPlain(r.amount), sort: r => r.amount, render: r => <b>{formatAmount(r.amount)}</b> },
    ...(matchedMode ? [] : [{ key: 'act', label: '', srLabel: 'Correct', pct: 8, min: 48, render: actions }]),
  ]
}

// ---- Dock: the pair being looked at -------------------------------------------------------------
const CHECK = {
  amount: { same: ['ok', 'Exact amount (+40)'], close: ['warn', 'Amount within 1% (+22)'], side: ['bad', 'Amount is on the wrong side (+0)'], none: ['bad', 'Different amount (+0)'] },
  reference: { full: ['ok', 'Full UPI ID found (+40)'], same: ['ok', 'Reference found (+35)'], cheque: ['ok', 'Cheque number found (+35)'], last4: ['ok', 'Transfer last four digits match (+35)'], different: ['bad', 'References differ (−10)'], missing: ['muted', 'No usable reference (+0)'] },
}

function Checks({ c }) {
  const [aTone, aText] = CHECK.amount[c.amount.level]
  const [rTone, rText] = CHECK.reference[c.reference]
  const dTone = c.datePoints === 10 ? 'ok' : c.datePoints > 0 ? 'warn' : 'muted'
  const dText = c.days === null ? 'No date to compare (+0)' : c.days === 0 ? 'Same day (+10)' : `${c.days} ${c.days === 1 ? 'day' : 'days'} apart (+${c.datePoints})`
  return (
    <ul className="md-checks">
      <li className={aTone}>{aText}{c.amount.level !== 'same' && c.amount.diff ? <small> · Δ {formatAmount(Math.abs(c.amount.diff))}</small> : null}</li>
      <li className={rTone}>{rText}</li>
      <li className={dTone}>{dText}</li>
      {c.paymentMode?.book && c.paymentMode?.bank && <li className={c.paymentMode.same ? 'ok' : 'muted'}>{c.paymentMode.same ? 'Payment mode agrees (+5)' : 'Payment modes differ (+0)'}</li>}
      {c.party > 0 && <li className="ok">Party name words match (+{c.party})</li>}
    </ul>
  )
}

function BookCard({ book }) {
  if (!book) return <div className="md-card empty"><span>Click an entry in the books table</span></div>
  return (
    <div className="md-card">
      <span className="md-kicker"><span className={`src-tag src-${book.source}`}>{sourceOf(book.source).short}</span>{niceDate(book.date)}</span>
      <b className="md-title">{book.party || '—'}</b>
      <span className="md-sub">{[book.reference && `Ref ${book.reference}`, book.document].filter(Boolean).join(' · ') || '—'}</span>
      <strong className="md-amount">{formatAmount(book.amount)}</strong>
    </div>
  )
}

// The book entry corrected in the match bar ("Edit entry"): saved as a new entry, the original stays
// marked reversed (like reversing a journal).
function BookEditor({ book, draft, onChange }) {
  const set = field => e => onChange(prev => ({ ...prev, [field]: e.target.value }))
  return (
    <div className="md-card md-editor">
      <span className="md-kicker"><span className={`src-tag src-${book.source}`}>{sourceOf(book.source).short}</span>Edit entry</span>
      <div className="md-fields">
        <label>Date<input type="date" value={draft.date} onChange={set('date')} /></label>
        <label>Amount<input type="number" step="0.01" min="0" value={draft.amount} onChange={set('amount')} /></label>
        <label className="wide">Party<input value={draft.party} onChange={set('party')} /></label>
        <label className="wide">Reference<input value={draft.ref} onChange={set('ref')} placeholder="Instrument / cheque / UTR" /></label>
      </div>
      <span className="md-sub">Was: {[niceDate(book.date), book.reference && `Ref ${book.reference}`, formatAmount(book.amount)].filter(Boolean).join(' · ')}</span>
    </div>
  )
}

const BANK_EDIT_FIELDS = [
  ['remarks', 'Remarks'], ['chq_no', 'Cheque number'], ['py_no', 'PY number'], ['particulars', 'Particulars'],
]

function BankEditor({ line, draft, onChange }) {
  const set = field => e => onChange(prev => ({ ...prev, [field]: e.target.value }))
  return (
    <div className="md-card md-editor md-bank-editor">
      <span className="md-kicker"><span className="src-tag src-bank">Bank</span>Edit bank entry</span>
      <div className="md-fields">
        <label>Date<input value={niceDate(line.date)} readOnly /></label>
        <label>Amount<input value={formatAmount(line.amount)} readOnly /></label>
        {BANK_EDIT_FIELDS.map(([field, label]) => (
          <label key={field} className={field === 'particulars' ? 'wide' : ''}>{label}
            <input value={draft[field]} onChange={set(field)} aria-label={label} />
          </label>
        ))}
      </div>
      <span className="md-sub">Date and amount are locked. Changes are staged for review.</span>
    </div>
  )
}

function sourceField(row, names) {
  const raw = row?.values && typeof row.values === 'object' ? row.values
    : row?.raw_json && typeof row.raw_json === 'object' ? row.raw_json : row || {}
  const normalized = name => String(name).toLowerCase().replace(/[^a-z0-9]/g, '')
  const wanted = new Set(names.map(normalized))
  const hit = Object.entries(raw).find(([key]) => wanted.has(normalized(key)))
  return hit?.[1] == null ? '' : String(hit[1])
}

// Same Remarks review of a line matched on the desk (mapped to the book entry it settled).
async function saveRemarkReview(book, line, match, note) {
  const type = book.source === 'collection' ? 'collection' : book.source === 'receipt' ? 'receipt' : 'other'
  const ref = book.source === 'collection' ? (book.row?.collection_number || book.reference)
    : book.source === 'receipt' ? (book.row?.brt?.vr_no || book.document) : `${sourceOf(book.source).short} ${book.reference || book.document || ''}`.trim()
  const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/same-remarks/reviews`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ bank_role: line.role, bank_row_id: line.id, report_date: line.reportDate, mapped_type: type,
      mapped_ref: String(ref || match?.match_uid || '').slice(0, 255), note: [`Matched on the desk · ${match?.match_uid || ''}`, note].filter(Boolean).join(' · ') }),
  })
  const { rawText, data } = await parseResponse(response)
  if (!response.ok) throw new Error(describeError(data, rawText, response.status))
  return data
}

function BankCard({ line }) {
  if (!line) return <div className="md-card empty"><span>Click a line in the bank statement</span></div>
  return (
    <div className="md-card">
      <span className="md-kicker"><span className="src-tag src-bank">{line.source === 'bank_statement' ? 'Bank' : line.source.toUpperCase()}</span>{niceDate(line.date)}{line.stub ? ' · not in these dates' : ''}</span>
      <b className="md-title md-remarks">{line.remarks || '—'}</b>
      <span className="md-sub">{line.chq ? `Chq ${line.chq}` : 'No cheque number'}</span>
      <strong className="md-amount">{formatAmount(line.amount)} <small>{line.side === 'credit' ? 'credit' : 'debit'}</small></strong>
    </div>
  )
}

function ScoreRing({ score }) {
  const tone = score >= 75 ? 'ok' : score >= 45 ? 'warn' : 'bad'
  return (
    <span className={`score-ring ${tone}`} style={{ '--p': `${score}%` }} aria-label={`Match score ${score} percent`}>
      <span>{score}<small>%</small></span>
    </span>
  )
}

// ---- The desk -----------------------------------------------------------------------------------
const plain = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '')

export default function MatchDesk() {
  const { can } = useAuth()
  const { reportDate, rangeActive, rangeDates, setView, setEditing, decorateRow, uploadedFiles, effectiveEdits, stageEdit } = useReport()
  const { mode, bankKeys, createMatch, removeMatch, lastAction, clearLastAction } = useMatch()
  const matchedMode = mode === 'matched'

  // Dates: each table has its own; on the Matched face the pairs share the books' dates.
  const pageDays = useMemo(() => (rangeActive ? rangeDates : [reportDate]).filter(Boolean), [rangeActive, rangeDates, reportDate])
  // Kept when leaving the page and coming back; reset when the page's own date changes.
  const [bankDays, setBankDays] = useTableDays('brm-desk-bank-days', pageDays)
  const [bookDays, setBookDays] = useTableDays('brm-desk-book-days', pageDays)
  const effBankDays = matchedMode ? bookDays : bankDays
  const unionDays = useMemo(() => [...new Set([...effBankDays, ...bookDays])].sort(), [effBankDays, bookDays])

  const [bankSource, setBankSource] = useSessionState('brm-desk-bank-source', 'bank_statement')
  const [bookSource, setBookSource] = useSessionState('brm-desk-book-source', 'all')
  const [bankQuery, setBankQuery] = useSessionState('brm-desk-bank-query', '')
  const [bookQuery, setBookQuery] = useSessionState('brm-desk-book-query', '')
  const bank = useBankLines(bankSource, effBankDays)
  const books = useBookSplit(unionDays)

  const inBookDays = useCallback(item => bookDays.includes(item.reportDate) || bookDays.includes(isoOf(item.date)), [bookDays])
  const bySource = item => bookSource === 'all' || item.source === bookSource

  // The bank line a match points at, as a key of the lines shown. The date's "Bank statement" is
  // usually the TMB / HDFC upload itself, so a Tally match recorded on a TMB / HDFC line is the same
  // line of the Bank statement tab when that line has the same row, remarks and amount.
  const lineByKey = useMemo(() => new Map(bank.lines.map(l => [l.key, l])), [bank.lines])
  const linkKey = useCallback(link => {
    if (!link || link.id == null) return null
    const own = `${link.source}:${link.id}`
    if (lineByKey.has(own)) return own
    // The same row under its other name: Bank statement <-> the TMB / HDFC upload it came from.
    const alternatives = link.source === 'bank_statement' ? ['tmb', 'hdfc'] : link.source === 'tmb' || link.source === 'hdfc' ? ['bank_statement'] : []
    for (const other of alternatives) {
      const line = lineByKey.get(`${other}:${link.id}`)
      const remarksAgree = !link.remarks || plain(line?.remarks) === plain(link.remarks) || plain(line?.remarks).includes(plain(link.remarks))
      if (line && Math.abs((line.amount || 0) - (link.amount || 0)) < 0.01 && remarksAgree) return line.key
    }
    return own
  }, [lineByKey])
  const onThisBank = useCallback(item => {
    const key = linkKey(item.link) || ''
    return bankSource === 'same_remarks' ? lineByKey.has(key) : key.startsWith(`${bankSource}:`)
  }, [linkKey, bankSource, lineByKey])

  // Bank lines already taken by a match (reconciliation, Statement of Account / Tally rules, or by hand).
  const takenBank = useMemo(() => {
    const keys = new Set(bankKeys)
    books.matched.forEach(item => { const key = linkKey(item.link); if (key) keys.add(key) })
    return keys
  }, [books.matched, bankKeys, linkKey])

  // ---- Mismatched face rows
  const openBank = useMemo(() => bank.lines.filter(l => !l.autoMatched && !takenBank.has(l.key)), [bank.lines, takenBank])
  const openBooksAll = useMemo(() => books.open.filter(inBookDays), [books.open, inBookDays])
  const openBooks = useMemo(() => openBooksAll.filter(bySource), [openBooksAll, bookSource])
  // Originals reversed by a journal: listed after the open entries, greyed, with their note.
  const reversedBooks = useMemo(() => (books.reversed || []).filter(inBookDays).filter(bySource), [books.reversed, inBookDays, bookSource])

  // ---- Matched face: pairs (book entry, bank line) of the selected bank source
  const pairs = useMemo(() => {
    if (!matchedMode) return []
    const used = new Set()
    const out = books.matched.filter(inBookDays).filter(bySource).filter(onThisBank).map(book => {
      const key = linkKey(book.link)
      used.add(key)
      const line = lineByKey.get(key) || {
        key: `stub:${book.key}`, source: bankSource, id: book.link.id, stub: true, date: book.link.date || '', isoDate: isoOf(book.link.date),
        remarks: book.link.remarks || '', chq: book.link.chq || '', amount: book.link.amount, debit: 0, credit: book.link.amount, side: 'credit',
      }
      return { book, line }
    })
    if (bookSource === 'all') {
      // matched bank lines whose book entry is outside these dates / files: still shown, as a pair
      bank.lines.filter(l => (l.autoMatched || takenBank.has(l.key)) && !used.has(l.key)).forEach(line => out.push({
        line,
        book: { key: `orph:${line.key}`, source: 'collection', party: line.collection ? `Collection ${line.collection}` : 'Matched entry', reference: line.brt || line.collection,
          amount: line.amount, date: line.date, status: 'Matched', tone: 'ok', link: { how: 'Linked in the reconciliation', source: bankSource } },
      }))
    }
    return out.sort((a, b) => String(a.line.isoDate).localeCompare(String(b.line.isoDate)) || a.line.amount - b.line.amount)
  }, [matchedMode, bank.lines, lineByKey, books.matched, inBookDays, bookSource, bankSource, takenBank, onThisBank, linkKey])

  // ---- Selection
  const [sel, setSel] = useState(null)      // { side: 'bank' | 'books', key }
  const [pin, setPin] = useState(null)      // the other side's row the reviewer chose by hand (key)
  const [candIndex, setCandIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [revSel, setRevSel] = useState(null) // a reversed original (journal) being looked at
  const [draft, setDraft] = useState(null)   // { key, date, party, ref, amount }: the book entry being corrected
  const [bankDraft, setBankDraft] = useState(null)
  useEffect(() => { setSel(null); setPin(null); setCandIndex(0); setError(''); setRevSel(null); setDraft(null); setBankDraft(null) }, [mode, bankSource, bookSource, bankDays, bookDays])

  // rows as shown in each table
  const rawBankRowsBase = matchedMode ? pairs.map((p, i) => ({ ...p.line, key: `p${i}|${p.line.key}`, pairIndex: i, pair: p })) : openBank
  const bankRowsBase = rawBankRowsBase.map(r => {
    const role = r.role || (r.source === 'tmb' ? 'tmb_bank_statement' : r.source === 'hdfc' ? 'hdfc_bank_statement'
      : uploadedFiles?.bank_statement?.source_role || 'bank_statement')
    const editTarget = { target: role, role, row_id: r.id, field: 'chq_no', initialValue: r.chq || '' }
    const pending = Object.fromEntries(BANK_EDIT_FIELDS.map(([field]) => [field, effectiveEdits?.get(pendingKeyOf({ target: role, row_id: r.id, field }))?.after]))
    const decorated = decorateRow ? decorateRow({ ...r, _editTarget: editTarget }) : r
    return { ...decorated, _pendingBank: pending }
  })
  const bookRowsBase = matchedMode ? pairs.map((p, i) => ({ ...p.book, key: `p${i}|${p.book.key}`, pairIndex: i, pair: p })) : [...openBooks, ...reversedBooks]

  const actions = r => (r.tally
    ? <button type="button" className="icon-btn" aria-label="Open in Tally" onClick={e => { e.stopPropagation(); setView('tally') }}>↗</button>
    : can.edit && editTargetOf(r.row)
      ? <EntryEditButton label={`Correct ${r.party || 'entry'}`} onClick={e => { e.stopPropagation(); setEditing(decorateRow ? decorateRow(r.row) : r.row) }} />
      : null)
  const makeBankDraft = bankLine => {
    if (!bankLine || bankLine.id == null || bankLine.stub) return null
    const role = bankLine.role || (bankLine.source === 'tmb' ? 'tmb_bank_statement' : bankLine.source === 'hdfc' ? 'hdfc_bank_statement'
      : uploadedFiles?.bank_statement?.source_role || 'bank_statement')
    const raw = bankLine.row
    const initial = Object.fromEntries(BANK_EDIT_FIELDS.map(([field]) => [field,
      field === 'remarks' ? bankLine.remarks || sourceField(raw, ['remarks', 'narration'])
        : field === 'chq_no' ? bankLine.chq || sourceField(raw, ['chq_no', 'chq no', 'cheque_no', 'cheque no'])
          : sourceField(raw, [field, field.replace('_', ' ')])]))
    BANK_EDIT_FIELDS.forEach(([field]) => { initial[field] = effectiveEdits?.get(pendingKeyOf({ target: role, row_id: bankLine.id, field }))?.after ?? initial[field] })
    return { key: bankLine.key, role, row_id: bankLine.id, report_date: bankLine.reportDate || reportDate, original: { ...initial }, ...initial }
  }
  const bankEditActions = r => {
    if (!can.admin || r.id == null || r.stub) return null
    return <EntryEditButton label={`Edit bank entry ${r.chq || r.id}`} title="Edit bank entry" onClick={e => {
      e.stopPropagation()
      const selectedLine = matchedMode ? r.pair?.line || r : r
      setError(''); setNote(''); setPin(null); setCandIndex(0)
      if (matchedMode) setPairSel(r.pairIndex)
      else setSel({ side: 'bank', key: r.key })
      setDraft(null)
      setBankDraft(makeBankDraft(selectedLine))
    }} />
  }
  const bCols = useMemo(() => bankColumns(matchedMode, can.admin ? bankEditActions : null), [matchedMode, can.admin, uploadedFiles, reportDate, effectiveEdits])
  const kCols = useMemo(() => bookColumns(matchedMode, actions), [matchedMode, can.edit, decorateRow])

  // Matched face: one search / sort for the pairs, so the rows stay side by side.
  const [pairSort, setPairSort] = useState({ side: null, key: null, dir: 'asc' })
  const bankSS = useSearchSort(bankRowsBase, bCols, matchedMode ? '' : bankQuery)
  const bookSS = useSearchSort(bookRowsBase, kCols, matchedMode ? '' : bookQuery)
  const pairedRows = useMemo(() => {
    if (!matchedMode) return null
    const q = (bankQuery || bookQuery).trim().toLowerCase()
    let idx = pairs.map((_, i) => i)
    if (q) idx = idx.filter(i => [...bCols.map(c => c.text?.(bankRowsBase[i])), ...kCols.map(c => c.text?.(bookRowsBase[i]))].join(' ').toLowerCase().includes(q))
    if (pairSort.key) {
      const cols = pairSort.side === 'bank' ? bCols : kCols
      const rows = pairSort.side === 'bank' ? bankRowsBase : bookRowsBase
      const sorted = sortRows(idx.map(i => rows[i]), cols, pairSort)
      idx = sorted.map(r => r.pairIndex)
    }
    return { bank: idx.map(i => bankRowsBase[i]), books: idx.map(i => bookRowsBase[i]) }
  }, [matchedMode, pairs, bankQuery, bookQuery, pairSort, bCols, kCols])
  const bankShown = matchedMode ? pairedRows.bank : bankSS.shown
  const bookShown = matchedMode ? pairedRows.books : bookSS.shown
  const sortFor = side => (matchedMode
    ? { sort: pairSort.side === side ? pairSort : { key: null, dir: 'asc' },
        onSort: key => setPairSort(prev => (prev.side === side && prev.key === key ? { side, key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { side, key, dir: 'asc' })) }
    : (side === 'bank' ? bankSS : bookSS))

  // ---- Suggestions (Mismatched face)
  const selected = sel && (sel.side === 'bank' ? openBank : openBooksAll).find(r => r.key === sel.key)
  const others = sel ? (sel.side === 'bank' ? openBooksAll.filter(bySource) : openBank) : []
  const cands = useMemo(() => (!matchedMode && selected ? closest(selected, sel.side, others) : []), [matchedMode, selected, sel, others])
  const pinned = pin && others.find(r => r.key === pin)
  const counterpart = pinned || cands[candIndex]?.item || null
  const book = sel?.side === 'books' ? selected : counterpart
  const line = sel?.side === 'bank' ? selected : counterpart
  const editing = Boolean(book && draft && draft.key === book.key)
  const editedBook = editing ? { ...book, date: draft.date || book.date, party: draft.party, reference: draft.ref, amount: Number(draft.amount) || 0 } : book
  const comparison = editedBook && line ? compare(editedBook, line) : null

  // ---- Matched face selection: a pair
  const [pairSel, setPairSel] = useState(null)
  const activePair = matchedMode && pairSel !== null ? pairs[pairSel] : null
  const bankEditingLine = line || activePair?.line
  const bankEditing = Boolean(bankEditingLine && bankDraft && bankDraft.key === bankEditingLine.key)

  const marks = useMemo(() => {
    const bankMarks = {}
    const bookMarks = {}
    if (matchedMode) {
      bankShown.forEach(r => { bankMarks[r.key] = { pair: r.pairIndex + 1, selected: r.pairIndex === pairSel } })
      bookShown.forEach(r => { bookMarks[r.key] = { pair: r.pairIndex + 1, selected: r.pairIndex === pairSel } })
      return { bank: bankMarks, books: bookMarks }
    }
    if (!sel) return { bank: bankMarks, books: bookMarks }
    const mine = sel.side === 'bank' ? bankMarks : bookMarks
    const theirs = sel.side === 'bank' ? bookMarks : bankMarks
    mine[sel.key] = { selected: true }
    cands.forEach((c, i) => { theirs[c.item.key] = { score: c.score, best: !pinned && i === candIndex } })
    if (pinned) theirs[pinned.key] = { ...(theirs[pinned.key] || {}), selected: true, score: comparison?.score }
    return { bank: bankMarks, books: bookMarks }
  }, [matchedMode, bankShown, bookShown, pairSel, sel, cands, candIndex, pinned, comparison])

  const focus = matchedMode
    ? { bank: pairSel !== null ? bankShown.find(r => r.pairIndex === pairSel)?.key : null, books: pairSel !== null ? bookShown.find(r => r.pairIndex === pairSel)?.key : null }
    : { bank: sel?.side === 'books' ? counterpart?.key : null, books: sel?.side === 'bank' ? counterpart?.key : null }

  const click = side => r => {
    setError('')
    if (matchedMode) { setPairSel(prev => (prev === r.pairIndex ? null : r.pairIndex)); return }
    if (r.reversed) { setSel(null); setPin(null); setDraft(null); setBankDraft(null); setRevSel(prev => (prev?.key === r.key ? null : r)); return }
    setRevSel(null); setDraft(null); setBankDraft(null)
    if (!sel || sel.side === side) {
      if (sel?.key === r.key) { setSel(null); setPin(null); return }
      setSel({ side, key: r.key }); setPin(null); setCandIndex(0); setNote('')
    } else {
      setPin(prev => (prev === r.key ? null : r.key))
    }
  }
  const clear = () => { setSel(null); setPin(null); setCandIndex(0); setPairSel(null); setError(''); setNote(''); setRevSel(null); setDraft(null); setBankDraft(null) }
  const startEdit = () => {
    if (!book) return
    setBankDraft(can.admin ? makeBankDraft(line) : null)
    setDraft({ key: book.key, date: isoOf(book.date) || book.reportDate || '', party: book.party || '', ref: book.reference || '', amount: String(book.amount ?? '') })
  }

  const stageBankChanges = () => {
    if (!bankDraft || !bankEditingLine || !stageEdit) return
    const changed = BANK_EDIT_FIELDS.filter(([field]) => String(bankDraft[field] ?? '').trim() !== String(bankDraft.original[field] ?? '').trim())
    if (!changed.length) { setBankDraft(null); return }
    if (changed.some(([field]) => !String(bankDraft[field] ?? '').trim())) {
      setError('Bank fields cannot be empty. Restore the original value or enter a replacement.')
      return
    }
    const row = { report_date: bankDraft.report_date, customer_name: bankEditingLine.remarks || 'Bank statement entry', document_number: bankEditingLine.chq || '' }
    changed.forEach(([field]) => stageEdit(row, {
      target: bankDraft.role, role: bankDraft.role, row_id: bankDraft.row_id, field,
      initialValue: bankDraft.original[field] ?? '',
    }, String(bankDraft[field]).trim()))
    setBankDraft(null); setError('')
  }

  async function doMatch() {
    if (!book || !line || busy || !can.edit) return
    const journal = editing ? { date: draft.date || null, party: draft.party.trim() || null, ref: draft.ref.trim() || null, amount: Number(draft.amount) } : null
    if (journal && !(journal.amount > 0)) { setError('Enter the amount of the new entry.'); return }
    if (journal && !note.trim()) { setError('Write a note: why the entry is reversed and entered again.'); return }
    setBusy(true); setError('')
    try {
      const saved = await createMatch(book, line, note, journal)
      // A Same Remarks line: save its review too, so the Same Remarks module shows it as reviewed.
      if (line.sameRemarks && line.role) await saveRemarkReview(book, line, saved, note).catch(() => {})
      clear()
    } catch (err) {
      setError(err?.message || 'Could not save the match.')
    } finally { setBusy(false) }
  }
  async function doUnmatch(uid) {
    setBusy(true); setError('')
    try { await removeMatch(uid); setPairSel(null) } catch (err) { setError(err?.message || 'Could not unmatch.') } finally { setBusy(false) }
  }

  // Keyboard: Enter = match, Esc = clear, ← → = previous / next suggestion
  useEffect(() => {
    const onKey = e => {
      if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (e.key === 'Escape') clear()
      else if (!matchedMode && e.key === 'Enter' && book && line) { e.preventDefault(); doMatch() }
      else if (!matchedMode && cands.length > 1 && !pinned && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault()
        setCandIndex(i => (i + (e.key === 'ArrowRight' ? 1 : cands.length - 1)) % cands.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // re-bound each render: always sees the current pair

  // Both tables scroll together on the Matched face.
  const bankTable = useRef(null)
  const bookTable = useRef(null)
  const syncing = useRef(false)
  const syncFrom = from => () => {
    if (!matchedMode || syncing.current) return
    const a = from === 'bank' ? bankTable.current : bookTable.current
    const b = from === 'bank' ? bookTable.current : bankTable.current
    if (!a || !b) return
    syncing.current = true
    b.scrollTop = a.scrollTop
    window.requestAnimationFrame(() => { syncing.current = false })
  }

  // ---- Layout: swap by dragging a panel's handle; resize with the divider
  const [swapped, setSwapped] = useSessionState('brm-desk-swapped', false)
  const [dragging, setDragging] = useState('')
  const [split, setSplit] = useState(readSplit)
  const gridRef = useRef(null)
  const startDivider = e => {
    e.preventDefault()
    const rect = gridRef.current.getBoundingClientRect()
    const move = ev => setSplit(Math.min(70, Math.max(30, ((ev.clientX - rect.left) / rect.width) * 100)))
    const up = () => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up)
      document.body.classList.remove('col-resizing')
      setSplit(v => { try { window.localStorage.setItem(SPLIT_KEY, String(Math.round(v))) } catch { /* ignore */ } return v })
    }
    document.body.classList.add('col-resizing')
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up)
  }
  const panelDrop = target => ({
    onDragOver: e => { if (Array.from(e.dataTransfer?.types || []).includes('text/brm-desk')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move' } },
    onDrop: e => { const from = e.dataTransfer.getData('text/brm-desk'); if (!from) return; e.preventDefault(); if (from !== target) setSwapped(v => !v); setDragging('') },
  })
  const handle = name => (
    <span className="compare-drag-handle" draggable title="Drag to swap the two tables" aria-label="Drag to swap the tables"
      onDragStart={e => { e.dataTransfer.setData('text/brm-desk', name); e.dataTransfer.effectAllowed = 'move'; setDragging(name) }}
      onDragEnd={() => setDragging('')}>⠿</span>
  )

  const bookCounts = useMemo(() => {
    const list = matchedMode ? books.matched.filter(inBookDays).filter(onThisBank) : openBooksAll
    return list.reduce((n, i) => ({ ...n, [i.source]: (n[i.source] || 0) + 1, all: n.all + 1 }), { all: 0 })
  }, [matchedMode, books.matched, inBookDays, onThisBank, openBooksAll])
  const bookSources = [{ key: 'all', label: 'All', count: bookCounts.all }, ...SOURCES.filter(s => bookCounts[s.key]).map(s => ({ key: s.key, label: s.short, count: bookCounts[s.key] }))]
  const bankTotal = bankShown.reduce((t, r) => t + (r.amount || 0), 0)
  const bookTotal = bookShown.reduce((t, r) => t + (r.amount || 0), 0)
  const face = matchedMode ? 'Matched' : 'Mismatched'

  const toolbar = (side) => {
    const isBank = side === 'bank'
    const days = isBank ? effBankDays : bookDays
    const setDays = isBank && !matchedMode ? setBankDays : setBookDays
    const rows = isBank ? bankShown : bookShown
    const query = isBank ? bankQuery : bookQuery
    const cols = isBank ? bCols : kCols
    const title = isBank ? `${face} bank lines` : `${face} book entries`
    return (
      <div className="desk-tools">
        <DateRangeButton singlePill calendarStrip datesValue={days} onDatesChange={next => setDays(next.length ? next : pageDays)} loading={isBank ? bank.loading : books.loading} />
        <div className="desk-search-summary">
          <label className="register-search-combo desk-search">
            <Icon name="search" size={16} />
            <input value={isBank ? bankQuery : bookQuery} onChange={e => (isBank ? setBankQuery : setBookQuery)(e.target.value)} placeholder={matchedMode ? 'Search the pairs…' : 'Search…'} aria-label={`Search ${title}`} />
          </label>
          {query.trim() && <span className="desk-count" aria-live="polite">{rows.length.toLocaleString('en-IN')} · {formatAmount(isBank ? bankTotal : bookTotal)}</span>}
        </div>
        <button type="button" className="outline desk-action" title="Print" aria-label={`Print ${title}`} onClick={() => printTable(`${title} · ${days.join(', ')}`, cols, rows)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 8V3h10v5M7 17H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M7 14h10v7H7z"/><path d="M18 11h.01"/></svg>
        </button>
        <button type="button" className="outline blue desk-action" title="Export CSV" aria-label={`Export ${title} as CSV`} onClick={() => exportCsv(cols, rows, `${isBank ? bankSource : 'books'}_${face.toLowerCase()}_${daysLabel(days)}.csv`)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 17v4h14v-4"/></svg>
        </button>
      </div>
    )
  }

  const bankPanel = (
    <section key="bank" className={`compare-box desk-panel face-${matchedMode ? 'matched' : 'mismatched'} ${dragging === 'bank' ? 'is-dragging' : ''} ${dragging && dragging !== 'bank' ? 'can-drop' : ''}`} aria-label="Bank statement" {...panelDrop('bank')}>
      <div className="compare-box-head">
        <span><Icon name="bank" size={18} /> Bank statement <em className={`face-tag ${matchedMode ? 'ok' : 'bad'}`}>{face}</em></span>
        <div className="compare-head-actions">
          <button type="button" className="link-btn" onClick={() => setView('bank')}>Open full page</button>
          {handle('bank')}
        </div>
      </div>
      <div className="cmp-sources" role="group" aria-label="Bank statement to show">
        {BANK_SOURCES.map(s => <button key={s.key} type="button" className={bankSource === s.key ? 'active' : ''} aria-pressed={bankSource === s.key} onClick={() => setBankSource(s.key)}>{s.label}</button>)}
      </div>
      {toolbar('bank')}
      {bank.error && <div className="notice warn slim">{bank.error}</div>}
      <DeskTable ref={bankTable} id={`bank-${matchedMode ? 'm' : 'o'}`} columns={bCols} rows={bankShown} {...sortFor('bank')}
        rowKey={r => r.key} rowTone={() => (matchedMode ? 'ok' : 'bad')} marks={marks.bank} dim={!matchedMode && Boolean(sel)} paired={matchedMode}
        onRowClick={click('bank')} focusKey={focus.bank} onScroll={syncFrom('bank')} loading={bank.loading}
        rowTip={r => [`${niceDate(r.date)} · ${formatAmount(r.amount)}`, [r.remarks, r.chq && `Chq ${r.chq}`, r.collection && `Collection ${r.collection}`, r.stub && 'This line is outside the selected dates'].filter(Boolean).join('\n'), matchedMode ? 'ok' : 'bad']}
        emptyText={matchedMode ? 'No matched pairs for these dates.' : 'Every bank line of these dates is matched.'} />
    </section>
  )
  const bookPanel = (
    <section key="books" className={`compare-box desk-panel face-${matchedMode ? 'matched' : 'mismatched'} ${dragging === 'books' ? 'is-dragging' : ''} ${dragging && dragging !== 'books' ? 'can-drop' : ''}`} aria-label={`${face} book entries`} {...panelDrop('books')}>
      <div className="compare-box-head">
        <span><Icon name="layers" size={18} /> Books <em className={`face-tag ${matchedMode ? 'ok' : 'bad'}`}>{face}</em></span>
        <div className="compare-head-actions">{handle('books')}</div>
      </div>
      <div className="cmp-sources" role="group" aria-label="Book entries to show">
        {bookSources.map(s => <button key={s.key} type="button" className={bookSource === s.key ? 'active' : ''} aria-pressed={bookSource === s.key} onClick={() => setBookSource(s.key)}>{s.label}<span>{s.count.toLocaleString('en-IN')}</span></button>)}
      </div>
      {toolbar('books')}
      <DeskTable ref={bookTable} id={`books-${matchedMode ? 'm' : 'o'}`} columns={kCols} rows={bookShown} {...sortFor('books')}
        rowKey={r => r.key} rowTone={r => (r.reversed ? 'reversed' : r.tone)} marks={marks.books} dim={!matchedMode && Boolean(sel)} paired={matchedMode}
        onRowClick={click('books')} focusKey={focus.books} onScroll={syncFrom('books')} loading={books.loading}
        rowTip={r => [`${sourceOf(r.source).label} · ${r.status || face}`, matchedMode ? [r.link?.how, r.link?.uid && `Match id ${r.link.uid}`, r.link?.note].filter(Boolean).join('\n') : r.reason, r.tone]}
        emptyText={matchedMode ? 'No matched pairs for these dates.' : 'Every book entry of these dates is matched.'} />
    </section>
  )

  return (
    <div className={`match-desk ${matchedMode ? 'face-matched' : 'face-mismatched'} ${(!matchedMode && (sel || revSel)) || activePair ? 'has-dock' : ''}`}>
      <div className="desk-guide" aria-live="polite">
        <span className="dg-icon"><ReverseIcon size={16} /></span>
        {matchedMode
          ? <span><b>Matched pairs.</b> Row by row: each bank line on one side and the book entry it settled on the other. Click a pair to see how it matched.</span>
          : <ol>
              <li className={sel ? 'done' : 'now'}>Click an entry on either side</li>
              <li className={sel && counterpart ? 'done' : sel ? 'now' : ''}>Check its closest match, highlighted on the other side</li>
              <li className={sel && counterpart ? 'now' : ''}>Match <kbd>Enter</kbd> · skip <kbd>←</kbd><kbd>→</kbd> · clear <kbd>Esc</kbd></li>
            </ol>}
      </div>

      <div className="desk-grid" ref={gridRef} style={{ gridTemplateColumns: `minmax(0, ${split}fr) 14px minmax(0, ${100 - split}fr)` }}>
        {swapped ? bookPanel : bankPanel}
        <div className="cmp-divider" role="separator" aria-orientation="vertical" aria-label="Resize the two tables" tabIndex={0}
          title="Drag to resize · double-click for equal size" onPointerDown={startDivider}
          onDoubleClick={() => { setSplit(50); try { window.localStorage.setItem(SPLIT_KEY, '50') } catch { /* ignore */ } }}
          onKeyDown={e => { if (e.key === 'ArrowLeft') setSplit(s => Math.max(30, s - 2)); if (e.key === 'ArrowRight') setSplit(s => Math.min(70, s + 2)) }}>
          <span />
        </div>
        {swapped ? bankPanel : bookPanel}
      </div>

      {/* Dock: the pair under review */}
      {!matchedMode && sel && (
        <div className={`match-dock ${editing || bankEditing ? 'editing' : ''}`} role="region" aria-label="Pair under review">
          {editing ? <BookEditor book={book} draft={draft} onChange={setDraft} /> : <BookCard book={book} />}
          <div className="md-link">
            {comparison ? <ScoreRing score={comparison.score} /> : <span className="md-none">?</span>}
            {!pinned && cands.length > 1 && (
              <span className="md-nav">
                <button type="button" aria-label="Previous suggestion" onClick={() => setCandIndex(i => (i + cands.length - 1) % cands.length)}>‹</button>
                {candIndex + 1}/{cands.length}
                <button type="button" aria-label="Next suggestion" onClick={() => setCandIndex(i => (i + 1) % cands.length)}>›</button>
              </span>
            )}
            {pinned && <span className="md-picked">picked by you</span>}
          </div>
          {bankEditing ? <BankEditor line={line} draft={bankDraft} onChange={setBankDraft} /> : <BankCard line={line} />}
          <div className="md-side">
            {comparison ? <Checks c={comparison} /> : <p className="md-hint">No close match on the other side. Click one there to compare it.</p>}
            {comparison && can.edit && !bankEditing && <input className="md-note" value={note} onChange={e => setNote(e.target.value)}
              placeholder={editing ? 'Note (required): why the entry is reversed and entered again' : 'Note (optional)'} aria-label="Note for this match" />}
            <div className="md-actions">
              <button type="button" className="md-clear" onClick={() => {
                if (!editing && !bankEditing) clear()
                else { if (editing) setDraft(null); if (bankEditing) setBankDraft(null) }
              }}>{editing && bankEditing ? 'Cancel edits' : editing || bankEditing ? 'Cancel edit' : 'Clear'}</button>
              {bankEditing && can.admin && <button type="button" className="md-edit" onClick={stageBankChanges}>Apply bank changes</button>}
              {can.edit && book && !editing && !bankEditing && <button type="button" className="md-edit" onClick={startEdit} title="Edit the book entry before matching">Edit entry</button>}
              {can.edit && <button type="button" className="md-match" disabled={!comparison || busy || bankEditing} onClick={doMatch}>
                {busy ? 'Saving…' : editing ? 'Create new entry & match' : 'Match'} <kbd>⏎</kbd></button>}
            </div>
            {error && <p className="md-error">{error}</p>}
          </div>
        </div>
      )}
      {!matchedMode && revSel && (
        <div className="match-dock reversed" role="region" aria-label="Reversed entry">
          <BookCard book={revSel} />
          <div className="md-link"><span className="md-none">↺</span></div>
          <div className="md-card md-note-card"><span className="md-kicker">Journal</span>
            {revSel.reason.split('\n').map(line => <span key={line} className="md-sub">{line}</span>)}</div>
          <div className="md-side">
            <ul className="md-checks"><li className="muted">The corrected entry is on the Matched face.</li></ul>
            <div className="md-actions">
              <button type="button" className="md-clear" onClick={clear}>Close</button>
              {can.edit && <button type="button" className="md-unmatch" disabled={busy} onClick={() => doUnmatch(revSel.journalUid).then(() => setRevSel(null))}>{busy ? 'Undoing…' : 'Undo reversal'}</button>}
            </div>
            {error && <p className="md-error">{error}</p>}
          </div>
        </div>
      )}
      {activePair && (
        <div className={`match-dock matched ${bankEditing ? 'editing' : ''}`} role="region" aria-label="Matched pair">
          <BookCard book={activePair.book} />
          <div className="md-link"><span className="md-linked"><Icon name="refresh" size={18} /></span></div>
          {bankEditing ? <BankEditor line={activePair.line} draft={bankDraft} onChange={setBankDraft} /> : <BankCard line={activePair.line} />}
          <div className="md-side">
            <ul className="md-checks"><li className="ok">{activePair.book.link?.how || 'Matched'}</li>
              {activePair.book.link?.uid && <li className="muted">Match id {activePair.book.link.uid}</li>}
              {activePair.book.link?.note && <li className="muted">{activePair.book.link.note}</li>}</ul>
            <div className="md-actions">
              {bankEditing
                ? <button type="button" className="md-clear" onClick={() => setBankDraft(null)}>Cancel edit</button>
                : <button type="button" className="md-clear" onClick={clear}>Close</button>}
              {bankEditing && can.admin && <button type="button" className="md-edit" onClick={stageBankChanges}>Apply bank changes</button>}
              {activePair.book.link?.manual && can.edit && <button type="button" className="md-unmatch" disabled={busy} onClick={() => doUnmatch(activePair.book.link.uid)}>{busy ? 'Unmatching…' : activePair.book.journal ? 'Undo new entry' : 'Unmatch'}</button>}
            </div>
            {error && <p className="md-error">{error}</p>}
          </div>
        </div>
      )}
      <UndoToast action={lastAction} onClose={clearLastAction} />
    </div>
  )
}

// "Matched · MM-… · Undo" after a match (and the same after an unmatch).
function UndoToast({ action, onClose }) {
  const { createMatch, removeMatch } = useMatch()
  const [working, setWorking] = useState(false)
  useEffect(() => {
    if (!action) return undefined
    const timer = window.setTimeout(onClose, 8000)
    return () => window.clearTimeout(timer)
  }, [action, onClose])
  if (!action?.match) return null
  const m = action.match
  const undo = async () => {
    setWorking(true)
    try {
      if (action.type === 'matched') await removeMatch(m.match_uid, { silent: true })
      else await createMatch({ source: m.book.source, bookKey: m.book.key, reportDate: m.book.date, party: m.book.party, reference: m.book.ref, amount: m.book.amount },
        { source: m.bank.source, id: m.bank.id, reportDate: m.bank.date }, m.note || '', m.kind === 'journal' ? m.journal : null)
      onClose()
    } catch { /* stays; the user can retry */ } finally { setWorking(false) }
  }
  return (
    <div className={`undo-toast ${action.type}`} role="status">
      <span className="ut-icon">{action.type === 'matched' ? '✓' : '↺'}</span>
      <span><b>{action.type === 'matched' ? 'Matched' : 'Unmatched'}</b> {m.book.party || ''} · {formatAmount(m.book.amount || 0)} <small>{m.match_uid}</small></span>
      <button type="button" onClick={undo} disabled={working}>{working ? '…' : 'Undo'}</button>
    </div>
  )
}
