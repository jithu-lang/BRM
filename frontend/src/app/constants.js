export const FILE_ROLES = [
  { key: 'bank_statement', label: 'Bank Statement', description: 'Bank statement for the reconciliation date' },
  { key: 'collection_sheet', label: 'Collection File', description: 'Collection / sales receipt report' },
  { key: 'challan_statement', label: 'Challan File', description: 'Cheque challan or deposit summary' },
  { key: 'cig_receipt_sheet', label: 'Cigarette Receipts', description: 'Cigarette receipt register' },
]

// `admin: true` items are shown to admins only; `account` is reached from the sidebar footer.
export const NAV = [
  { key: 'upload', label: 'Upload Files', icon: '↑' },
  { key: 'collection', label: 'Collection Details', icon: '▤' },
  { key: 'bank', label: 'Bank Statement', icon: '▦' },
  { key: 'carry', label: 'Carry Forward', icon: '↷' },
  { key: 'partial', label: 'Partially Paid', icon: '◑' },
  { key: 'excess', label: 'Excess Amount', icon: '＋' },
  { key: 'audit', label: 'Audit Logs', icon: '☰', admin: true },
  { key: 'users', label: 'Users', icon: '◎', admin: true },
  { key: 'account', label: 'My Account', icon: '●', hidden: true },
]

// Pages that do not show the saved report of the selected date (no report notices on them).
export const DATELESS_VIEWS = new Set(['upload', 'audit', 'users', 'account'])
