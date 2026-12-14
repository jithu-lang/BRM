import React, { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { API_BASE, apiFetch, describeError, parseResponse } from '../../api/client'
import { DateCtx } from '../../app/DateContext'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import { RefGlow } from '../../components/cells'
import { formatDay, formatStamp } from '../../lib/dates'
import { brtLabel, formatPlain } from '../../lib/format'

// Same Remarks: bank statement lines whose Remarks repeat ("EBANK 1009") for different transactions.
// The amounts may differ or be the same, so the remarks alone cannot tell them apart. Each group is
// listed with what the reconciliation matched every line to; a reviewer maps a line by hand
// (collection number, BRT / receipt, or other) and saving the review gives it a unique id.

const TONE = { Matched: 'ok', Unmatched: 'bad', Pending: 'muted', 'Not reconciled': 'muted' }
const TYPES = [
  { key: 'collection', label: 'Collection number' },
  { key: 'receipt', label: 'BRT / receipt' },
  { key: 'other', label: 'Other' },
]

export default function SameRemarksPage() {
  const reportDate = useContext(DateCtx)
  const { rangeActive, rangeDates, dataVersion } = useReport()
  const { can } = useAuth()
  const [state, setState] = useState({ data: null, loading: true, error: '' })
  const [tick, setTick] = useState(0)
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [reviewing, setReviewing] = useState(null) // { group, row }
  const [saved, setSaved] = useState(null) // the review just saved (its unique id is shown)

  const params = rangeActive
    ? `start=${rangeDates[0]}&end=${rangeDates[rangeDates.length - 1]}`
    : `date=${reportDate}`
  useEffect(() => {
    let alive = true
    setState(prev => ({ ...prev, loading: true, error: '' }))
    apiFetch(`${API_BASE}/api/bank-reconciliation/same-remarks?${params}`, { cache: 'no-store' })
      .then(async response => {
        const { rawText, data } = await parseResponse(response)
        if (!response.ok) throw new Error(describeError(data, rawText, response.status))
        if (alive) setState({ data, loading: false, error: '' })
      })
      .catch(error => { if (alive) setState({ data: null, loading: false, error: error?.message || 'Could not load the bank lines.' }) })
    return () => { alive = false }
  }, [params, tick, dataVersion])

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (state.data?.groups || [])
      .filter(group => !onlyOpen || group.reviewed < group.count)
      .filter(group => !q || JSON.stringify(group).toLowerCase().includes(q))
  }, [state.data, onlyOpen, query])
  const summary = state.data?.summary

  return (
    <section className="panel register-panel remarks-page tone-questions">
      <ModuleHeader
        title="Same remarks"
        subtitle="Bank statement lines whose Remarks repeat for different transactions (for example EBANK 1009). Check each line, map it by hand and save the review to give it a unique id."
        chip={summary ? `${summary.groups} ${summary.groups === 1 ? 'group' : 'groups'} · ${summary.lines} ${summary.lines === 1 ? 'line' : 'lines'}` : ''}
      />
      <Stats items={[
        ['Groups', summary?.groups ?? '—'],
        ['Lines', summary?.lines ?? '—'],
        ['Reviewed', summary?.reviewed ?? '—'],
        ['To review', summary?.to_review ?? '—'],
      ]} />
      <div className="remarks-toolbar">
        <input className="remarks-search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search remarks, amount, collection number, review id…" />
        <label className="remarks-toggle"><input type="checkbox" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} /> Only groups still to review</label>
        <button type="button" className="secondary" onClick={() => setTick(t => t + 1)}>Refresh</button>
      </div>
      {state.error && <div className="notice error">{state.error}</div>}
      {saved && (
        <div className="remarks-saved" role="status">
          <span>Review saved · unique id</span>
          <code>{saved.review_uid}</code>
          <button type="button" className="link-btn" onClick={() => navigator.clipboard?.writeText(saved.review_uid)}>Copy</button>
          <button type="button" className="link-btn" onClick={() => setSaved(null)}>Close</button>
        </div>
      )}
      {state.loading && !state.data ? <p className="helper">Loading bank lines…</p>
        : !groups.length ? <div className="empty-state inline-empty"><p className="helper">{state.data?.groups?.length ? 'No group matches the filter.' : 'No repeated remarks in the bank statements of these dates.'}</p></div>
          : groups.map(group => (
            <article key={group.remarks_key} className={`remarks-group ${group.reviewed === group.count ? 'done' : ''}`}>
              <header>
                <div>
                  <span className="remarks-key">“{group.remarks}”</span>
                  <span className={`badge ${group.same_amount ? 'warn' : group.kind === 'Different amounts' ? 'muted' : 'warn'}`}>{group.kind}</span>
                </div>
                <div className="remarks-meta">
                  <span>{group.count} lines</span>
                  <span>{group.amounts.map(a => formatPlain(a)).join(' · ')}</span>
                  <span className={group.reviewed === group.count ? 'ok' : ''}>{group.reviewed}/{group.count} reviewed</span>
                </div>
              </header>
              <div className="table-scroll">
                <table className="bill-table remarks-table">
                  <thead><tr><th>Date</th><th>Bank</th><th>Remarks</th><th>Chq no</th><th className="num">Amount</th><th>Matched to</th><th>Review</th></tr></thead>
                  <tbody>
                    {group.rows.map(row => (
                      <tr key={row.key} className={row.review ? 'reviewed' : ''}>
                        <td><b>{formatDay(row.date, false)}</b>{row.date !== row.report_date && <span className="sub">report {formatDay(row.report_date, false)}</span>}</td>
                        <td>{row.bank}<span className="sub">{row.file_name}</span></td>
                        <td><RefGlow tone={TONE[row.match_status] || 'muted'} label={row.match_status}>{row.remarks}</RefGlow></td>
                        <td>{row.chq_no || '—'}</td>
                        <td className="num"><span className={`amt ${row.same_amount_in_group ? 'repeat-amount' : ''}`} title={row.same_amount_in_group ? 'Another line of this group has the same amount' : undefined}>{formatPlain(row.amount)}</span>{row.debit > 0 && <span className="sub">debit</span>}</td>
                        <td>
                          {row.collection_number || row.brt ? (
                            <div className="cell">
                              {row.collection_number && <b>{row.collection_number}</b>}
                              {row.brt && <span className="brt">{brtLabel(row.brt)}</span>}
                            </div>
                          ) : <span className="none">{row.match_status === 'Not reconciled' ? 'Date not reconciled' : 'Not matched'}</span>}
                        </td>
                        <td>
                          {row.review ? (
                            <div className="review-cell">
                              <code className="review-uid">{row.review.review_uid}</code>
                              <span className="sub">{row.review.mapped_type_label}: <b>{row.review.mapped_ref}</b></span>
                              {can.edit && <button type="button" className="link-btn" onClick={() => setReviewing({ group, row })}>Change</button>}
                            </div>
                          ) : can.edit ? (
                            <button type="button" className="review-btn" onClick={() => setReviewing({ group, row })}>Review &amp; map</button>
                          ) : <span className="none">Not reviewed</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
          ))}
      {reviewing && (
        <ReviewDialog
          group={reviewing.group} row={reviewing.row} canClear={can.admin}
          onClose={() => setReviewing(null)}
          onSaved={review => { setReviewing(null); setSaved(review); setTick(t => t + 1) }}
          onCleared={() => { setReviewing(null); setSaved(null); setTick(t => t + 1) }}
        />
      )}
    </section>
  )
}

function ReviewDialog({ group, row, canClear, onClose, onSaved, onCleared }) {
  const first = row.candidates?.[0]
  const [type, setType] = useState(row.review?.mapped_type || first?.type || (row.collection_number ? 'collection' : 'collection'))
  const [ref, setRef] = useState(row.review?.mapped_ref || '')
  const [note, setNote] = useState(row.review?.note || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const refInput = useRef(null)
  useEffect(() => {
    refInput.current?.focus()
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function save(e) {
    e.preventDefault()
    if (!ref.trim()) { setError('Enter or pick what this bank line maps to.'); return }
    setBusy(true); setError('')
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/same-remarks/reviews`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ bank_role: row.bank_role, bank_row_id: row.bank_row_id, report_date: row.report_date, mapped_type: type, mapped_ref: ref.trim(), note }),
      })
      const { rawText, data } = await parseResponse(response)
      if (!response.ok) throw new Error(describeError(data, rawText, response.status))
      onSaved(data)
    } catch (err) { setError(err?.message || 'Could not save the review.') } finally { setBusy(false) }
  }

  async function clear() {
    setBusy(true); setError('')
    try {
      const response = await apiFetch(`${API_BASE}/api/bank-reconciliation/same-remarks/reviews/${encodeURIComponent(row.review.review_uid)}`, { method: 'DELETE', cache: 'no-store' })
      if (!response.ok) { const { rawText, data } = await parseResponse(response); throw new Error(describeError(data, rawText, response.status)) }
      onCleared()
    } catch (err) { setError(err?.message || 'Could not clear the review.') } finally { setBusy(false) }
  }

  const others = group.rows.filter(other => other.key !== row.key)
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <form className="modal review-modal" role="dialog" aria-modal="true" aria-labelledby="review-title" onSubmit={save}>
        <h3 id="review-title">Review bank line</h3>
        <div className="review-line">
          <div><span className="kicker">Remarks</span><b>{row.remarks}</b></div>
          <div><span className="kicker">Date</span><b>{formatDay(row.date, false)}</b></div>
          <div><span className="kicker">Bank</span><b>{row.bank}</b></div>
          <div><span className="kicker">Amount</span><b>{formatPlain(row.amount)}</b></div>
          <div><span className="kicker">Matched now</span><b>{row.collection_number || (row.brt ? brtLabel(row.brt) : row.match_status)}</b></div>
        </div>
        {others.length > 0 && (
          <p className="helper">Same remarks on {others.length} other {others.length === 1 ? 'line' : 'lines'}: {others.map(o => `${formatDay(o.date, false)} · ${formatPlain(o.amount)}`).join(', ')}.</p>
        )}
        {row.candidates?.length > 0 && (
          <fieldset className="review-candidates">
            <legend>Entries of {formatDay(row.report_date, false)} with the same amount</legend>
            {row.candidates.map(c => (
              <label key={`${c.type}-${c.ref}`} className={type === c.type && ref === c.ref ? 'picked' : ''}>
                <input type="radio" name="candidate" checked={type === c.type && ref === c.ref} onChange={() => { setType(c.type); setRef(c.ref) }} />
                <span className="badge muted">{c.type === 'collection' ? 'Collection' : 'BRT'}</span>
                <b>{c.ref}</b>
                <span className="sub">{c.label}</span>
                {c.matched && <span className="badge warn" title="Already matched to another bank line">matched</span>}
              </label>
            ))}
          </fieldset>
        )}
        <div className="review-fields">
          <label>Maps to
            <select value={type} onChange={e => setType(e.target.value)}>
              {TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
            </select>
          </label>
          <label className="grow">{type === 'collection' ? 'Collection number' : type === 'receipt' ? 'BRT / voucher no' : 'Reference'}
            <input ref={refInput} value={ref} onChange={e => setRef(e.target.value)} placeholder={type === 'collection' ? 'e.g. PY123456' : type === 'receipt' ? 'e.g. BRT-26-27/15337' : 'What this line is'} />
          </label>
        </div>
        <label>Note (optional)
          <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Why this mapping (e.g. confirmed with branch)" />
        </label>
        {row.review && <p className="helper">Unique id <code>{row.review.review_uid}</code> stays the same when the mapping is changed. Reviewed by {row.review.reviewed_by || '—'}{row.review.reviewed_at ? ` · ${formatStamp(row.review.reviewed_at)}` : ''}.</p>}
        {error && <div className="notice error">{error}</div>}
        <div className="modal-actions">
          {row.review && canClear && <button type="button" className="link-btn danger-link" disabled={busy} onClick={clear}>Clear review</button>}
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !ref.trim()}>{busy ? 'Saving…' : row.review ? 'Save review' : 'Save review & generate ID'}</button>
        </div>
      </form>
    </div>
  )
}
