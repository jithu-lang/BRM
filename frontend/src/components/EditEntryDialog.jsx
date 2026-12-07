import React, { useEffect, useRef, useState } from 'react'
import { display, has, safeNumber } from '../lib/format'

// Carry forward: correct a typo in an entry (edit icon -> dialog -> Save), undo once.
// A collection row is edited in the collection file; a register-only row in the cigarette register.
export const editTargetOf = r => (
  typeof r.id === 'number' ? { target: 'collection', row_id: r.id }
    : r._cig?.register_row_id != null ? { target: 'cigarette', row_id: r._cig.register_row_id } : null
)

export const editColumn = onEdit => ({
  key: 'edit', label: 'Edit', noFilter: true, center: true, text: () => '',
  render: r => (editTargetOf(r)
    ? <button type="button" className="icon-btn" aria-label="Edit this entry" title="Correct a typo in this entry" onClick={() => onEdit(r)}>✎</button>
    : null),
})

export default function EditEntryDialog({ row, saving, error, onSave, onClose }) {
  const target = editTargetOf(row)
  const isRegister = target?.target === 'cigarette'
  const [cheque, setCheque] = useState(String(row.cheque_no ?? ''))
  const [amount, setAmount] = useState(String(row.collected_amount ?? ''))
  const first = useRef(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])
  const amountNumber = Number(String(amount).replace(/,/g, ''))
  const invalid = !cheque.trim() || !(amountNumber > 0)
  const unchanged = cheque.trim() === String(row.cheque_no ?? '').trim() && amountNumber === safeNumber(row.collected_amount)
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose() }}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="Correct entry"
        onSubmit={e => { e.preventDefault(); if (!invalid && !unchanged && !saving) onSave(target, cheque.trim(), amountNumber) }}>
        <h3>Correct entry</h3>
        <p className="helper">
          {display(row.customer_name)}{has(row.document_number) ? ` · ${row.document_number}` : ''}
          {isRegister ? ' · cigarette register' : ' · collection file'}
        </p>
        <label>{isRegister ? 'Instrument no (register)' : 'Cheque / reference no'}
          <input ref={first} value={cheque} onChange={e => setCheque(e.target.value)} />
        </label>
        <label>{isRegister ? 'Debit amount' : 'Collected amount'}
          <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
        </label>
        {error && <div className="notice error">{error}</div>}
        <p className="helper">Saving re-checks the entry. If it now matches it leaves Carry forward. You can undo this correction once.</p>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="primary" disabled={invalid || unchanged || saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  )
}
