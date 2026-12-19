import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { useAuth } from '../../auth/AuthProvider'
import { DateRangeButton } from '../../components/GlobalBar'
import { EntryDeleteButton, EntryEditButton, canDeleteTarget, deleteTargetOf, editTargetOf } from '../../components/EditEntryDialog'
import Icon, { ToolButton } from '../../components/Icons'
import SearchToggle from '../../components/SearchToggle'
import FaceSwitch from './FaceSwitch'
import { formatAmount, formatPlain, has } from '../../lib/format'
import { formatDay, validIso } from '../../lib/dates'
import { SOURCES, sourceOf } from '../mismatch/entries'
import DeskTable, { exportCsv, printTable, sortRows } from './DeskTable'
import { isoOf, useBankLines, useBookSplit } from './deskData'
import { useMatch } from './MatchContext'
import { compare } from './scoring'
import { useSessionState, useTableDays } from '../../lib/useSessionState'

// Compare module: books (left) against the bank statement (right). The switch in the middle shows
//  Mismatch — the entries and lines not matched yet (match them by hand here),
//  Match — the matched pairs, row by row,
//  Excess / Shortage — an open entry and an open bank line with the same reference (transaction id
//    or cheque number) but a different amount, side by side; click a pair to check and match it.
//  Mismatched face: only the bank lines and book entries that are NOT matched. Select one entry on
//  each side to compare amount, reference, date, and party. Match (Enter) records the pair by hand.
//  Matched face: only matched pairs; row n on the left is paired with row n on the right, both
//  tables scroll together. Click a pair to see why it matched; manual pairs can be unmatched.

const BANK_SOURCES = [{ key: 'bank_statement', label: 'Bank statement' }, { key: 'tmb', label: 'TMB' }, { key: 'hdfc', label: 'HDFC' }, { key: 'same_remarks', label: 'Same remarks' }]
const daysLabel = days => (days.length > 1 ? `${days[0]}_to_${days[days.length - 1]}` : days[0] || 'all')
const niceDate = value => {
  const text = String(value ?? '').trim()
  const iso = isoOf(text)
  if (iso && validIso(iso)) return formatDay(iso, false)
  if (!text || /^(invalid date|nan|null|undefined)$/i.test(text)) return '—'
  return text
}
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
function bankColumns(matchedMode, actions, esMode = false) {
  return [
    { key: 'date', label: 'Date', pct: matchedMode ? 19 : 15, min: matchedMode ? 124 : 92, text: r => niceDate(r.date), sort: r => r.isoDate },
    { key: 'remarks', label: 'Remarks', min: 150, text: r => [r.remarks, r.sameRemarks && 'same remarks'].filter(Boolean).join(' '),
      render: r => (r.sameRemarks
        ? <span className="dt-party"><span className="dt-clamp">{r.remarks || '—'}</span><small><span className="src-tag src-same">{r.sameRemarks.index} of {r.sameRemarks.count}</span>same remarks · {String(r.source === 'bank_statement' ? 'Bank' : r.source).toUpperCase()}</small></span>
        : <span className="dt-clamp">{r.remarks || '—'}</span>) },
    { key: 'chq', label: 'Chq No', pct: 11, min: 70, text: r => r.chq, render: r => r.chq || <span className="none">—</span> },
    ...(matchedMode
      ? [{ key: 'amount', label: 'Amount', pct: 16, min: 96, num: true, text: r => formatPlain(r.amount), sort: r => r.amount,
          render: r => <span className={`amt-cell ${r.side}`}><b>{formatPlain(r.amount)}</b><small>{r.side === 'credit' ? 'Cr' : 'Dr'}</small></span> }]
      : esMode ? [
          { key: 'amount', label: 'Amount', pct: 16, min: 96, num: true, text: r => formatPlain(r.amount), sort: r => r.amount,
            render: r => <span className={`amt-cell ${r.side}`}><b>{formatPlain(r.amount)}</b><small>{r.side === 'credit' ? 'Cr' : 'Dr'}</small></span> },
          { key: 'diff', label: 'Difference', pct: 17, min: 104, num: true, text: r => `${r.diff > 0 ? 'Excess' : 'Shortage'} ${formatPlain(Math.abs(r.diff))}`, sort: r => r.diff,
            render: r => <span className={`es-diff ${r.diff > 0 ? 'excess' : 'short'}`}><b>{r.diff > 0 ? '+' : '−'}{formatPlain(Math.abs(r.diff))}</b><small>{r.diff > 0 ? 'Excess' : 'Shortage'}</small></span> },
        ]
      : [
          { key: 'debit', label: 'Debit', pct: 15, min: 90, num: true, text: r => (r.debit ? formatPlain(r.debit) : ''), sort: r => r.debit, render: r => (r.debit ? formatPlain(r.debit) : <span className="none">—</span>) },
          { key: 'credit', label: 'Credit', pct: 15, min: 90, num: true, text: r => (r.credit ? formatPlain(r.credit) : ''), sort: r => r.credit, render: r => (r.credit ? <b>{formatPlain(r.credit)}</b> : <span className="none">—</span>) },
          ...(actions ? [{ key: 'act', label: '', srLabel: 'Edit or delete', pct: 11, min: 70, render: actions }] : []),
        ]),
  ]
}

function bookColumns(matchedMode, actions, showSource) {
  return [
    { key: 'date', label: 'Date', pct: matchedMode ? 19 : 15, min: matchedMode ? 124 : 92, text: r => niceDate(r.date), sort: r => isoOf(r.date) || r.reportDate },
    { key: 'party', label: 'Party', min: 150, text: r => [r.party, sourceOf(r.source).short, r.document].filter(Boolean).join(' · '),
      render: r => <span className="dt-party"><span>{r.party || '—'}</span><small>{showSource && <span className={`src-tag src-${r.source}`}>{sourceOf(r.source).short}</span>}{[r.code, r.document].filter(has).join(' · ')}</small></span> },
    { key: 'ref', label: 'Reference', pct: 16, min: 84, text: r => r.reference || '', render: r => <span className="dt-ref">{r.reference || <span className="none">—</span>}</span> },
    { key: 'amount', label: 'Amount', pct: 16, min: 96, num: true, text: r => formatPlain(r.amount), sort: r => r.amount, render: r => <span>{formatAmount(r.amount)}</span> },
    ...(matchedMode ? [] : [{ key: 'act', label: '', srLabel: 'Edit or delete', pct: 11, min: 70, render: actions }]),
  ]
}

// ---- Dock: the pair being looked at -------------------------------------------------------------
const CHECK = {
  amount: { same: ['ok', 'Same amount'], close: ['warn', 'Amount within 1%'], side: ['warn', 'Amount on the other side'], different: ['bad', 'Different amount'], missing: ['muted', 'No amount on the entry'] },
  reference: {
    full: ['ok', 'Transaction id matches'], exact: ['ok', 'Reference matches'], cheque: ['ok', 'Cheque number matches'], last4: ['ok', 'Last 4 digits match'],
    different: ['bad', 'Reference differs from the bank line'], missing: ['muted', 'No reference to compare'], 'date-only': ['muted', 'Reference is only a date'],
  },
}

function Checks({ c }) {
  const [aTone, aText] = CHECK.amount[c.amount?.level] || CHECK.amount.different
  const [rTone, rText] = CHECK.reference[c.reference?.level ?? c.reference] || CHECK.reference.missing
  const dTone = c.days === null ? 'muted' : c.days <= 3 ? 'ok' : c.days <= 7 ? 'warn' : 'bad'
  const dText = c.days === null ? 'No date to compare' : c.days === 0 ? 'Same day' : `${c.days} ${c.days === 1 ? 'day' : 'days'} apart`
  return (
    <ul className="md-checks">
      <li className={aTone}>{aText}{c.amount.level !== 'same' && c.amount.diff ? <small> · Δ {formatAmount(Math.abs(c.amount.diff))}</small> : null}</li>
      <li className={rTone}>{rText}</li>
      <li className={dTone}>{dText}</li>
      {c.party && <li className="ok">Party name in remarks</li>}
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
      <span className="md-kicker"><span className={`src-tag src-${book.source}`}>{sourceOf(book.source).short}</span>New entry · the original stays, marked reversed</span>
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

// Excess / Shortage: an open entry and an open line that share the reference (transaction id /
// cheque number, by the same strict rules as everywhere) but not the amount; each line goes with
// its closest entry.
function findExcessShortage(openBank, openBooksAll) {
  const digits = text => String(text || '').replace(/\D/g, '')
  const byLast4 = new Map()
  openBank.forEach(line => {
    const text = digits(`${line.remarks} ${line.chq}`)
    for (let i = 0; i + 4 <= text.length; i += 1) {
      const k = text.slice(i, i + 4)
      if (!byLast4.has(k)) byLast4.set(k, new Set())
      byLast4.get(k).add(line)
    }
  })
  const found = []
  openBooksAll.forEach(book => {
    const ref = digits(book.reference)
    if (ref.length < 4) return
    // the same strict reference rules as everywhere (scoring.compare); this only narrows the lines
    const near = new Set([...(byLast4.get(ref.slice(0, 4)) || []), ...(byLast4.get(ref.slice(-4)) || [])])
    near.forEach(line => {
      const c = compare(book, line)
      const sameRef = ['full', 'exact', 'cheque', 'last4'].includes(c.reference?.level)
      const diff = c.amount?.diff
      if (sameRef && ['close', 'different'].includes(c.amount?.level) && diff !== null && Math.abs(diff) >= 0.01) found.push({ book, line, diff, score: c.score })
    })
  })
  found.sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff) || b.score - a.score)
  const usedBook = new Set()
  const usedLine = new Set()
  return found.filter(p => {
    if (usedBook.has(p.book.key) || usedLine.has(p.line.key)) return false
    usedBook.add(p.book.key); usedLine.add(p.line.key); return true
  }).sort((a, b) => String(a.line.isoDate).localeCompare(String(b.line.isoDate)) || a.line.amount - b.line.amount)
}

// ---- The desk -----------------------------------------------------------------------------------
const plain = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '')

export default function MatchDesk() {
  const { can } = useAuth()
  const { reportDate, rangeActive, rangeDates, dates: availableDates, setView, setEditing, decorateRow, deleteEntry, deletingEntry } = useReport()
  const { mode, bankKeys, createMatch, removeMatch, lastAction, clearLastAction } = useMatch()
  const matchedMode = mode === 'matched'
  const esMode = mode === 'shortage'
  const paired = matchedMode || esMode // row n on the left goes with row n on the right

  // Books use a separate calendar range. Bank lines include every available report date.
  const pageDays = useMemo(() => (rangeActive ? rangeDates : [reportDate]).filter(Boolean), [rangeActive, rangeDates, reportDate])
  const [bookDays, setBookDays] = useTableDays('brm-desk-book-days', pageDays)
  const bankDays = useMemo(() => {
    const allDays = (availableDates || []).map(item => {
      const day = item?.date ?? item
      return isoOf(day) || day
    }).filter(validIso)
    const fallbackDays = pageDays.map(day => isoOf(day) || day).filter(validIso)
    return [...new Set(allDays.length ? allDays : fallbackDays)].sort()
  }, [availableDates, pageDays])

  const [bankSource, setBankSource] = useSessionState('brm-desk-bank-source', 'bank_statement')
  const [bookSource, setBookSource] = useSessionState('brm-desk-book-source', 'all')
  const [bankQuery, setBankQuery] = useSessionState('brm-desk-bank-query', '')
  const [bookQuery, setBookQuery] = useSessionState('brm-desk-book-query', '')
  // Every bank tab shows its count, with no calendar filter on the bank side.
  const bankAll = {
    bank_statement: useBankLines('bank_statement', bankDays),
    tmb: useBankLines('tmb', bankDays),
    hdfc: useBankLines('hdfc', bankDays),
    same_remarks: useBankLines('same_remarks', bankDays),
  }
  const bank = bankAll[bankSource] || bankAll.bank_statement
  const books = useBookSplit(bookDays)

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

  // ---- Excess / Shortage face: an open entry and an open line that share the reference
  // (transaction id / cheque number) but not the amount. Each line goes with its closest entry.
  const esAll = useMemo(() => (esMode ? findExcessShortage(openBank, openBooksAll) : []), [esMode, openBank, openBooksAll])
  const esPairs = useMemo(() => esAll.filter(p => bySource(p.book)), [esAll, bookSource])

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
  const [dropGroup, setDropGroup] = useState(null) // { line, books } staged for one-to-many matching
  const [dragBookKey, setDragBookKey] = useState(null)
  const [dropHoverKey, setDropHoverKey] = useState(null)
  const [dropGroupBusy, setDropGroupBusy] = useState(false)
  const [dropGroupError, setDropGroupError] = useState('')
  const suppressClickUntil = useRef(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [revSel, setRevSel] = useState(null) // a reversed original (journal) being looked at
  const [draft, setDraft] = useState(null)   // { key, date, party, ref, amount }: the book entry being corrected
  useEffect(() => { setSel(null); setPin(null); setDropGroup(null); setDropGroupError(''); setError(''); setRevSel(null); setDraft(null) }, [mode, bankSource, bookSource, bankDays, bookDays])

  // rows as shown in each table
  const pairList = matchedMode ? pairs : esPairs
  const bankRowsBase = paired ? pairList.map((p, i) => ({ ...p.line, key: `p${i}|${p.line.key}`, pairIndex: i, pair: p, diff: p.diff })) : openBank
  const bookRowsBase = paired ? pairList.map((p, i) => ({ ...p.book, key: `p${i}|${p.book.key}`, pairIndex: i, pair: p })) : [...openBooks, ...reversedBooks]

  // Edit pencil and delete bin of a row (books side and bank side); both show on hover.
  const actions = r => {
    if (r.tally) return <button type="button" className="icon-btn" aria-label="Open in Tally" onClick={e => { e.stopPropagation(); setView('tally') }}>↗</button>
    const name = r.party || r.remarks || 'entry'
    const removable = r.row && canDeleteTarget(can, deleteTargetOf(r.row))
    return (
      <span className="row-icon-actions">
        {can.edit && r.row && editTargetOf(r.row) && <EntryEditButton label={`Correct ${name}`} onClick={e => { e.stopPropagation(); setEditing(decorateRow ? decorateRow(r.row) : r.row) }} />}
        {removable && <EntryDeleteButton label={`Delete ${name}`} disabled={deletingEntry} onClick={e => { e.stopPropagation(); deleteEntry(deleteTargetOf(r.row), r.row) }} />}
      </span>
    )
  }
  const bCols = useMemo(() => bankColumns(matchedMode, esMode ? null : actions, esMode), [matchedMode, esMode, can.edit, can.admin, decorateRow, deletingEntry])
  const kCols = useMemo(() => bookColumns(matchedMode, actions, bookSource === 'all'), [matchedMode, bookSource, can.edit, can.admin, decorateRow, deletingEntry])

  // Matched face: one search / sort for the pairs, so the rows stay side by side.
  const [pairSort, setPairSort] = useState({ side: null, key: null, dir: 'asc' })
  const bankSS = useSearchSort(bankRowsBase, bCols, paired ? '' : bankQuery)
  const bookSS = useSearchSort(bookRowsBase, kCols, paired ? '' : bookQuery)
  const pairedRows = useMemo(() => {
    if (!paired) return null
    const q = (bankQuery || bookQuery).trim().toLowerCase()
    let idx = pairList.map((_, i) => i)
    if (q) idx = idx.filter(i => [...bCols.map(c => c.text?.(bankRowsBase[i])), ...kCols.map(c => c.text?.(bookRowsBase[i]))].join(' ').toLowerCase().includes(q))
    if (pairSort.key) {
      const cols = pairSort.side === 'bank' ? bCols : kCols
      const rows = pairSort.side === 'bank' ? bankRowsBase : bookRowsBase
      const sorted = sortRows(idx.map(i => rows[i]), cols, pairSort)
      idx = sorted.map(r => r.pairIndex)
    }
    return { bank: idx.map(i => bankRowsBase[i]), books: idx.map(i => bookRowsBase[i]) }
  }, [paired, pairList, bankQuery, bookQuery, pairSort, bCols, kCols])
  const bankShown = paired ? pairedRows.bank : bankSS.shown
  const bookShown = paired ? pairedRows.books : bookSS.shown
  const sortFor = side => (paired
    ? { sort: pairSort.side === side ? pairSort : { key: null, dir: 'asc' },
        onSort: key => setPairSort(prev => (prev.side === side && prev.key === key ? { side, key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { side, key, dir: 'asc' })) }
    : (side === 'bank' ? bankSS : bookSS))

  // ---- Manual selection (Mismatched face)
  const selected = sel && (sel.side === 'bank' ? openBank : openBooksAll).find(r => r.key === sel.key)
  const others = sel ? (sel.side === 'bank' ? openBooksAll.filter(bySource) : openBank) : []
  const pinned = pin && others.find(r => r.key === pin)
  const counterpart = pinned || null
  const book = sel?.side === 'books' ? selected : counterpart
  const line = sel?.side === 'bank' ? selected : counterpart
  const editing = Boolean(book && draft && draft.key === book.key)
  const editedBook = editing ? { ...book, date: draft.date || book.date, party: draft.party, reference: draft.ref, amount: Number(draft.amount) || 0 } : book
  const comparison = editedBook && line ? compare(editedBook, line) : null

  // ---- Matched face selection: a pair
  const [pairSel, setPairSel] = useState(null)
  const activePair = matchedMode && pairSel !== null ? pairs[pairSel] : null
  useEffect(() => { setPairSel(null); setPairSort({ side: null, key: null, dir: 'asc' }) }, [mode, bankSource, bookSource])

  const marks = useMemo(() => {
    const bankMarks = {}
    const bookMarks = {}
    if (paired) {
      bankShown.forEach(r => { bankMarks[r.key] = { pair: r.pairIndex + 1, selected: r.pairIndex === pairSel } })
      bookShown.forEach(r => { bookMarks[r.key] = { pair: r.pairIndex + 1, selected: r.pairIndex === pairSel } })
      return { bank: bankMarks, books: bookMarks }
    }
    if (!sel) return { bank: bankMarks, books: bookMarks }
    const mine = sel.side === 'bank' ? bankMarks : bookMarks
    const theirs = sel.side === 'bank' ? bookMarks : bankMarks
    mine[sel.key] = { selected: true }
    if (pinned) theirs[pinned.key] = { selected: true, score: comparison?.score }
    return { bank: bankMarks, books: bookMarks }
  }, [paired, bankShown, bookShown, pairSel, sel, pinned, comparison])

  const focus = paired
    ? { bank: pairSel !== null ? bankShown.find(r => r.pairIndex === pairSel)?.key : null, books: pairSel !== null ? bookShown.find(r => r.pairIndex === pairSel)?.key : null }
    : { bank: sel?.side === 'books' ? counterpart?.key : null, books: sel?.side === 'bank' ? counterpart?.key : null }

  const click = side => r => {
    if (Date.now() < suppressClickUntil.current) return
    setError('')
    setDropGroup(null); setDropGroupError('')
    if (matchedMode) { setPairSel(prev => (prev === r.pairIndex ? null : r.pairIndex)); return }
    if (esMode) {
      // a pair: its entry and its line go into the dock, ready to check and match
      setRevSel(null); setDraft(null); setNote(''); setError('')
      if (pairSel === r.pairIndex) { setPairSel(null); setSel(null); setPin(null); return }
      setPairSel(r.pairIndex); setSel({ side: 'books', key: r.pair.book.key }); setPin(r.pair.line.key); return
    }
    if (r.reversed) { setSel(null); setPin(null); setDraft(null); setRevSel(prev => (prev?.key === r.key ? null : r)); return }
    setRevSel(null); setDraft(null)
    if (!sel || sel.side === side) {
      if (sel?.key === r.key) { setSel(null); setPin(null); return }
      setSel({ side, key: r.key }); setPin(null); setNote('')
    } else {
      setPin(prev => (prev === r.key ? null : r.key))
    }
  }
  const clear = () => { setSel(null); setPin(null); setDropGroup(null); setDropGroupError(''); setPairSel(null); setError(''); setNote(''); setRevSel(null); setDraft(null) }

  const onBookDragStart = (event, bookRow) => {
    if (!can.edit || paired) { event.preventDefault(); return }
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('text/plain', bookRow.key)
    setDragBookKey(bookRow.key)
  }
  const onBankDragOver = (event, bankRow) => {
    if (!dragBookKey || !can.edit || paired || (dropGroup && dropGroup.line.key !== bankRow.key)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropHoverKey(bankRow.key)
  }
  const onBankDrop = (event, bankRow) => {
    event.preventDefault()
    const key = event.dataTransfer.getData('text/plain') || dragBookKey
    const bookRow = openBooksAll.find(item => item.key === key)
    if (!bookRow || !can.edit || paired || (dropGroup && dropGroup.line.key !== bankRow.key)) return
    setDropGroup(prev => {
      if (prev && prev.line.key !== bankRow.key) return prev
      const booksInGroup = prev?.books || []
      return { line: bankRow, books: booksInGroup.some(item => item.key === bookRow.key) ? booksInGroup : [...booksInGroup, bookRow] }
    })
    setDropGroupError('')
    setSel(null); setPin(null); setNote('')
    suppressClickUntil.current = Date.now() + 350
    setDropHoverKey(null)
  }
  const onBookDragEnd = () => { setDragBookKey(null); setDropHoverKey(null) }
  const doGroupMatch = async () => {
    if (!dropGroup?.books.length || dropGroupBusy || !can.edit) return
    setDropGroupBusy(true); setDropGroupError('')
    const completed = []
    try {
      for (const bookRow of dropGroup.books) {
        await createMatch(bookRow, dropGroup.line)
        completed.push(bookRow.key)
      }
      setDropGroup(null)
    } catch (err) {
      if (completed.length) {
        const done = new Set(completed)
        setDropGroup(prev => prev ? { ...prev, books: prev.books.filter(bookRow => !done.has(bookRow.key)) } : prev)
      }
      setDropGroupError(completed.length
        ? `${completed.length} book ${completed.length === 1 ? 'entry was' : 'entries were'} matched. The remaining entries are still queued. ${err?.message || ''}`
        : (err?.message || 'Could not save the grouped matches.'))
    } finally { setDropGroupBusy(false) }
  }
  const startEdit = () => {
    if (!book) return
    setDraft({ key: book.key, date: isoOf(book.date) || book.reportDate || '', party: book.party || '', ref: book.reference || '', amount: String(book.amount ?? '') })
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

  // Keyboard: Enter = match, Esc = clear.
  useEffect(() => {
    const onKey = e => {
      if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (e.key === 'Escape') clear()
      else if (!matchedMode && e.key === 'Enter' && book && line) { e.preventDefault(); doMatch() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // re-bound each render: always sees the current pair

  // Both tables scroll together on the Matched face.
  const bankTable = useRef(null)
  const bookTable = useRef(null)
  // Matched / Excess-Shortage: the two tables scroll as one. The table being scrolled leads (set on
  // its first scroll event, kept until it has been still for a moment); the other follows in the
  // same frame, instantly (no smooth scrolling), and its own scroll events are ignored meanwhile.
  const leader = useRef({ side: null, timer: 0 })
  const syncFrom = from => () => {
    if (!paired) return
    const lead = leader.current
    if (lead.side && lead.side !== from) return // the follower moving: not a new scroll
    lead.side = from
    window.clearTimeout(lead.timer)
    lead.timer = window.setTimeout(() => { lead.side = null }, 140)
    const a = from === 'bank' ? bankTable.current : bookTable.current
    const b = from === 'bank' ? bookTable.current : bankTable.current
    if (!a || !b) return
    if (b.scrollTop !== a.scrollTop) b.scrollTop = a.scrollTop
  }

  // ---- Layout: books on the left and the bank statement on the right, or swapped (remembered);
  // resize with the divider
  const [swapped, setSwapped] = useState(() => { try { return window.localStorage.getItem('brm-compare-swapped') === '1' } catch { return false } })
  const toggleSwap = () => {
    const next = !swapped
    try { window.localStorage.setItem('brm-compare-swapped', next ? '1' : '0') } catch { /* private mode */ }
    setSwapped(next)
    setSplit(s => 100 - s) // each table keeps its width on its new side
  }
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
  // Bank tab counts: lines of each statement on this face (open / matched / excess-shortage).
  const bankCounts = useMemo(() => {
    const every = new Map()
    Object.values(bankAll).forEach(src => src.lines.forEach(l => every.set(l.key, l)))
    const taken = new Set(bankKeys)
    books.matched.forEach(({ link }) => {
      if (!link || link.id == null) return
      taken.add(`${link.source}:${link.id}`)
      const alternatives = link.source === 'bank_statement' ? ['tmb', 'hdfc'] : link.source === 'tmb' || link.source === 'hdfc' ? ['bank_statement'] : []
      alternatives.forEach(other => {
        const line = every.get(`${other}:${link.id}`)
        if (line && Math.abs((line.amount || 0) - (link.amount || 0)) < 0.01) taken.add(line.key)
      })
    })
    const out = {}
    Object.entries(bankAll).forEach(([key, src]) => {
      const done = l => l.autoMatched || taken.has(l.key)
      out[key] = matchedMode ? src.lines.filter(done).length
        : esMode ? findExcessShortage(src.lines.filter(l => !done(l)), openBooksAll).length
          : src.lines.filter(l => !done(l)).length
    })
    return out
  }, [bankAll.bank_statement.lines, bankAll.tmb.lines, bankAll.hdfc.lines, bankAll.same_remarks.lines, bankKeys, books.matched, matchedMode, esMode, openBooksAll])

  const bookCounts = useMemo(() => {
    const list = matchedMode ? books.matched.filter(inBookDays).filter(onThisBank) : esMode ? esAll.map(p => p.book) : openBooksAll
    return list.reduce((n, i) => ({ ...n, [i.source]: (n[i.source] || 0) + 1, all: n.all + 1 }), { all: 0 })
  }, [matchedMode, esMode, esAll, books.matched, inBookDays, onThisBank, openBooksAll])
  // Every book file always has its tab (0 when nothing is uploaded), so the bar keeps its shape.
  const bookSources = [{ key: 'all', label: 'All', count: bookCounts.all }, ...SOURCES.map(s => ({ key: s.key, label: s.short, count: bookCounts[s.key] || 0 }))]
  const face = matchedMode ? 'Matched' : esMode ? 'Excess / Shortage' : 'Mismatched'
  const faceKey = matchedMode ? 'matched' : esMode ? 'shortage' : 'mismatched'

  // Header, as in the Compare mock-up:
  //   [◇ All · Food · Receipt · Tally]      C⟳mpare      [Bank statement · TMB · HDFC · Same remarks 🏛]
  //   ‹ dates › Today              🔍   Mismatch · Match · Excess/Shortage   🔍              ‹ dates › Today
  // Header (like the other modules):
  //   [◇ All 466 · Food · Receipt · …]   Mismatch · Match · Excess/Shortage   [Bank statement 210 · TMB · … 🏛]
  //   ◇ 🔍 ·········· ‹ dates › Today ·········· 🖶 ⇩  |  🏛 🔍 ·········· ‹ dates › Today ·········· 🖶 ⇩
  const count = n => (n ? <span>{n.toLocaleString('en-IN')}</span> : null) // blank, not 0, when nothing is there
  const sideParts = side => {
    const isBank = side === 'bank'
    const days = isBank ? bankDays : bookDays
    const rows = isBank ? bankShown : bookShown
    const cols = isBank ? bCols : kCols
    const title = isBank ? `${face} bank lines` : `${face} book entries`
    const query = isBank ? bankQuery : bookQuery
    const tabs = isBank
      ? BANK_SOURCES.map(s => <button key={s.key} type="button" className={bankSource === s.key ? 'active' : ''} aria-pressed={bankSource === s.key} onClick={() => setBankSource(s.key)}>{s.label}{count(bankCounts[s.key])}</button>)
      : bookSources.map(s => <button key={s.key} type="button" className={bookSource === s.key ? 'active' : ''} aria-pressed={bookSource === s.key} onClick={() => setBookSource(s.key)}>{s.label}{count(s.count)}</button>)
    return {
      tabs: <div className={`cmp-tabs cmp-${side}`} role="group" aria-label={isBank ? 'Bank statement to show' : 'Book entries to show'}>{tabs}</div>,
      bar: (
        <div className={`cmp-tablebar desk-tools cmp-${side}`}>
          <span className="cmp-tb-left">
            <span className="cmp-tb-name" data-tip={isBank ? 'Bank statement' : 'Books'}><Icon name={isBank ? 'bank' : 'layers'} size={18} /></span>
            <SearchToggle value={query} onChange={isBank ? setBankQuery : setBookQuery} placeholder={paired ? 'Search the pairs…' : 'Search…'} label={`Search ${title}`} />
            {query.trim() && <span className="desk-count search-count">{rows.length.toLocaleString('en-IN')} {rows.length === 1 ? 'result' : 'results'}</span>}
          </span>
          {!isBank && <DateRangeButton singlePill splitToday calendarStrip datesValue={bookDays} onDatesChange={next => setBookDays(next.length ? next : pageDays)} loading={books.loading} />}
          <span className="cmp-tb-right">
            <ToolButton icon="print" label="Print" onClick={() => printTable(`${title} · ${days.join(', ')}`, cols, rows)} />
            <ToolButton icon="download" label="Export (CSV)" onClick={() => exportCsv(cols, rows, `${isBank ? bankSource : 'books'}_${faceKey}_${daysLabel(days)}.csv`)} />
          </span>
        </div>
      ),
    }
  }
  const booksBar = sideParts('books')
  const bankBar = sideParts('bank')
  const hint = matchedMode ? 'Click a pair to see how it matched' : esMode ? 'Same reference, different amount — click a pair to check it' : 'Drag book entries onto a bank row to group them'

  const bankPanel = (
    <section key="bank" className={`compare-box desk-panel face-${faceKey}`} aria-label="Bank statement">
      {bankBar.bar}
      {bank.error && <div className="notice warn slim">{bank.error}</div>}
      <DeskTable ref={bankTable} id={`bank-${faceKey}`} columns={bCols} rows={bankShown} {...sortFor('bank')}
        rowKey={r => r.key} rowTone={() => (matchedMode ? 'ok' : esMode ? 'warn' : 'bad')} marks={marks.bank} dim={!paired && Boolean(sel)} paired={paired}
        onRowDragOver={onBankDragOver} onRowDrop={onBankDrop}
        isDropTarget={r => dropHoverKey === r.key || dropGroup?.line.key === r.key}
        onRowClick={click('bank')} focusKey={focus.bank} onScroll={syncFrom('bank')} loading={bank.loading}
        rowTip={r => [`${niceDate(r.date)} · ${formatAmount(r.amount)}`, [r.remarks, r.chq && `Chq ${r.chq}`, r.collection && `Collection ${r.collection}`, r.stub && 'This line is outside the selected dates'].filter(Boolean).join('\n'), matchedMode ? 'ok' : esMode ? 'warn' : 'bad']}
        emptyText={matchedMode ? 'No matched pairs for these dates.' : esMode ? 'No excess or shortage for these dates.' : 'Every bank line of these dates is matched.'} />
    </section>
  )
  const bookPanel = (
    <section key="books" className={`compare-box desk-panel face-${faceKey}`} aria-label={`${face} book entries`}>
      {booksBar.bar}
      <DeskTable ref={bookTable} id={`books-${faceKey}`} columns={kCols} rows={bookShown} {...sortFor('books')}
        rowKey={r => r.key} rowTone={r => (r.reversed ? 'reversed' : esMode ? 'warn' : r.tone)} marks={marks.books} dim={!paired && Boolean(sel)} paired={paired}
        canDragRow={() => can.edit && !paired} onRowDragStart={onBookDragStart} onRowDragEnd={onBookDragEnd}
        onRowClick={click('books')} focusKey={focus.books} onScroll={syncFrom('books')} loading={books.loading}
        rowTip={r => [`${sourceOf(r.source).label} · ${esMode ? face : r.status || face}`, matchedMode ? [r.link?.how, r.link?.uid && `Match id ${r.link.uid}`, r.link?.note].filter(Boolean).join('\n') : r.reason, esMode ? 'warn' : r.tone]}
        emptyText={matchedMode ? 'No matched pairs for these dates.' : esMode ? 'No excess or shortage for these dates.' : 'Every book entry of these dates is matched.'} />
    </section>
  )
  const columnsStyle = { gridTemplateColumns: `minmax(0, ${split}fr) 28px minmax(0, ${100 - split}fr)` }

  return (
    <div className={`match-desk face-${faceKey} ${(!matchedMode && (sel || revSel)) || activePair ? 'has-dock' : ''}`}>
      <div className="cmp-head">
        <div className="cmp-tabrow" style={{ gridTemplateColumns: `minmax(0, ${split}fr) 60px minmax(0, ${100 - split}fr)` }}>
          {swapped ? bankBar.tabs : booksBar.tabs}
          {/* swap: the two tables (with their bars) change sides */}
          <span className="cmp-swap-cell">
            <button type="button" className="cmp-swap" onClick={toggleSwap} aria-pressed={swapped}
              data-tip={swapped ? 'Books on the left, bank statement on the right' : 'Bank statement on the left, books on the right'} aria-label="Swap the two tables">
              <Icon name="swap" size={18} />
            </button>
          </span>
          {swapped ? booksBar.tabs : bankBar.tabs}
        </div>
        {/* Mismatch / Match / Excess-Shortage: centred, just above the tables */}
        <div className="cmp-center"><FaceSwitch /><span className="cmp-hint">{hint}</span></div>
      </div>

      <div className="desk-grid" ref={gridRef} style={columnsStyle}>
        {swapped ? bankPanel : bookPanel}
        <div className="cmp-divider" role="separator" aria-orientation="vertical" aria-label="Resize the two tables" tabIndex={0}
          title="Drag to resize · double-click for equal size" onPointerDown={startDivider}
          onDoubleClick={() => { setSplit(50); try { window.localStorage.setItem(SPLIT_KEY, '50') } catch { /* ignore */ } }}
          onKeyDown={e => { if (e.key === 'ArrowLeft') setSplit(s => Math.max(30, s - 2)); if (e.key === 'ArrowRight') setSplit(s => Math.min(70, s + 2)) }}>
          <span />
        </div>
        {swapped ? bookPanel : bankPanel}
      </div>

      {/* Dock: the pair under review */}
      {dropGroup && !paired && (
        <div className="match-dock multi-match" role="region" aria-label="Grouped book entries for one bank statement">
          <div className="md-card">
            <span className="md-kicker">Bank statement · {niceDate(dropGroup.line.date)}</span>
            <b className="multi-match-remarks">{dropGroup.line.remarks || dropGroup.line.chq || 'Bank entry'}</b>
            <strong className="md-amount">{formatAmount(dropGroup.line.amount)}</strong>
          </div>
          <div className="md-link"><span aria-hidden="true">←</span><small>one deposit</small></div>
          <div className="md-card multi-match-books">
            <span className="md-kicker">{dropGroup.books.length} book {dropGroup.books.length === 1 ? 'entry' : 'entries'}</span>
            <ul className="multi-match-list">
              {dropGroup.books.map(bookRow => (
                <li key={bookRow.key}>
                  <span><b>{bookRow.party || bookRow.reference || 'Book entry'}</b><small>{niceDate(bookRow.date)} · {formatAmount(bookRow.amount)}</small></span>
                  <button type="button" aria-label={`Remove ${bookRow.party || 'book entry'} from group`} disabled={dropGroupBusy}
                    onClick={() => setDropGroup(prev => prev ? { ...prev, books: prev.books.filter(item => item.key !== bookRow.key) } : prev)}>×</button>
                </li>
              ))}
            </ul>
            <strong className="md-amount">Total {formatAmount(dropGroup.books.reduce((sum, bookRow) => sum + (Number(bookRow.amount) || 0), 0))}</strong>
            <small className="multi-match-diff">Bank less books: {formatAmount((Number(dropGroup.line.amount) || 0) - dropGroup.books.reduce((sum, bookRow) => sum + (Number(bookRow.amount) || 0), 0))}</small>
          </div>
          <div className="md-side">
            <p className="md-hint">Drag more book entries onto the highlighted bank row, then match the group.</p>
            {dropGroupError && <p className="md-error">{dropGroupError}</p>}
            <div className="md-actions">
              <button type="button" className="md-clear" disabled={dropGroupBusy} onClick={() => { setDropGroup(null); setDropGroupError('') }}>Clear group</button>
              <button type="button" className="md-match" disabled={!dropGroup.books.length || dropGroupBusy} onClick={doGroupMatch}>
                {dropGroupBusy ? 'Matching…' : `Match ${dropGroup.books.length} ${dropGroup.books.length === 1 ? 'entry' : 'entries'}`}
              </button>
            </div>
          </div>
        </div>
      )}
      {!matchedMode && sel && (
        <div className={`match-dock ${editing ? 'editing' : ''}`} role="region" aria-label="Pair under review">
          {editing ? <BookEditor book={book} draft={draft} onChange={setDraft} /> : <BookCard book={book} />}
          <div className="md-link">
            {comparison ? <ScoreRing score={comparison.score} /> : <span className="md-none">?</span>}
            {pinned && <span className="md-picked">picked by you</span>}
          </div>
          <BankCard line={line} />
          <div className="md-side">
            {comparison ? <Checks c={comparison} /> : <p className="md-hint">No close match on the other side. Click one there to compare it.</p>}
            {comparison && can.edit && <input className="md-note" value={note} onChange={e => setNote(e.target.value)}
              placeholder={editing ? 'Note (required): why the entry is reversed and entered again' : 'Note (optional)'} aria-label="Note for this match" />}
            <div className="md-actions">
              <button type="button" className="md-clear" onClick={editing ? () => setDraft(null) : clear}>{editing ? 'Cancel edit' : 'Clear'}</button>
              {can.edit && book && !editing && <button type="button" className="md-edit" onClick={startEdit} title="Correct the entry here and save it as a new entry (the original stays, marked reversed)">Edit entry</button>}
              {can.edit && <button type="button" className="md-match" disabled={!comparison || busy} onClick={doMatch}>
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
            <ul className="md-checks"><li className="muted">The corrected entry is under Match.</li></ul>
            <div className="md-actions">
              <button type="button" className="md-clear" onClick={clear}>Close</button>
              {can.edit && <button type="button" className="md-unmatch" disabled={busy} onClick={() => doUnmatch(revSel.journalUid).then(() => setRevSel(null))}>{busy ? 'Undoing…' : 'Undo reversal'}</button>}
            </div>
            {error && <p className="md-error">{error}</p>}
          </div>
        </div>
      )}
      {activePair && (
        <div className="match-dock matched" role="region" aria-label="Matched pair">
          <BookCard book={activePair.book} />
          <div className="md-link"><span className="md-linked"><Icon name="refresh" size={18} /></span></div>
          <BankCard line={activePair.line} />
          <div className="md-side">
            <ul className="md-checks"><li className="ok">{activePair.book.link?.how || 'Matched'}</li>
              {activePair.book.link?.uid && <li className="muted">Match id {activePair.book.link.uid}</li>}
              {activePair.book.link?.note && <li className="muted">{activePair.book.link.note}</li>}</ul>
            <div className="md-actions">
              <button type="button" className="md-clear" onClick={clear}>Close</button>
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
