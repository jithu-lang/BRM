// Number / text formatting used across the app.
export const safeNumber = (v) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0 }
export const formatAmount = (v) => safeNumber(v).toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })
export const formatPlain = (v) => safeNumber(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const display = (v) => (v === null || v === undefined || v === '' ? '—' : String(v))
export const has = (v) => v !== null && v !== undefined && v !== ''
export const isUnmatched = (r) => r.bank_particulars?.matched === false

// BRT voucher (cigarette register) shown beside the PY / collection number in every module
export const brtLabel = (b) => [b?.vr_no, b?.vr_date].filter(has).join(' · ')
export const brtsOf = (r) => (Array.isArray(r?.brts) ? r.brts : r?.brt ? [r.brt] : [])

export const joinList = (a) => (Array.isArray(a) ? a.filter(has).join(', ') : '')
