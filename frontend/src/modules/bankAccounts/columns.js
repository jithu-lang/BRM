// Columns of the TMB / HDFC tables.
//
// A column is { label, lines, amount? }:
//   label  – heading shown in the table
//   lines  – sheet headers shown one under another in the cell; a line is a header name, or
//            { header, strong: true } to show it in bold. Header names are matched ignoring case,
//            spaces and punctuation ("Voucher Date" = "voucher date" = "VoucherDate").
//   amount – the cell holds an amount (two decimals, centred, sorted as a number)
//   creditLine – (amount columns) a second header shown under the amount, as 'Cr …', when not zero
// A column may also be written { header, label } for a single field.
// null = every column of the uploaded sheet, in sheet order.

// TMB / HDFC tables of the Receipt Details module (Statement of Account), as per the reference layout.
export const RECEIPT_TABLE_COLUMNS = [
  { label: 'Outlet', lines: ['Voucher Date', { header: 'Particulars', strong: true }] },
  { label: 'Bill', lines: ['Type', { header: 'Voucher Number', strong: true }] },
  // Debit as per the layout; entries booked on the Credit side (BP, DR …) show their Credit below it.
  { label: 'Bill amount', lines: ['Debit'], amount: true, creditLine: 'Credit' },
  { label: 'Instrument / cheque', lines: [{ header: 'InstrumentNumber', strong: true }, 'InstrumentDate', 'Remarks'] },
]

// The TMB / HDFC tables of the Bank Statement module show every column of the statement.
export const STATEMENT_TABLE_COLUMNS = null

// Headers whose values are amounts (used when a table shows every sheet column).
export const AMOUNT_HEADER = /^(opening|closing|debit|credit|balance|amount|deposit|withdrawal)s?\b/i