import React from 'react'
import { brtLabel, brtsOf, display, joinList } from '../lib/format'
import { PendingLine } from './PendingLine'

export const refsCell = r => (
  <div className="cell">
    <b>{display(joinList(r.collection_numbers))}</b>
    {brtsOf(r).map((b, i) => <span className="brt" key={`${b.vr_no || 'brt'}-${i}`}>{brtLabel(b)}</span>)}
    <span className="sub">Cheque: {display(joinList(r.cheque_numbers))}</span>
    <PendingLine change={r._pendingEdit} />
  </div>
)
export const refsText = r => [joinList(r.collection_numbers), ...brtsOf(r).map(brtLabel), joinList(r.cheque_numbers)].join(' ')
