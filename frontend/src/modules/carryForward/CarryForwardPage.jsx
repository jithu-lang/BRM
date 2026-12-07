import React from 'react'
import CigSwitch from '../../components/CigSwitch'
import DataTable from '../../components/DataTable'
import ModuleHeader from '../../components/ModuleHeader'
import Stats from '../../components/Stats'
import { ALL_CSV_COLUMNS, CSV_COLUMNS } from '../../components/collectionColumns'
import { display, formatAmount, formatPlain, safeNumber } from '../../lib/format'
import { formatDay } from '../../lib/dates'
import { useReport } from '../../app/ReportProvider'
import { useAuth } from '../../auth/AuthProvider'

export default function CarryForwardPage() {
  const { can } = useAuth()
  const {
    reportDate,
    restoring,
    uploading,
    rerunning,
    result,
    editSaving,
    cigModeCarry,
    setCigModeCarry,
    allCarry,
    allCarryLoading,
    rerunningAll,
    setCarryScope,
    carryAllScope,
    allFilesUploaded,
    busy,
    changeDate,
    runReconcile,
    rerunAll,
    undoEdit,
    redoEditAction,
    carryRows,
    lastEdit,
    redoEdit,
    carryTableColumns,
    carryShown,
    setCarryVisible,
    carryStats,
    allShown,
    allColumns,
    setAllVisible,
    allStats,
    allTotal,
    rerunMatched,
  } = useReport()
  return (
    <>
      <section className="panel register-panel">
        <ModuleHeader
          title="Carry forward"
          tag={carryAllScope ? 'All dates' : undefined}
          subtitle={carryAllScope
            ? 'Unmatched (and pending) entries of the collection file and the cigarette file from every report date.'
            : 'Entries of the collection file and the cigarette file of this date that could not be matched.'}
          chip={carryAllScope
            ? (allCarry ? `${allStats.entries.toLocaleString('en-IN')} unmatched · ${allStats.dates.toLocaleString('en-IN')} ${allStats.dates === 1 ? 'date' : 'dates'}` : '')
            : result ? `${carryStats.entries.toLocaleString('en-IN')} unmatched` : ''}
        />

        {/* Scope switch (this date / all dates) on the left, the two rerun actions on the right */}
        <div className="carry-bar">
          <div className="mode-buttons" role="group" aria-label="Carry forward entries to show">
            <button type="button" aria-pressed={!carryAllScope} className={`mode-btn scope-btn ${!carryAllScope ? 'active' : ''}`} onClick={() => setCarryScope('date')}>
              This date · {formatDay(reportDate, false)}
              {result && <span className="scope-count">{carryRows.length.toLocaleString('en-IN')}</span>}
            </button>
            <button type="button" aria-pressed={carryAllScope} className={`mode-btn scope-btn ${carryAllScope ? 'active' : ''}`} onClick={() => setCarryScope('all')}>
              All dates
              {allCarry && <span className="scope-count">{allTotal.toLocaleString('en-IN')}</span>}
            </button>
          </div>
          <div className="carry-actions">
            {can.edit && <button type="button" className="rerun secondary-rerun" disabled={busy || uploading || !result || !allFilesUploaded}
              title={!result ? 'No saved report for this date' : !allFilesUploaded ? 'Needs all four files of this date' : 'Re-validate the entries of this date against its own documents'}
              onClick={() => runReconcile('rerun-carry-forward', true)}>
              {rerunning ? 'Rerunning…' : `↻ Rerun ${formatDay(reportDate, false)}`}
            </button>}
            {can.admin && <button type="button" className="rerun" disabled={busy || uploading || !allTotal}
              title="Match the entries of every date against every uploaded bank statement and challan"
              onClick={rerunAll}>
              {rerunningAll ? 'Rerunning all…' : '↻ Rerun all'}
            </button>}
          </div>
        </div>
        <p className="helper carry-help">
          <b>Rerun {formatDay(reportDate, false)}</b> re-checks this date's entries against this date's documents: collection entries by last 4 digits + dd/mm date (transfers) or cheque number + date (challans); cigarette entries by the register reference in the bank remarks + amount + date.{' '}
          <b>Rerun all</b> re-checks the entries of every date against every uploaded bank statement and challan with the same rules. A bank credit or challan already matched to another entry is never used twice.
        </p>

        <CigSwitch value={cigModeCarry} onChange={setCigModeCarry} hint={carryAllScope
          ? { only: 'Showing unmatched cigarette file entries of all dates', both: 'Unmatched collection file and cigarette file entries of all dates in one table' }
          : { only: 'Showing unmatched cigarette file entries', both: 'Unmatched collection file and cigarette file entries in one table' }} />

        {/* ---- This date ---- */}
        {!carryAllScope && !result && (
          <p className="helper">{restoring ? 'Loading saved report…' : `No saved report for ${formatDay(reportDate, false)}. Upload its files, or switch to All dates.`}</p>
        )}
        {!carryAllScope && result && (
          <>
            {lastEdit && (
              <div className="notice undo-bar">
                <span>Corrected <strong>{display(lastEdit.label)}</strong>: {display(lastEdit.before?.cheque_no)} · {formatPlain(lastEdit.before?.amount)} → {display(lastEdit.after?.cheque_no)} · {formatPlain(lastEdit.after?.amount)}</span>
                <button type="button" className="secondary" onClick={undoEdit} disabled={editSaving} title="Ctrl+Z">↶ Undo <kbd>Ctrl+Z</kbd></button>
              </div>
            )}
            {!lastEdit && redoEdit && (
              <div className="notice undo-bar">
                <span>Undid the correction of <strong>{display(redoEdit.label)}</strong>.</span>
                <button type="button" className="secondary" onClick={redoEditAction} disabled={editSaving} title="Ctrl+Y">↷ Redo <kbd>Ctrl+Y</kbd></button>
              </div>
            )}
            <Stats items={
              cigModeCarry === 'only' ? [
                ['Unmatched cigarette entries', carryStats.cigarette.toLocaleString('en-IN')],
                ['Debit amount', formatAmount(carryStats.amount)],
                ['Matched on last rerun', rerunMatched.cigarette.toLocaleString('en-IN')],
              ] : cigModeCarry === 'both' ? [
                ['Unmatched entries', carryStats.entries.toLocaleString('en-IN')],
                ['Collection file', carryStats.collection.toLocaleString('en-IN')],
                ['Cigarette file', carryStats.cigarette.toLocaleString('en-IN')],
                ['Total amount', formatAmount(carryStats.amount)],
                ['Matched on last rerun', (rerunMatched.collection + rerunMatched.cigarette).toLocaleString('en-IN')],
              ] : [
                ['Unmatched entries', carryStats.collection.toLocaleString('en-IN')],
                ['Collected value', formatAmount(carryStats.amount)],
                ['Matched on last rerun', rerunMatched.collection.toLocaleString('en-IN')],
              ]} />
            <DataTable
              key={`carry-${cigModeCarry}`} onVisibleRows={rowsNow => setCarryVisible({ mode: cigModeCarry, rows: rowsNow })}
              columns={carryTableColumns} rows={carryShown} csvName="carry_forward.csv" csvColumns={CSV_COLUMNS}
              placeholder="Search carry forward entries…"
              emptyText={carryShown.length ? 'No entries match the current filters.' : 'Nothing to carry forward — every entry is matched.'}
              minWidth={1100}
            />
          </>
        )}

        {/* ---- All dates ---- */}
        {carryAllScope && !allCarry && <p className="helper">{allCarryLoading ? 'Loading carry forward entries of all dates…' : 'Could not load the carry forward entries of all dates.'}</p>}
        {carryAllScope && allCarry && (
          <>
            <Stats items={[
              ['Unmatched entries', allStats.entries.toLocaleString('en-IN')],
              ...(cigModeCarry !== 'only' ? [['Collection file', allStats.collection.toLocaleString('en-IN')]] : []),
              ...(cigModeCarry !== 'without' ? [['Cigarette file', allStats.cigarette.toLocaleString('en-IN')]] : []),
              ['Report dates', allStats.dates.toLocaleString('en-IN')],
              ['Pending (file missing)', allStats.pending.toLocaleString('en-IN')],
              ['Total amount', formatAmount(allStats.amount)],
              ['Matched by Rerun all', safeNumber(allCarry.summary?.rerun_all_matches).toLocaleString('en-IN')],
            ]} />
            {(allCarry.dates || []).length > 0 && (
              <div className="date-chips" aria-label="Carry forward entries per date">
                <span className="date-chips-label">Open a date:</span>
                {allCarry.dates.map(d => (
                  <button key={d.date} type="button" className="date-chip" title="Show only this date's carry forward"
                    onClick={() => { changeDate(d.date); setCarryScope('date') }}>
                    {formatDay(d.date, false)} <span>{(d.collection + d.cigarette).toLocaleString('en-IN')}</span>
                  </button>
                ))}
              </div>
            )}
            <DataTable
              key={`all-${cigModeCarry}`} onVisibleRows={rowsNow => setAllVisible({ mode: cigModeCarry, rows: rowsNow })}
              columns={allColumns} rows={allShown} csvName="carry_forward_all_dates.csv" csvColumns={ALL_CSV_COLUMNS} csvDate="all_dates"
              placeholder="Search carry forward entries of all dates…"
              emptyText={allShown.length ? 'No entries match the current filters.' : 'Nothing to carry forward on any date — every entry is matched.'}
              minWidth={1220}
            />
          </>
        )}
      </section>
    </>
  )
}
