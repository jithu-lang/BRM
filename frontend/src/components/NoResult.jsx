import React from 'react'

export default function NoResult({ onGo }) {
  return (
    <section className="panel empty-state">
      <h2>Nothing to show yet</h2>
      <p className="helper">Upload a file for this date to fill this module. The other files can follow in any order.</p>
      <button className="primary" onClick={onGo}>Go to Upload & Reconcile</button>
    </section>
  )
}
