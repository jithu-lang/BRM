import React from 'react'

// A row of toggle buttons: the module's own table first, then one button per bank (TMB, HDFC).
export default function AccountSwitch({ options, value, onChange, label, hint }) {
  return (
    <div className="carry-bar carry-scope-bar account-switch">
      <div className="mode-buttons" role="group" aria-label={label}>
        {options.map(option => (
          <button key={option.key} type="button" aria-pressed={value === option.key}
            className={`mode-btn scope-btn ${value === option.key ? 'active' : ''}`} onClick={() => onChange(option.key)}>
            {option.label}
          </button>
        ))}
      </div>
      {hint && <span className="switch-hint">{hint}</span>}
    </div>
  )
}