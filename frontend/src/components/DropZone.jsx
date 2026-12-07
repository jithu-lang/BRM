import React, { useRef, useState } from 'react'

// Drag-and-drop (or click) target. Any number of files, in any order.
export default function DropZone({ disabled, busyText, onFiles }) {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files')
  function over(e) { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = disabled ? 'none' : 'copy' }
  function enter(e) { if (!hasFiles(e) || disabled) return; e.preventDefault(); depth.current += 1; setDragging(true) }
  function leave(e) { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDragging(false) }
  function drop(e) {
    if (!hasFiles(e)) return
    e.preventDefault(); depth.current = 0; setDragging(false)
    if (!disabled && e.dataTransfer.files?.length) onFiles(Array.from(e.dataTransfer.files))
  }
  return (
    <label
      className={`file-picker ${dragging ? 'dragging' : ''} ${disabled ? 'disabled' : ''}`}
      onDragEnter={enter} onDragOver={over} onDragLeave={leave} onDrop={drop}
    >
      <input type="file" multiple accept=".csv,.xlsx,.xls" disabled={disabled}
        onChange={e => { const picked = Array.from(e.target.files || []); e.target.value = ''; if (picked.length) onFiles(picked) }} />
      <span className="file-icon">↑</span>
      <strong>{disabled ? busyText : dragging ? 'Drop to upload' : 'Drag & drop your files here, or browse'}</strong>
      <small>Bank statement, collection, challan and cigarette receipt files · CSV, XLSX or XLS · any order</small>
    </label>
  )
}
