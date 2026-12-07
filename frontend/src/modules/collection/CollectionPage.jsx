import React from 'react'
import CigSwitch from '../../components/CigSwitch'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import { CIG_COLUMNS, COLLECTION_COLUMNS_WITH_SALESMAN, CSV_COLUMNS, CSV_COLUMNS_WITH_SALESMAN } from '../../components/collectionColumns'
import { display, formatAmount } from '../../lib/format'
import { useReport } from '../../app/ReportProvider'

export default function CollectionPage() {
  const {
    cigMode,
    setCigMode,
    details,
    rows,
    carryRows,
    collectionShown,
    dash,
    setColVisible,
    cigStats,
    dashCarryCount,
    documentTotal,
    collectedTotal,
    collectionBalance,
    matchedBank,
    recon,
    reconciledBillCount,
    shownDocumentTotal,
    reconciledPct,
  } = useReport()
  return (
    <>
      <section className="results-overview" aria-label="Reconciliation summary">
        <div className="overview-topline">
          <div>
            <span className="overview-kicker"><span className="live-dot" /> RECONCILIATION COMPLETE</span>
            <h2>Collection at a glance</h2>
            <p>{cigMode === 'only' ? 'Cigarette file entries only.' : cigMode === 'both' ? 'Collection file and cigarette file entries together.' : 'A short summary of the bills and collections.'}</p>
          </div>
          <div className="coverage-ring" style={{ '--coverage': `${reconciledPct}%` }} aria-label={`${reconciledPct.toFixed(1)} percent of documents reconciled`}>
            <div><strong>{reconciledPct.toFixed(0)}%</strong><span>reconciled</span></div>
          </div>
        </div>
        <div className="overview-metrics">
          <article className="metric-card metric-bills">
            <span className="metric-icon">▤</span>
            <span className="metric-label">Reconciled documents</span>
            <strong>{dash.documents.toLocaleString('en-IN')}</strong>
            <small>Documents in the table below</small>
          </article>
          <article className="metric-card metric-collected">
            <span className="metric-icon">✓</span>
            <span className="metric-label">Matched</span>
            <strong>{dash.matched.toLocaleString('en-IN')}</strong>
            <small>Matched to the bank statement or challan</small>
          </article>
          <article className="metric-card metric-mismatch">
            <span className="metric-icon">✕</span>
            <span className="metric-label">Mismatched</span>
            <strong>{dash.mismatched.toLocaleString('en-IN')}</strong>
            <small>Not matched to the bank statement or challan</small>
          </article>
          <article className="metric-card metric-outstanding">
            <span className="metric-icon">↷</span>
            <span className="metric-label">Carry forward</span>
            <strong>{dashCarryCount.toLocaleString('en-IN')}</strong>
            <small>Entries waiting to be matched</small>
          </article>
          <article className="metric-card metric-documents">
            <span className="metric-icon">↗</span>
            <span className="metric-label">Document value</span>
            <strong>{formatAmount(shownDocumentTotal)}</strong>
            <small>Across {(cigMode === 'without' ? rows.length : collectionShown.length).toLocaleString('en-IN')} {cigMode === 'without' ? 'collection rows' : 'entries'}</small>
          </article>
        </div>
        <div className="overview-bottomline">
          <div className="coverage-track" aria-hidden="true"><span style={{ width: `${reconciledPct}%` }} /></div>
          <div className="status-breakdown" aria-label="Reconciliation status">
            <span><i className="status-dot settled" />{dash.matched.toLocaleString('en-IN')} matched</span>
            <span><i className="status-dot open" />{dash.mismatched.toLocaleString('en-IN')} mismatched</span>
          </div>
        </div>
      </section>

      <section className="panel register-panel">
        <ModuleHeader
          title="Collection details"
          subtitle={`Worksheet: ${display(details?.sheet_name)} · Header row: ${display(details?.header_row)} · Instrument number matched: ${matchedBank.toLocaleString('en-IN')} · Carry forward: ${carryRows.length.toLocaleString('en-IN')}`}
          chip={`${(details?.row_count ?? rows.length).toLocaleString('en-IN')} records · ${formatAmount(collectedTotal)} collected`}
        />
        {details?.missing_columns?.length > 0 && (
          <div className="notice error">Columns not found in the collection file: {details.missing_columns.join(', ')}</div>
        )}
        <CigSwitch value={cigMode} onChange={setCigMode} hint={{ only: 'Showing the cigarette file (receipt register) entries', both: 'Collection file and cigarette file entries in one table' }} />
        {cigMode !== 'without' && (
          <Stats items={[
            ...(cigMode === 'both' ? [['Rows in table', cigStats.rows.toLocaleString('en-IN')]] : []),
            ['Register entries', cigStats.entries.toLocaleString('en-IN')],
            ['Matched to bank', cigStats.bank.toLocaleString('en-IN')],
            ['Mismatched', cigStats.mismatch.toLocaleString('en-IN')],
            ['Total amount', formatAmount(cigStats.amount)],
          ]} />
        )}
        <DataTable
          key={`col-${cigMode}`} onVisibleRows={rowsNow => setColVisible({ mode: cigMode, rows: rowsNow })} columns={cigMode === 'without' ? COLLECTION_COLUMNS_WITH_SALESMAN : CIG_COLUMNS} rows={collectionShown}
          csvName={cigMode === 'without' ? 'collection_details.csv' : `collection_details_${cigMode}_cigarette.csv`} csvColumns={cigMode === 'without' ? CSV_COLUMNS_WITH_SALESMAN : CSV_COLUMNS}
          placeholder="Search collection, BRT, outlet, salesman, bill…"
          emptyText={cigMode === 'only' ? 'No cigarette receipt entries.' : 'No collection rows match the current filters.'} minWidth={1100}
        />
        {cigMode === 'without' && (
          <div className="footer-totals">
            <span>Document total <strong>{formatAmount(documentTotal)}</strong></span>
            <span>Collected total <strong>{formatAmount(collectedTotal)}</strong></span>
            {recon && <span>Bills reconciled <strong>{reconciledBillCount.toLocaleString('en-IN')}</strong></span>}
            {recon && <span>Balance <strong>{formatAmount(collectionBalance)}</strong></span>}
          </div>
        )}
      </section>
    </>
  )
}
