import React, { useEffect, useRef, useState } from 'react'
import { display, has } from '../lib/format'

// Carry forward: correct a typo in an entry (edit icon -> dialog -> Save), undo once.
// A collection row is edited in the collection file; a register-only row in the cigarette register.
export const editTargetOf = r => (
  r._cig?.register_row_id != null ? { target: 'cigarette', row_id: r._cig.register_row_id }
    : r.row_id != null && r.source_role ? {
      target: r.source_role, role: r.source_role, row_id: r.row_id,
      field: r.source_role.endsWith('_bank_statement') ? 'chq_no' : r.source_role.endsWith('_receipt') ? 'instrument_number' : 'remarks',
      initialValue: Object.entries(r.values || {}).find(([key]) => /instrument.?number|chq.?no|cheque.?no|ref.?no|remarks|narration|particulars/i.test(key))?.[1],
    }
    : r.source_row_id != null && r.source_role ? { target: r.source_role === 'collection_sheet' ? 'collection' : r.source_role === 'cig_receipt_sheet' ? 'cigarette' : r.source_role, role: r.source_role, row_id: r.source_row_id, field: r.source_role === 'cig_receipt_sheet' ? 'ins_no' : r.source_role === 'collection_sheet' ? 'cheque_no' : 'remarks' }
    : typeof r.id === 'number' ? { target: 'collection', row_id: r.id } : null
)

export const editColumn = onEdit => ({
  key: 'edit', label: '', ariaLabel: 'Edit actions', hideHeader: true, noFilter: true, center: true, text: () => '',
  render: r => (editTargetOf(r)
    ? <button type="button" className="icon-btn" aria-label="Edit this entry" title="Correct a typo in this entry" onClick={() => onEdit(r)}>✎</button>
    : null),
})

export const deleteTargetOf = r => (
  r._cig?.register_row_id != null ? { target: 'cigarette', role: 'cig_receipt_sheet', row_id: r._cig.register_row_id }
    : r.source_row_id != null && r.source_role ? { target: r.source_role, role: r.source_role, row_id: r.source_row_id }
    : r.bank_row_id != null ? { target: 'bank_statement', role: 'bank_statement', row_id: r.bank_row_id }
      : r.row_id != null && r.source_role ? { target: r.source_role, role: r.source_role, row_id: r.row_id }
      : typeof r.id === 'number' ? { target: 'collection', role: 'collection_sheet', row_id: r.id } : null
)

export const deleteColumn = (onDelete, disabled = false) => ({
  key: 'delete', label: '', ariaLabel: 'Delete actions', hideHeader: true, noFilter: true, center: true,
  text: () => '',
  render: r => (deleteTargetOf(r)
    ? <button type="button" className="icon-btn danger" aria-label="Delete this entry" title="Delete this entry" disabled={disabled} onClick={() => onDelete(deleteTargetOf(r), r)}>×</button>
    : null),
})

export default function EditEntryDialog({ row, saving, error, onSave, onClose }) {
  const target = row._editTarget || editTargetOf(row)
  const isRegister = target?.target === 'cigarette'
  const originalCheque = target?.initialValue ?? (isRegister ? row._cig?.ins_no : row.cheque_no)
  const [cheque, setCheque] = useState(String(originalCheque ?? ''))
  const first = useRef(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])
  const invalid = !cheque.trim()
  const unchanged = cheque.trim() === String(originalCheque ?? '').trim()
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose() }}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="Correct entry"
        onSubmit={e => { e.preventDefault(); if (!invalid && !unchanged && !saving) onSave(target, cheque.trim()) }}>
        <h3>Correct entry</h3>
        <p className="helper">
          {display(row.customer_name)}{has(row.document_number) ? ` · ${row.document_number}` : ''}
          {isRegister ? ' · receipt register' : ' · food collection file'}
        </p>
        <label>{isRegister ? 'Instrument no (register)' : 'Cheque / reference no'}
          <input ref={first} value={cheque} onChange={e => setCheque(e.target.value)} />
        </label>
        {error && <div className="notice error">{error}</div>}
        <p className="helper">Amounts are locked. Saving re-checks the reference. You can undo this correction once.</p>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="primary" disabled={invalid || unchanged || saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  )
}
