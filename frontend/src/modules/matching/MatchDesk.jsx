import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import { DateRangeButton } from '../../components/GlobalBar'
import { EntryEditButton, editTargetOf } from '../../components/EditEntryDialog'
import Icon from '../../components/Icons'
import { formatAmount, formatPlain, has } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { SOURCES, sourceOf } from '../mismatch/entries'
import DeskTable, { exportCsv, printTable, sortRows } from './DeskTable'
import { isoOf, useBankLines, useBookSplit } from './deskData'
import { useMatch } from './MatchContext'
import { ReverseIcon } from './FlipPill'
import { closest, compare, scoreZone } from './scoring'
import MatchReview, { CandidateStrip } from './MatchReview'

// Bank Statement ⇄ Mismatched / Matched review desk.
//  Mismatched face: only the bank lines and book entries that are NOT matched. Click an entry on
//  either side: its closest relatives on the other side light up (best first, with a score) and the
//  dock compares the pair — amount, reference, date, party. Match (Enter) records the pair by hand.
//  Matched face: only matched pairs; row n on the left is paired with row n on the right, both
//  tables scroll together. Click a pair to see why it matched; manual pairs can be unmatched.

const BANK_SOURCES = [{ key: 'bank_statement', label: 'Bank statement' }, { key: 'tmb', label: 'TMB' }, { key: 'hdfc', label: 'HDFC' }]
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
function bankColumns(matchedMode) {
  return [
    { key: 'date', label: 'Date', pct: matchedMode ? 19 : 15, min: matchedMode ? 124 : 92, text: r => niceDate(r.date), sort: r => r.isoDate },
    { key: 'remarks', label: 'Remarks', min: 150, text: r => r.remarks, render: r => <span className="dt-clamp">{r.remarks || '—'}</span> },
    { key: 'chq', label: 'Chq No', pct: 13, min: 74, text: r => r.chq, render: r => r.chq || <span className="none">—</span> },
    ...(matchedMode
      ? [{ key: 'amount', label: 'Amount', pct: 16, min: 96, num: true, text: r => formatPlain(r.amount), sort: r => r.amount,
          render: r => <span className={`amt-cell ${r.side}`}><b>{formatPlain(r.amount)}</b><small>{r.side === 'credit' ? 'Cr' : 'Dr'}</small></span> }]
      : [
          { key: 'debit', label: 'Debit', pct: 14, min: 84, num: true, text: r => (r.debit ? formatPlain(r.debit) : ''), sort: r => r.debit, render: r => (r.debit ? formatPlain(r.debit) : <span className="none">—</span>) },
          { key: 'credit', label: 'Credit', pct: 14, min: 84, num: true, text: r => (r.credit ? formatPlain(r.credit) : ''), sort: r => r.credit, render: r => (r.credit ? <b>{formatPlain(r.credit)}</b> : <span className="none">—</span>) },
        ]),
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

// ---- The desk -----------------------------------------------------------------------------------
const plain = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '')

export default function MatchDesk() {
  const { can } = useAuth()
  const { reportDate, rangeActive, rangeDates, setView, setEditing, decorateRow } = useReport()
  const { mode, bankKeys, createMatch, removeMatch, lastAction, clearLastAction } = useMatch()
  const matchedMode = mode === 'matched'

  // Dates: each table has its own; on the Matched face the pairs share the books' dates.
  const pageDays = useMemo(() => (rangeActive ? rangeDates : [reportDate]).filter(Boolean), [rangeActive, rangeDates, reportDate])
  const [bankDays, setBankDays] = useState(pageDays)
  const [bookDays, setBookDays] = useState(pageDays)
  useEffect(() => { setBankDays(pageDays); setBookDays(pageDays) }, [pageDays])
  const effBankDays = matchedMode ? bookDays : bankDays
  const unionDays = useMemo(() => [...new Set([...effBankDays, ...bookDays])].sort(), [effBankDays, bookDays])

  const [bankSource, setBankSource] = useState('bank_statement')
  const [bookSource, setBookSource] = useState('all')
  const [bankQuery, setBankQuery] = useState('')
  const [bookQuery, setBookQuery] = useState('')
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
    if (bankSource !== 'bank_statement' || (link.source !== 'tmb' && link.source !== 'hdfc')) return own
    const line = lineByKey.get(`bank_statement:${link.id}`)
    const same = line && Math.abs((line.amount || 0) - (link.amount || 0)) < 0.01 && plain(line.remarks) === plain(link.remarks)
    return same ? line.key : own
  }, [bankSource, lineByKey])
  const onThisBank = useCallback(item => (linkKey(item.link) || '').startsWith(`${bankSource}:`), [linkKey, bankSource])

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
  const [focusRequest, setFocusRequest] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [draft, setDraft] = useState(null)
  const [editingPair, setEditingPair] = useState(false)
  const [reviewExpanded, setReviewExpanded] = useState(true)
  const noteInput = useRef(null)
  useEffect(() => {
    setSel(null); setPin(null); setCandIndex(0); setError(''); setNote(''); setDraft(null); setEditingPair(false)
  }, [mode, bankSource, bookSource, bankDays, bookDays])

  // rows as shown in each table
  const bankRowsBase = matchedMode ? pairs.map((p, i) => ({ ...p.line, key: `p${i}|${p.line.key}`, pairIndex: i, pair: p })) : openBank
  const bookRowsBase = matchedMode ? pairs.map((p, i) => ({ ...p.book, key: `p${i}|${p.book.key}`, pairIndex: i, pair: p })) : openBooks

  const actions = r => (r.tally
    ? <button type="button" className="icon-btn" aria-label="Open in Tally" onClick={e => { e.stopPropagation(); setView('tally') }}>↗</button>
    : can.edit && editTargetOf(r.row)
      ? <EntryEditButton label={`Correct ${r.party || 'entry'}`} onClick={e => { e.stopPropagation(); setEditing(decorateRow ? decorateRow(r.row) : r.row) }} />
      : null)
  const bCols = useMemo(() => bankColumns(matchedMode), [matchedMode])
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
  const sortFor = side => (matchedMode
    ? { sort: pairSort.side === side ? pairSort : { key: null, dir: 'asc' },
        onSort: key => setPairSort(prev => (prev.side === side && prev.key === key ? { side, key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { side, key, dir: 'asc' })) }
    : (side === 'bank' ? bankSS : bookSS))

  // ---- Suggestions (Mismatched face)
  const selected = sel && (sel.side === 'bank' ? openBank : openBooksAll).find(r => r.key === sel.key)
  const others = sel?.side === 'bank' ? openBooks : openBank
  const applyDraft = useCallback(item => item && draft?.key === item.bookKey
    ? { ...item, amount: Number(draft.amount), reference: draft.reference.trim() }
    : item, [draft])
  const cands = useMemo(() => {
    if (matchedMode || !selected) return []
    return sel.side === 'books'
      ? closest(applyDraft(selected), sel.side, others)
      : closest(selected, sel.side, others.map(applyDraft))
  }, [matchedMode, selected, sel?.side, others, applyDraft])
  const pinned = pin && others.find(r => r.key === pin)
  const counterpart = pinned || cands[candIndex]?.item || cands[0]?.item || null
  const book = applyDraft(sel?.side === 'books' ? selected : counterpart)
  const line = sel?.side === 'bank' ? selected : counterpart
  const reveal = (rows, target) => target && !rows.some(row => row.key === target.key) ? [target, ...rows] : rows
  const bankShown = matchedMode ? pairedRows.bank : reveal(bankSS.shown, sel?.side === 'books' ? counterpart : null)
  const bookShown = matchedMode ? pairedRows.books : reveal(bookSS.shown, sel?.side === 'bank' ? counterpart : null)
  const comparison = book && line ? compare(book, line) : null
  const editing = Boolean(book && draft && draft.key === book.bookKey && editingPair)
  const lowScore = comparison && comparison.score < 60
  const zone = comparison ? scoreZone(comparison.score) : null

  function chooseCandidate(index) {
    setFocusRequest(value => value + 1)
    setPin(null); setCandIndex(index); setEditingPair(false); setNote(''); setError('')
  }
  function toggleEdit() {
    if (editing) { setEditingPair(false); return }
    setPin(counterpart.key)
    setDraft({ key: book.bookKey, amount: String(book.amount ?? ''), reference: String(book.reference ?? '') })
    setEditingPair(true)
  }

  // ---- Matched face selection: a pair
  const [pairSel, setPairSel] = useState(null)
  const activePair = matchedMode && pairSel !== null ? pairs[pairSel] : null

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
    cands.forEach((c, i) => { theirs[c.item.key] = { score: c.score, best: i === 0 && !c.amountFallback, amountFallback: c.amountFallback, activeCandidate: c.item.key === counterpart?.key } })
    if (pinned) theirs[pinned.key] = { ...theirs[pinned.key], activeCandidate: true, score: comparison?.score }
    return { bank: bankMarks, books: bookMarks }
  }, [matchedMode, bankShown, bookShown, pairSel, sel, cands, counterpart, pinned, comparison])

  const focus = matchedMode
    ? { bank: pairSel !== null ? bankShown.find(r => r.pairIndex === pairSel)?.key : null, books: pairSel !== null ? bookShown.find(r => r.pairIndex === pairSel)?.key : null }
    : { bank: line?.key, books: book?.key }

  const click = side => r => {
    setError('')
    setFocusRequest(value => value + 1)
    if (matchedMode) { setPairSel(r.pairIndex); return }
    setNote(''); setEditingPair(false)
    if (!sel || sel.side === side) {
      if (sel?.key !== r.key || sel.side !== side) setDraft(null)
      setSel({ side, key: r.key }); setPin(null); setCandIndex(0); setNote('')
    } else {
      setPin(prev => (prev === r.key ? null : r.key))
    }
  }
  const clear = () => { setSel(null); setPin(null); setCandIndex(0); setPairSel(null); setError(''); setNote(''); setDraft(null); setEditingPair(false) }

  async function doMatch() {
    if (!book || !line || busy || !can.edit) return
    if (draft?.key === book.bookKey && (!Number.isFinite(book.amount) || book.amount <= 0 || !/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(draft.amount))) {
      setReviewExpanded(true); setEditingPair(true); setError('Enter a positive amount with up to two decimal places.'); return
    }
    if (lowScore && !note.trim()) {
      setReviewExpanded(true)
      setError('Add a note to match below 60%')
      window.requestAnimationFrame(() => noteInput.current?.focus())
      return
    }
    setBusy(true); setError('')
    try {
      await createMatch(book, line, note.trim())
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
      else if (e.target.closest?.('button, a, summary, [role="separator"]')) return
      else if (!matchedMode && e.key === 'Enter' && book && line) { e.preventDefault(); doMatch() }
      else if (!matchedMode && cands.length > 1 && !pinned && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault()
        chooseCandidate((candIndex + (e.key === 'ArrowRight' ? 1 : cands.length - 1)) % cands.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }) // re-bound each render: always sees the current pair

  // ---- Layout: swap by dragging a panel's handle; resize with the divider
  const [swapped, setSwapped] = useState(false)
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
    const cols = isBank ? bCols : kCols
    const title = isBank ? `${face} bank lines` : `${face} book entries`
    return (
      <div className="desk-tools">
        <DateRangeButton singlePill calendarStrip datesValue={days} onDatesChange={next => setDays(next.length ? next : pageDays)} loading={isBank ? bank.loading : books.loading} />
        <label className="register-search-combo desk-search">
          <Icon name="search" size={16} />
          <input value={isBank ? bankQuery : bookQuery} onChange={e => (isBank ? setBankQuery : setBookQuery)(e.target.value)} placeholder={matchedMode ? 'Search the pairs…' : 'Search…'} aria-label={`Search ${title}`} />
        </label>
        <span className="desk-count">{rows.length.toLocaleString('en-IN')} · {formatAmount(isBank ? bankTotal : bookTotal)}</span>
        <button type="button" className="outline" onClick={() => printTable(`${title} · ${days.join(', ')}`, cols, rows)}>Print</button>
        <button type="button" className="outline blue" onClick={() => exportCsv(cols, rows, `${isBank ? bankSource : 'books'}_${face.toLowerCase()}_${daysLabel(days)}.csv`)}>Export</button>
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
      <DeskTable id={`bank-${matchedMode ? 'm' : 'o'}`} columns={bCols} rows={bankShown} {...sortFor('bank')}
        rowKey={r => r.key} rowTone={() => (matchedMode ? 'ok' : 'bad')} marks={marks.bank} dim={!matchedMode && Boolean(sel)} paired={matchedMode}
        onRowClick={click('bank')} focusKey={focus.bank} focusRequest={focusRequest} loading={bank.loading}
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
      <DeskTable id={`books-${matchedMode ? 'm' : 'o'}`} columns={kCols} rows={bookShown} {...sortFor('books')}
        rowKey={r => r.key} rowTone={r => r.tone} marks={marks.books} dim={!matchedMode && Boolean(sel)} paired={matchedMode}
        onRowClick={click('books')} focusKey={focus.books} focusRequest={focusRequest} loading={books.loading}
        rowTip={r => [`${sourceOf(r.source).label} · ${r.status || face}`, matchedMode ? [r.link?.how, r.link?.uid && `Match id ${r.link.uid}`, r.link?.note].filter(Boolean).join('\n') : r.reason, r.tone]}
        emptyText={matchedMode ? 'No matched pairs for these dates.' : 'Every book entry of these dates is matched.'} />
    </section>
  )

  return (
    <div className={`match-desk ${matchedMode ? 'face-matched' : 'face-mismatched'} ${activePair ? 'has-dock' : ''} ${!matchedMode && comparison ? (reviewExpanded ? 'review-open' : 'review-collapsed') : ''}`}>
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
      {!matchedMode && comparison && (
        <section className="match-review" aria-label="Pair under review">
          <div className="review-toolbar">
            {reviewExpanded
              ? <CandidateStrip candidates={cands} candidateKey={counterpart?.key} onCandidate={chooseCandidate} />
              : <span className="review-summary">Match review · {comparison.score}% · {zone.label}</span>}
            <button type="button" className="review-toggle" aria-expanded={reviewExpanded} aria-controls="match-review-content"
              aria-label={reviewExpanded ? 'Collapse match review' : 'Expand match review'} onClick={() => setReviewExpanded(value => !value)}>
              <Icon name="chevron" size={16} />
            </button>
          </div>
          <div id="match-review-content" className="review-content" hidden={!reviewExpanded}>
            <MatchReview book={book} line={line} comparison={comparison} editing={editing} draft={draft}
              onDraft={(field, value) => { setDraft(prev => ({ ...prev, [field]: value })); setError('') }} />
            <div className="review-controls">
              <div className="review-actions">
                {lowScore && can.edit && (
                  <input id="match-review-note" className="review-note" ref={noteInput} value={note} onChange={e => { setNote(e.target.value); setError('') }}
                    placeholder="Add a note (required)" aria-label="Add a note (required)" aria-required="true"
                    aria-describedby={error ? 'match-review-error' : undefined} />
                )}
                {can.edit && <button type="button" className="review-secondary" disabled={busy} onClick={toggleEdit}>{editing ? 'Done' : 'Edit'}</button>}
                <button type="button" className="review-secondary" disabled={busy} onClick={clear}>Clear</button>
                {can.edit && <button type="button" className={`md-match ${zone.tone}`} disabled={busy} onClick={doMatch}>
                  {busy ? 'Matching…' : lowScore ? 'Match entry' : <>{zone.tone === 'strong' && <span aria-hidden="true">✓</span>} Confirm match</>}
                </button>}
              </div>
              {error && <p id="match-review-error" className="review-error" role="alert">{error}</p>}
            </div>
          </div>
        </section>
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
              {activePair.book.link?.manual && can.edit && <button type="button" className="md-unmatch" disabled={busy} onClick={() => doUnmatch(activePair.book.link.uid)}>{busy ? 'Unmatching…' : 'Unmatch'}</button>}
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
        { source: m.bank.source, id: m.bank.id, reportDate: m.bank.date }, m.note || '')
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