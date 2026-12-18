import React, { useEffect, useRef, useState } from 'react'
import Icon from './Icons'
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
    : r.bank_row_id != null && r.values ? {
      // a bank statement line (Bank Statement module, bank side of the comparison desk)
      target: r.bank_role || 'bank_statement', role: r.bank_role || 'bank_statement', row_id: r.bank_row_id, field: 'chq_no',
      initialValue: Object.entries(r.values || {}).find(([key]) => /chq.?no|cheque.?no|instrument/i.test(key))?.[1] ?? '',
    }
    : typeof r.id === 'number' ? { target: 'collection', row_id: r.id } : null
)

// Key of an entry for staged edits: the same source row edited from any module is one entry.
export const pendingKeyOf = target => (target && target.row_id != null ? `${target.target}|${target.row_id}` : '')

export function EntryEditButton({ label = 'Edit this entry', title, onClick }) {
  return (
    <button type="button" className="icon-btn entry-edit-btn" aria-label={label} data-tip={title || label} onClick={onClick}>
      <Icon name="pencil" size={16} />
    </button>
  )
}

export const editColumn = onEdit => ({
  key: 'edit', label: '', ariaLabel: 'Edit actions', hideHeader: true, noFilter: true, center: true, text: () => '',
  render: r => (editTargetOf(r)
    ? <EntryEditButton title="Correct a typo in this entry" onClick={() => onEdit(r)} />
    : null),
})

export const deleteTargetOf = r => (
  r._cig?.register_row_id != null ? { target: 'cigarette', role: 'cig_receipt_sheet', row_id: r._cig.register_row_id }
    : r.source_row_id != null && r.source_role ? { target: r.source_role, role: r.source_role, row_id: r.source_row_id }
    : r.bank_row_id != null ? { target: r.bank_role || 'bank_statement', role: r.bank_role || 'bank_statement', row_id: r.bank_row_id }
      : r.row_id != null && r.source_role ? { target: r.source_role, role: r.source_role, row_id: r.row_id }
      : typeof r.id === 'number' ? { target: 'collection', role: 'collection_sheet', row_id: r.id } : null
)

// Managers may delete only collection and receipt rows; admins any source row (as the server checks).
const MANAGER_DELETE_ROLES = new Set(['collection_sheet', 'cig_receipt_sheet', 'tmb_receipt', 'hdfc_receipt'])
export const canDeleteTarget = (can, target) => Boolean(target && (can?.admin || (can?.edit && MANAGER_DELETE_ROLES.has(target.role))))

// Bin icon beside the edit pencil; like the pencil it shows when the row is hovered or focused.
export function EntryDeleteButton({ label = 'Delete this entry', disabled, onClick }) {
  return (
    <button type="button" className="icon-btn entry-delete-btn" aria-label={label} data-tip={label} disabled={disabled} onClick={onClick}>
      <Icon name="trash" size={16} />
    </button>
  )
}

export const deleteColumn = (onDelete, disabled = false, can = null) => ({
  key: 'delete', label: '', ariaLabel: 'Delete actions', hideHeader: true, noFilter: true, center: true,
  text: () => '',
  render: r => {
    const target = deleteTargetOf(r)
    if (!target || (can && !canDeleteTarget(can, target))) return null
    return <EntryDeleteButton disabled={disabled} onClick={() => onDelete(target, r)} />
  },
})

// Edit dialog: Apply stages the change (nothing is saved yet). The change then shows in the popup,
// Ctrl+Z undoes it, and Save changes (in the module or the popup, or Ctrl+S) stores it.
export default function EditEntryDialog({ row, error, onApply, onClose }) {
  const target = row._editTarget || editTargetOf(row)
  const isRegister = target?.target === 'cigarette'
  const originalCheque = target?.initialValue ?? (isRegister ? row._cig?.ins_no : row.cheque_no)
  const staged = row._pendingEdit?.after
  const [cheque, setCheque] = useState(String(staged ?? originalCheque ?? ''))
  const first = useRef(null)
  useEffect(() => {
    first.current?.focus()
    first.current?.select()
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const invalid = !cheque.trim()
  const unchanged = cheque.trim() === String(staged ?? originalCheque ?? '').trim()
  const label = target?.field === 'chq_no' ? 'Chq no' : target?.field === 'instrument_number' ? 'Instrument number'
    : target?.field === 'remarks' ? 'Remarks' : isRegister ? 'Instrument no (register)' : 'Cheque / reference no'
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <form className="modal" role="dialog" aria-modal="true" aria-label="Correct entry"
        onSubmit={e => { e.preventDefault(); if (!invalid && !unchanged) onApply(row, target, cheque.trim()) }}>
        <h3>Correct entry</h3>
        <p className="helper">
          {display(row.customer_name)}{has(row.document_number) ? ` · ${row.document_number}` : ''}
          {isRegister ? ' · receipt register' : target?.role && !['collection_sheet', 'cig_receipt_sheet'].includes(target.role) ? ` · ${target.role.replace(/_/g, ' ')}` : ' · food collection file'}
        </p>
        <label>{label}
          <input ref={first} value={cheque} onChange={e => setCheque(e.target.value)} />
        </label>
        {!unchanged && !invalid && (
          <p className="edit-preview"><span>{display(originalCheque)}</span> → <strong>{cheque.trim()}</strong></p>
        )}
        {error && <div className="notice error">{error}</div>}
        <p className="helper">Amounts are locked. Apply shows the change for review; it is stored when you press <b>Save changes</b> (or Ctrl+S). Until then Ctrl+Z undoes it.</p>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={invalid || unchanged}>Apply change</button>
        </div>
      </form>
    </div>
  )
}
