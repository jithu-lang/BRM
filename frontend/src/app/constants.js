export const FILE_ROLES = [
  { key: 'bank_statement', label: 'Bank Statement', description: 'Bank statement for the reconciliation date' },
  { key: 'collection_sheet', label: 'Food Collection File', description: 'Food collection / sales receipt report' },
  { key: 'challan_statement', label: 'Challan File', description: 'Cheque challan or deposit summary' },
  { key: 'cig_receipt_sheet', label: 'Receipt File', description: 'Receipt register' },
]

// TMB / HDFC account documents. Stored and shown on their own; not part of the four-file
// reconciliation, so they never change the "files ready" count or the matching.
export const ACCOUNT_FILE_ROLES = [
  { key: 'tmb_receipt', label: 'TMB Statement of Account', description: 'Receipts booked to the TMB account' },
  { key: 'hdfc_receipt', label: 'HDFC Statement of Account', description: 'Receipts booked to the HDFC account' },
  { key: 'tmb_bank_statement', label: 'TMB Bank Statement', description: 'TMB bank statement (Bank Statement format)' },
  { key: 'hdfc_bank_statement', label: 'HDFC Bank Statement', description: 'HDFC bank statement (Bank Statement format)' },
]

// The two banks offered as buttons in the Bank Statement and Receipt Details modules.
export const BANK_ACCOUNTS = [
  { key: 'tmb', label: 'TMB' },
  { key: 'hdfc', label: 'HDFC' },
]

// Upload type list: '' = recognise each document from its header row (the default).
export const UPLOAD_TYPES = [
  { key: '', label: 'Detect from headers (recommended)' },
  ...FILE_ROLES,
  ...ACCOUNT_FILE_ROLES,
]

// `admin: true` items are shown to admins only; `account` is reached from the sidebar footer.
export const NAV = [
  { key: 'upload', label: 'Upload Files', icon: '↑' },
  // Compare: books (left) against the bank statement (right), with the Mismatch / Match /
  // Excess-Shortage switch between them. All the old Mismatched page work happens here.
  { key: 'compare', label: 'Compare', icon: '⇄' },
  { key: 'carry', label: 'Carry Forward', icon: '↷' },
  // Books: every book file in one module (tabs: All, Food, Receipt, TMB / HDFC SOA, Tally). The file
  // views stay addressable (links, compare) and open Books on their tab.
  { key: 'books', label: 'Books', icon: '▤' },
  { key: 'collection', label: 'Food Collection Details', icon: '▤', hidden: true },
  { key: 'receipt', label: 'Receipt Details', icon: '▧', hidden: true },
  { key: 'tally', label: 'Tally', icon: '▤', hidden: true },
  { key: 'bank', label: 'Bank Statement', icon: '▦' },
  { key: 'remarks', label: 'Same Remarks', icon: '≋' },
  // Entries matched by hand on the Compare page (a dot shows new ones), and the original entries
  // replaced with "Create new entry" (kept, marked reviewed).
  { key: 'newmatch', label: 'Newly Matched', icon: '✓' },
  { key: 'reviewed', label: 'Reviewed Entries', icon: '↺' },
  { key: 'partial', label: 'Partially Paid', icon: '◑' },
  { key: 'excess', label: 'Excess Amount', icon: '＋' },
  { key: 'audit', label: 'Audit Logs', icon: '☰', admin: true },
  { key: 'users', label: 'Users', icon: '◎', admin: true },
  { key: 'account', label: 'My Account', icon: '●', hidden: true },
]

// Pages that do not show the saved report of the selected date (no report notices on them).
export const DATELESS_VIEWS = new Set(['upload', 'audit', 'users', 'account', 'newmatch', 'reviewed'])