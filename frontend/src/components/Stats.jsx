import React from 'react'

export default function Stats({ items }) {
  return (
    <div className="stat-strip">
      {items.map(([label, value]) => (
        <div className="stat" key={label}><span>{label}</span><strong>{value}</strong></div>
      ))}
    </div>
  )
}
