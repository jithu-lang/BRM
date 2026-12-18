// Match Desk comparison points. The final percentage is deliberately capped when the amount or
// reference evidence is weak, so unrelated entries cannot look like strong matches.
import { isoOf } from './deskData'

const dayDiff = (a, b) => (a && b ? Math.round(Math.abs(new Date(a) - new Date(b)) / 86400000) : null)
const alnum = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
const digits = value => String(value ?? '').replace(/\D/g, '')
const stripZeroes = value => value.replace(/^0+(?=\d)/, '')
const isDateOnly = value => {
  const text = String(value ?? '').trim()
  return /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[ T]00:00(?::00)?)?$/.test(text)
    || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(text)
}

function bankTransfer(remarks) {
  const parts = String(remarks ?? '').split('/').map(part => part.trim()).filter(Boolean)
  const rawMode = parts[0]?.toUpperCase()
  const mode = rawMode === 'GP' ? 'UPI' : rawMode === 'NF' ? 'NEFT' : rawMode
  if (!['UPI', 'NEFT'].includes(mode)) return null
  const candidates = parts.slice(1)
  const id = mode === 'UPI'
    ? candidates.find(part => /^\d{8,}$/.test(part))
    : [...candidates].reverse().find(part => digits(part).length >= 8) || [...candidates].reverse().find(part => alnum(part).length >= 8)
  return id ? { mode, id, normalized: alnum(id), last4: digits(id).slice(-4) } : { mode, id: '', normalized: '', last4: '' }
}

function firstRemarkReference(remarks) {
  const text = String(remarks ?? '').trim()
  if (!text || bankTransfer(text)) return ''
  // Many statement exports place the cheque/reference at the start of Remarks, for example
  // "001204" or "1204GP06/11". Do not collect arbitrary digits from the rest of the narration.
  if (/^\d/.test(text)) return text.match(/^(\d+)/)?.[1] || ''
  return text.match(/^([0-9]+(?:[A-Z]+[0-9]*)?(?:[/.\-][0-9]{1,4})?)/i)?.[1] || ''
}

function usableReference(value) {
  const text = String(value ?? '').trim()
  return text && !isDateOnly(text) ? text : ''
}

function chequeEqual(a, b) {
  const left = alnum(a)
  const right = alnum(b)
  if (!left || !right) return false
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) return stripZeroes(left) === stripZeroes(right)
  return left === right
}

function referenceMatch(bookValue, line) {
  const bookRef = usableReference(bookValue)
  const bankRefs = [usableReference(line.chq), usableReference(firstRemarkReference(line.remarks))].filter(Boolean)
  const bankTransferInfo = bankTransfer(line.remarks)
  const bookTransferInfo = bankTransfer(bookRef)
  if (!bookRef || (!bankRefs.length && !bankTransferInfo?.normalized)) {
    return { level: 'missing', points: 0 }
  }

  const fullBookTransfer = bookTransferInfo?.normalized || alnum(bookRef)
  if (bankTransferInfo?.mode === 'UPI' && bankTransferInfo.normalized && fullBookTransfer === bankTransferInfo.normalized) {
    return { level: 'full', points: 40 }
  }
  if (bankTransferInfo?.normalized && fullBookTransfer === bankTransferInfo.normalized) {
    return { level: 'same', points: 35 }
  }
  if (bankRefs.some(ref => chequeEqual(bookRef, ref))) {
    return { level: /^\d+$/.test(alnum(bookRef)) ? 'cheque' : 'same', points: 35 }
  }

  const encodedLast4 = bookRef.match(/^(\d{4})\s*(?:GP|NF)/i)?.[1]
  const bookDigits = bookTransferInfo?.id ? digits(bookTransferInfo.id) : encodedLast4 || digits(bookRef)
  if (bankTransferInfo && bankTransferInfo.last4 && bookDigits.length >= 4
    && bookDigits.slice(-4) === bankTransferInfo.last4) {
    return { level: 'last4', points: 35 }
  }
  return { level: 'different', points: -10 }
}

function normalizeMode(value) {
  const text = String(value ?? '').trim().toUpperCase()
  if (!text) return ''
  if (/(?:^|[^A-Z])GP(?:[^A-Z]|$)|^\d+GP/i.test(text)) return 'UPI'
  if (/(?:^|[^A-Z])NF(?:[^A-Z]|$)|^\d+NF/i.test(text)) return 'NEFT'
  const token = text.split(/[^A-Z0-9]+/).find(Boolean) || ''
  if (['GP', 'UPI'].includes(token)) return 'UPI'
  if (['NF', 'NEFT'].includes(token)) return 'NEFT'
  if (['CHEQUE', 'CHQ', 'CHEQUEPAYMENT'].includes(token)) return 'CHEQUE'
  return token
}

function paymentMode(book, line) {
  const rawModeValues = Object.entries(book.row?.values || {})
    .filter(([key]) => /payment.?mode|collection.?mode|instrument|^mode$/i.test(key))
    .map(([, value]) => value)
  const bookValues = [book.payment_mode, book.collection_mode, book.instrument, book.row?.payment_mode, book.row?.collection_mode, book.row?.instrument, book.row?._cig?.instrument, ...rawModeValues, book.reference]
  const bookMode = bookValues.map(normalizeMode).find(Boolean) || ''
  const bankMode = normalizeMode(line.paymentMode) || bankTransfer(line.remarks)?.mode || ''
  return { same: Boolean(bookMode && bankMode && bookMode === bankMode), book: bookMode, bank: bankMode, points: bookMode && bankMode && bookMode === bankMode ? 5 : 0 }
}

const GENERIC_PARTY_WORDS = new Set([
  'STORE', 'STORES', 'TRADER', 'TRADERS', 'SHOP', 'SHOPS', 'MART', 'AGENCY', 'AGENCIES',
  'PRIVATE', 'LIMITED', 'LTD', 'PVT', 'COMPANY', 'CO', 'THE', 'AND', 'ENTERPRISE', 'ENTERPRISES',
])

function partyPoints(party, remarks) {
  const words = String(party ?? '').toUpperCase().split(/[^A-Z0-9]+/)
    .filter(word => word.length >= 3 && !GENERIC_PARTY_WORDS.has(word))
  const bankWords = new Set(String(remarks ?? '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean))
  return Math.min(10, new Set(words.filter(word => bankWords.has(word))).size * 2)
}

export function compare(book, line) {
  const expected = book.side === 'debit' ? line.debit : line.credit
  const opposite = book.side === 'debit' ? line.credit : line.debit
  const bookAmount = Number(book.amount) || 0
  const expectedAmount = Number(expected) || 0
  const oppositeAmount = Number(opposite) || 0
  let amount = { level: 'none', diff: expectedAmount - bookAmount, points: 0 }

  if (bookAmount > 0 && expectedAmount > 0) {
    const diff = Math.abs(expectedAmount - bookAmount)
    const exactToCent = Math.round(expectedAmount * 100) === Math.round(bookAmount * 100)
    amount = exactToCent
      ? { level: 'same', diff: expectedAmount - bookAmount, points: 40 }
      : diff <= bookAmount * 0.01
        ? { level: 'close', diff: expectedAmount - bookAmount, points: 22 }
        : { level: 'none', diff: expectedAmount - bookAmount, points: 0 }
  } else if (bookAmount > 0 && oppositeAmount > 0 && Math.abs(oppositeAmount - bookAmount) <= Math.max(0.01, bookAmount * 0.01)) {
    amount = { level: 'side', diff: oppositeAmount - bookAmount, points: 0 }
  }

  const reference = referenceMatch(book.reference, line)
  const days = dayDiff(isoOf(book.date) || book.reportDate, line.isoDate || isoOf(line.date))
  const datePoints = days === 0 ? 10 : days !== null && days <= 3 ? 6 : days !== null && days <= 7 ? 2 : 0
  const modes = paymentMode(book, line)
  const party = partyPoints(book.party, line.remarks)
  const raw = amount.points + reference.points + datePoints + modes.points + party
  const cap = amount.points === 0 ? 15 : reference.points <= 0 ? 59 : 100
  const score = Math.max(0, Math.min(cap, raw))

  return { score, amount, reference: reference.level, referencePoints: reference.points, days, datePoints, paymentMode: modes, party, rawScore: raw, cap }
}

// Closest entries first. Low-scoring candidates are not suggested, but direct comparisons still
// show their capped score once the reviewer selects them.
export function closest(selected, selectedSide, others, limit = 6) {
  const pairs = others.map(other => {
    const book = selectedSide === 'books' ? selected : other
    const line = selectedSide === 'books' ? other : selected
    return { item: other, ...compare(book, line) }
  })
  return pairs.filter(p => p.score >= 25).sort((a, b) => b.score - a.score).slice(0, limit)
}
