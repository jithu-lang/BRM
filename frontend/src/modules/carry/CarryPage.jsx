import React, { useMemo, useState } from 'react'
import { useReport } from '../../app/ReportProvider'
import ModuleHeader from '../../components/ModuleHeader'
import RerunButtons from '../../components/RerunButtons'
import EntryList from '../mismatch/EntryList'
import { useMatch } from '../matching/MatchContext'
import { SourceCards } from '../mismatch/MismatchPage'
import {
  collectionItem, openRegister, receiptItems, soaItem, tallyItem, useSoaCarry, useSourceTotals, useTallyRows,
} from '../mismatch/entries'

// Carry Forward: every entry of the books that is still open, from every date, with one button per
// file (Food collection, Receipt register, TMB / HDFC Statement of Account, Tally). Rerun checks
// them again against the bank statements. The other modules show one date only.
export default function CarryPage({ compact = false }) {
  const { allCarry, allCarryLoading } = useReport()
  const tmb = useSoaCarry('tmb')
  const hdfc = useSoaCarry('hdfc')
  const tally = useTallyRows()
  const [source, setSource] = useState('all')
  const { byBook } = useMatch() // entries matched by hand in the review are no longer carried forward

  const items = useMemo(() => {
    const linked = new Map((allCarry?.linked_rows || []).map(row => [row.id, row]))
    return [
      ...(allCarry?.rows || []).map(collectionItem),
      ...receiptItems(openRegister(allCarry?.cigarette_entries || []), linked),
      ...(tmb.data?.rows || []).map(row => soaItem('tmb', row)),
      ...(hdfc.data?.rows || []).map(row => soaItem('hdfc', row)),
      ...tally.rows.filter(row => row.match?.status !== 'Matched').map(tallyItem),
    ].filter(item => !byBook.has(item.bookKey))
  }, [allCarry, tmb.data, hdfc.data, tally.rows, byBook])
  const perSource = useSourceTotals(items, null)
  const shownItems = useMemo(() => (source === 'all' ? items : items.filter(item => item.source === source)), [items, source])
  const loading = allCarryLoading || tmb.loading || hdfc.loading || tally.loading
  const dates = new Set(items.map(item => item.reportDate).filter(Boolean)).size
  const errors = [tmb.error && `TMB: ${tmb.error}`, hdfc.error && `HDFC: ${hdfc.error}`, tally.error && `Tally: ${tally.error}`].filter(Boolean)

  return (
    <section className={`panel carry-panel ${compact ? 'compact' : ''}`} aria-label="Carry forward">
      <div className="carry-sticky-summary">
        <div className="carry-top">
          <ModuleHeader title="Carry forward" tag="All dates"
            subtitle="Entries of every date that are still not matched with the bank statement. Rerun checks them again; matched entries leave this list."
            chip={items.length ? `${items.length.toLocaleString('en-IN')} open · ${dates} ${dates === 1 ? 'date' : 'dates'}` : ''} />
          <RerunButtons />
        </div>
        <SourceCards totals={perSource} value={source} onChange={setSource} kind="carry" />
      </div>
      {errors.map(text => <div key={text} className="notice warn slim">{text}</div>)}
      <EntryList items={shownItems} compact={compact} showReportDate loading={loading && !items.length}
        emptyTitle="Nothing carried forward" emptyText="Every entry of every date matches the bank statement." />
    </section>
  )
}
