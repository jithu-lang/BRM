import { isoOf } from './deskData'

const DATE_ONLY = /^(?:\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}[^\s]*)?|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})$/
const MODE = /^(UPI|NEFT|GP|NF)(?=$|[\s/:-])/i
const genericPartyWords = new Set(['STORE', 'STORES', 'TRADERS', 'AGENCIES', 'SHOP', 'MART', 'PRIVATE', 'LIMITED', 'LTD', 'PAYMENT'])
const canonicalMode = text => ({ UPI: 'UPI', GP: 'UPI', NEFT: 'NEFT', NF: 'NEFT' })[String(text || '').toUpperCase()]
const CHEQUE_NUMBER = /^\d+$/
const normaliseCheque = value => value.replace(/^0+(?=\d)/, '')
const digitsOf = text => text.replace(/\D/g, '')

function readEntry(book) {
  const reference = String(book.reference ?? '').trim()
  const encoded = reference.match(/^(\d{4})\s*(GP|NF|UPI|NEFT)(?:\s*(?:\d{3,4}|\d{1,2}\s*[/.-]\s*\d{1,2}))?$/i)
  const dateOnly = DATE_ONLY.test(reference)
  const cheque = CHEQUE_NUMBER.test(reference)
  const modePrefix = reference.match(MODE)
  const id = encoded?.[1] || reference.replace(MODE, '').replace(/^[\s/:-]+/, '').toUpperCase()
  const mode = cheque ? null : canonicalMode(encoded?.[2] || modePrefix?.[1]) ||
    canonicalMode(String(book.row?.payment_mode || book.row?.collection_mode || '').match(MODE)?.[1])
  return { id: dateOnly || !/^[A-Z0-9]+$/.test(id) ? '' : id, dateOnly, cheque, mode }
}

function readBank(line) {
  const remarks = String(line.remarks ?? '').trim()
  const tag = remarks.match(/^(UPI|NEFT)(?=$|[\s/:-])/i)?.[1]
  const mode = canonicalMode(tag)
  const fields = mode ? remarks.slice(tag.length).trim().replace(/^[/:-]\s*/, '').split('/').map(field => field.trim()).filter(Boolean) : []
  const idPattern = mode === 'UPI' ? /^\d{8,}$/ : /^[A-Z0-9]+$/i
  const idIndex = fields.findIndex(field => idPattern.test(field) && digitsOf(field).length >= (mode === 'UPI' ? 8 : 6))
  const id = idIndex >= 0 ? fields[idIndex].toUpperCase() : ''
  // Cheque deposits can start with the number before the payer name in Remarks.
  // Transfer remarks start with UPI/NEFT and their transaction IDs stay separate.
  const remarkCheque = remarks.match(/^(\d+)(?=[\s/.:_-]*[A-Za-z])/)?.[1]
  const cheque = remarkCheque || String(line.chq ?? '').trim().toUpperCase()
  const party = mode ? (fields[mode === 'UPI' ? idIndex + 1 : idIndex === 0 ? 1 : 0] || '') : remarks
  return { id, cheque, mode, party }
}

function compareReference(entry, bank) {
  if (entry.dateOnly) return { level: 'date-only', points: 0 }
  if (entry.cheque) {
    if (!CHEQUE_NUMBER.test(bank.cheque) || /^0+$/.test(bank.cheque)) return { level: 'missing', points: 0 }
    return normaliseCheque(entry.id) === normaliseCheque(bank.cheque)
      ? { level: 'cheque', points: 35 }
      : { level: 'different', points: -10 }
  }
  const incoming = bank.mode ? bank.id : bank.cheque
  if (!entry.id || !incoming) return { level: 'missing', points: 0 }
  const exact = entry.id === incoming
  if (exact && bank.mode === 'UPI') return { level: 'full', points: 40 }
  const entryDigits = digitsOf(entry.id)
  const bankDigits = digitsOf(incoming)
  if (exact || (bank.mode && entryDigits.length >= 4 && bankDigits.length >= 4 && entryDigits.slice(-4) === bankDigits.slice(-4))) {
    return { level: exact ? 'exact' : 'last4', points: 35 }
  }
  return { level: 'different', points: -10 }
}

function compareAmount(book, line) {
  const expectedSide = book.side === 'debit' ? 'debit' : 'credit'
  const oppositeSide = expectedSide === 'debit' ? 'credit' : 'debit'
  const expected = Number(line[expectedSide])
  const opposite = Number(line[oppositeSide])
  const amount = Number(book.amount)
  const bankAmount = expected > 0 ? expected : opposite > 0 ? opposite : null
  const side = expected > 0 ? expectedSide : opposite > 0 ? oppositeSide : null
  const diff = bankAmount === null || !Number.isFinite(amount) || amount <= 0 ? null : Math.round((bankAmount - amount) * 100) / 100
  let level = 'different'
  if (!(amount > 0)) level = 'missing'
  else if (!(expected > 0) && opposite > 0) level = 'side'
  else if (expected > 0 && Math.round(expected * 100) === Math.round(amount * 100)) level = 'same'
  else if (expected > 0 && Math.abs(diff) <= amount * .01 + Number.EPSILON) level = 'close'
  return { level, diff, bankAmount, side, expectedSide, points: { same: 40, close: 22 }[level] || 0 }
}

function partyWords(text) {
  return new Set((String(text ?? '').toUpperCase().match(/[A-Z]{3,}/g) || []).filter(word => !genericPartyWords.has(word)))
}

export function scoreZone(score) {
  if (score >= 85) return { tone: 'strong', label: 'Strong match' }
  if (score >= 60) return { tone: 'likely', label: 'Likely match' }
  return { tone: 'possible', label: score < 25 ? 'Unlikely match' : 'Possible – verify' }
}

export function compare(book, line) {
  const entry = readEntry(book)
  const bank = readBank(line)
  const amount = compareAmount(book, line)
  const reference = compareReference(entry, bank)
  const entryDate = isoOf(book.date) || isoOf(book.reportDate)
  const bankDate = isoOf(line.isoDate || line.date)
  const distance = Math.abs(Date.parse(entryDate) - Date.parse(bankDate)) / 86400000
  const days = Number.isFinite(distance) ? distance : null
  const entryWords = partyWords(book.party)
  const bankWords = partyWords(bank.party)
  const shared = [...entryWords].filter(word => bankWords.has(word)).length
  const party = shared ? Math.round(20 * shared / (entryWords.size + bankWords.size)) : 0
  const points = {
    Amount: amount.points,
    Reference: reference.points,
    Date: days === null ? 0 : days === 0 ? 10 : days <= 3 ? 6 : days <= 7 ? 2 : 0,
    Mode: entry.mode && entry.mode === bank.mode ? 5 : 0,
    Party: party,
  }
  // An incompatible amount cannot be suggested, even when other fields agree.
  const cap = !amount.points ? 15 : reference.points <= 0 ? 59 : 100
  const raw = Object.values(points).reduce((sum, value) => sum + value, 0)
  return { score: Math.max(0, Math.min(cap, raw)), cap, raw, amount, reference, days, entryDate, bankDate, entry, bank, party, points }
}

export function closest(selected, selectedSide, others, limit = 6) {
  const compared = others.map(item => ({
    item,
    ...(selectedSide === 'books' ? compare(selected, item) : compare(item, selected)),
  }))
  const qualified = compared.filter(candidate => candidate.score >= 25)
  if (qualified.length) {
    return qualified.sort((a, b) => b.score - a.score || b.raw - a.raw).slice(0, limit)
  }

  // Offer the nearest amounts for manual review at their real scores.
  return compared.filter(candidate => candidate.amount.diff !== null)
    .sort((a, b) => Math.abs(a.amount.diff) - Math.abs(b.amount.diff) ||
      Number(a.amount.level === 'side') - Number(b.amount.level === 'side') || b.score - a.score)
    .slice(0, limit)
    .map(candidate => ({ ...candidate, amountFallback: true }))
}
