// How close a book entry and a bank line are — used to suggest the "closest relative" on the other
// side when an entry is clicked. Score 0-100 from four plain checks, each shown to the reviewer:
//   amount     same amount on the right side of the bank (book money in = bank credit)   up to 55
//   reference  the entry's cheque / reference digits in the bank Chq No or Remarks        up to 30
//   date       days between the two                                                    up to 10
//   party      a word of the party name in the bank Remarks (UPI / NEFT names)              5
import { isoOf } from './deskData'

const runs = text => (String(text || '').match(/\d{3,}/g) || []).map(r => r.replace(/^0+/, '')).filter(r => r.length >= 3)
const dayDiff = (a, b) => (a && b ? Math.round(Math.abs(new Date(a) - new Date(b)) / 86400000) : null)

export function compare(book, line) {
  const want = book.side === 'debit' ? line.debit : line.credit
  const wrongSide = book.side === 'debit' ? line.credit : line.debit
  let score = 0

  // amount
  let amount = { level: 'none', diff: null }
  if (want) {
    const diff = Math.abs(want - book.amount)
    amount = { level: diff <= 0.01 ? 'same' : diff <= book.amount * 0.01 ? 'close' : diff <= book.amount * 0.05 ? 'near' : 'none', diff: want - book.amount }
  } else if (wrongSide && Math.abs(wrongSide - book.amount) <= 0.01) {
    amount = { level: 'side', diff: 0 }
  }
  score += { same: 55, close: 35, near: 15, side: 5, none: 0 }[amount.level]

  // reference
  const bookRuns = runs(book.reference)
  const lineRuns = [...runs(line.chq), ...runs(line.remarks)]
  let reference = bookRuns.length ? 'none' : 'missing'
  for (const a of bookRuns) {
    for (const b of lineRuns) {
      if (a === b) reference = 'same'
      else if (reference !== 'same' && a.length >= 4 && b.length >= 4 && (a.endsWith(b.slice(-4)) || b.endsWith(a.slice(-4)))) reference = 'last4'
      else if (!['same', 'last4'].includes(reference) && a.length >= 4 && (b.includes(a) || a.includes(b)) && Math.min(a.length, b.length) >= 4) reference = 'part'
    }
  }
  score += { same: 30, last4: 20, part: 12, none: 0, missing: 0 }[reference]

  // date
  const days = dayDiff(isoOf(book.date) || book.reportDate, line.isoDate)
  score += days === null ? 0 : days === 0 ? 10 : days <= 3 ? 7 : days <= 7 ? 3 : 0

  // party name in the remarks
  const words = String(book.party || '').toUpperCase().split(/[^A-Z]+/).filter(w => w.length >= 4 && !['STORE', 'STORES', 'TRADERS', 'AGENCIES', 'SHOP', 'MART', 'PRIVATE', 'LIMITED'].includes(w))
  const remarks = String(line.remarks || '').toUpperCase()
  const party = words.some(w => remarks.includes(w))
  if (party) score += 5

  return { score: Math.min(100, score), amount, reference, days, party }
}

// The closest entries on the other side, best first (only real candidates: score >= 25).
export function closest(selected, selectedSide, others, limit = 6) {
  const pairs = others.map(other => {
    const book = selectedSide === 'books' ? selected : other
    const line = selectedSide === 'books' ? other : selected
    return { item: other, ...compare(book, line) }
  })
  return pairs.filter(p => p.score >= 25).sort((a, b) => b.score - a.score).slice(0, limit)
}
